-- Reserve a single scheduling calendar for the inactivity follow-ups.
-- The existing worker-side claim_auto_contact_reactivation_slot remains the
-- final dispatch guard; this migration never sends a WhatsApp message.
BEGIN;

LOCK TABLE public.auto_contact_flow_jobs IN SHARE ROW EXCLUSIVE MODE;

CREATE OR REPLACE FUNCTION private.choose_inactivity_followup_slot(
  p_job uuid,
  p_flow text,
  p_requested timestamptz,
  p_distribute boolean,
  p_ignore uuid[] DEFAULT ARRAY[]::uuid[]
) RETURNS timestamptz
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private
AS $slot$
DECLARE
  v_ids constant text[] := ARRAY[
    'flow-inatividade-contato-inicial',
    'flow-inatividade-em-atendimento',
    '91bd8fe4-a695-4a43-992b-69815698e5d5'
  ];
  v_settings jsonb;
  v_base jsonb;
  v_flow jsonb;
  v_sched jsonb;
  v_timezone text;
  v_start time;
  v_end time;
  v_quota integer;
  v_days jsonb;
  v_requested timestamptz;
  v_day date;
  v_day_start timestamptz;
  v_day_end timestamptz;
  v_window_start timestamptz;
  v_window_end timestamptz;
  v_rate numeric;
  v_gap integer;
  v_reserved integer;
  v_candidate timestamptz;
  v_active text[];
BEGIN
  IF NOT p_flow = ANY(v_ids) OR p_requested IS NULL THEN
    RAISE EXCEPTION 'Invalid follow-up reservation';
  END IF;

  -- Serialize allocation across both flows, including different leads/workers.
  PERFORM pg_advisory_xact_lock(684202612060001::bigint);

  SELECT settings INTO v_settings
    FROM public.integration_settings WHERE slug = 'whatsapp_auto_contact';
  v_base := COALESCE(v_settings->'scheduling', '{}'::jsonb);
  SELECT f INTO v_flow FROM jsonb_array_elements(v_settings->'flows') f
    WHERE f->>'id' = p_flow;
  IF v_flow IS NULL THEN
    RAISE EXCEPTION 'Follow-up configuration missing for %', p_flow;
  END IF;
  v_sched := COALESCE(v_flow->'scheduling','{}'::jsonb);
  v_timezone := COALESCE(v_base->>'timezone','America/Sao_Paulo');
  v_start := COALESCE(v_sched->>'startHour',v_base->>'startHour','08:00')::time;
  v_end := COALESCE(v_sched->>'endHour',v_base->>'endHour','19:00')::time;
  v_days := COALESCE(v_sched->'allowedWeekdays',v_base->'allowedWeekdays','[1,2,3,4,5]'::jsonb);
  IF jsonb_array_length(v_days) = 0 THEN
    v_days := COALESCE(v_base->'allowedWeekdays','[1,2,3,4,5]'::jsonb);
  END IF;
  v_quota := COALESCE((v_sched->>'dailySendLimit')::integer, (v_base->>'dailySendLimit')::integer);
  IF v_end <= v_start OR jsonb_array_length(v_days) = 0 OR v_quota IS NULL OR v_quota < 1 THEN
    RAISE EXCEPTION 'Follow-up requires a daytime window and finite daily quota';
  END IF;

  SELECT COALESCE(array_agg(f->>'id'), ARRAY[]::text[]) INTO v_active
    FROM jsonb_array_elements(v_settings->'flows') f
    WHERE f->>'id' = ANY(v_ids) AND COALESCE(f->>'ativo','true') <> 'false';

  -- Round UP to the next minute, never earlier than the requested time.
  v_requested := GREATEST(p_requested, statement_timestamp());
  v_requested := date_trunc('minute',v_requested) +
    CASE WHEN date_trunc('minute',v_requested) < v_requested THEN interval '1 minute' ELSE interval '0' END;
  v_day := (v_requested AT TIME ZONE v_timezone)::date;

  FOR offset_days IN 0..366 LOOP
    IF offset_days > 0 THEN v_day := v_day + 1; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(v_days) d(value)
      WHERE d.value::integer = EXTRACT(isodow FROM v_day)::integer
    ) THEN CONTINUE; END IF;
    IF COALESCE((v_base->>'skipHolidays')::boolean,false) AND
       COALESCE(v_base->'holidays','[]'::jsonb) ? v_day::text THEN
      CONTINUE;
    END IF;

    v_day_start := v_day::timestamp AT TIME ZONE v_timezone;
    v_day_end := (v_day + 1)::timestamp AT TIME ZONE v_timezone;
    v_window_start := (v_day + v_start) AT TIME ZONE v_timezone;
    v_window_end := (v_day + v_end) AT TIME ZONE v_timezone;
    IF v_window_end <= v_requested THEN CONTINUE; END IF;

    -- For initial reservations, use the sum of the configured active flow
    -- rates. Five + five over eight hours = one nominal slot every 48 min.
    -- Worker retries use the nearest free minute: applying the full gap
    -- again to a delayed dispatch would unnecessarily push it behind tomorrow.
    v_gap := 1;
    IF p_distribute THEN
      SELECT COALESCE(sum(
        CASE WHEN c.end_at > c.start_at AND c.quota > 0
          THEN c.quota::numeric / (EXTRACT(epoch FROM c.end_at - c.start_at)/60)
          ELSE 0 END
      ),0) INTO v_rate
      FROM jsonb_array_elements(v_settings->'flows') f
      CROSS JOIN LATERAL (
        SELECT
          COALESCE(f->'scheduling'->>'startHour',v_base->>'startHour','08:00')::time AS start_at,
          COALESCE(f->'scheduling'->>'endHour',v_base->>'endHour','19:00')::time AS end_at,
          COALESCE((f->'scheduling'->>'dailySendLimit')::integer,(v_base->>'dailySendLimit')::integer) AS quota,
          COALESCE(NULLIF(f->'scheduling'->'allowedWeekdays','[]'::jsonb),v_base->'allowedWeekdays','[1,2,3,4,5]'::jsonb) AS weekdays
      ) c
      WHERE (f->>'id' = ANY(v_active) OR f->>'id' = p_flow)
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(c.weekdays) d(value)
                    WHERE d.value::integer = EXTRACT(isodow FROM v_day)::integer);
      IF v_rate <= 0 THEN RAISE EXCEPTION 'No configured follow-up capacity'; END IF;
      v_gap := GREATEST(1,LEAST(1440,ceil(1/v_rate)::integer));

      SELECT count(*) INTO v_reserved
      FROM public.auto_contact_flow_jobs j
      WHERE j.flow_id=p_flow AND j.action_type='send_message'
        AND j.id IS DISTINCT FROM p_job AND NOT (j.id=ANY(p_ignore))
        AND (
          (j.status IN ('pending','processing') AND j.scheduled_at>=v_day_start AND j.scheduled_at<v_day_end)
          OR (j.status='completed' AND j.updated_at>=v_day_start AND j.updated_at<v_day_end)
        );
      IF v_reserved >= v_quota THEN CONTINUE; END IF;
    END IF;

    SELECT s.slot INTO v_candidate
    FROM generate_series(GREATEST(v_requested,v_window_start),
                         v_window_end - interval '1 minute',
                         interval '1 minute') AS s(slot)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.auto_contact_flow_jobs j
      WHERE j.flow_id=ANY(v_ids) AND j.action_type='send_message'
        AND j.status IN ('pending','processing')
        AND j.id IS DISTINCT FROM p_job AND NOT (j.id=ANY(p_ignore))
        AND (
          date_trunc('minute',j.scheduled_at AT TIME ZONE 'UTC') =
            date_trunc('minute',s.slot AT TIME ZONE 'UTC')
          OR (p_distribute AND j.flow_id=ANY(v_active)
            AND j.scheduled_at > s.slot-make_interval(mins=>v_gap)
            AND j.scheduled_at < s.slot+make_interval(mins=>v_gap))
        )
    )
    ORDER BY s.slot LIMIT 1;
    IF v_candidate IS NOT NULL THEN RETURN v_candidate; END IF;
  END LOOP;
  RAISE EXCEPTION 'No free follow-up reservation within 367 days';
END;
$slot$;
REVOKE ALL ON FUNCTION private.choose_inactivity_followup_slot(uuid,text,timestamptz,boolean,uuid[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.reserve_inactivity_followup_schedule()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $trigger$
BEGIN
  IF NEW.action_type <> 'send_message'
     OR NEW.status <> 'pending'
     OR NEW.flow_id NOT IN ('flow-inatividade-contato-inicial','flow-inatividade-em-atendimento','91bd8fe4-a695-4a43-992b-69815698e5d5') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status='pending' AND OLD.scheduled_at IS NOT DISTINCT FROM NEW.scheduled_at
       AND OLD.flow_id=NEW.flow_id AND OLD.action_type=NEW.action_type THEN RETURN NEW; END IF;
    NEW.scheduled_at := private.choose_inactivity_followup_slot(
      NEW.id,NEW.flow_id,NEW.scheduled_at,
      OLD.flow_id IS DISTINCT FROM NEW.flow_id OR OLD.action_type IS DISTINCT FROM NEW.action_type);
  ELSE
    NEW.scheduled_at := private.choose_inactivity_followup_slot(NEW.id,NEW.flow_id,NEW.scheduled_at,true);
  END IF;
  RETURN NEW;
END;
$trigger$;
REVOKE ALL ON FUNCTION private.reserve_inactivity_followup_schedule() FROM PUBLIC, anon, authenticated;

-- Reflow only the currently active pair. The paused old-lead flow remains
-- paused and its pending jobs are not touched. Never alter lead/step/status.
DO $backfill$
DECLARE
  j record;
  v_ignore uuid[];
  v_new timestamptz;
BEGIN
  SELECT COALESCE(array_agg(id),ARRAY[]::uuid[]) INTO v_ignore
  FROM public.auto_contact_flow_jobs
  WHERE flow_id IN ('flow-inatividade-contato-inicial','flow-inatividade-em-atendimento')
    AND action_type='send_message' AND status='pending';
  FOR j IN
    SELECT id,flow_id,scheduled_at FROM public.auto_contact_flow_jobs
    WHERE id=ANY(v_ignore)
    ORDER BY scheduled_at,created_at,id
  LOOP
    v_ignore := array_remove(v_ignore,j.id);
    v_new := private.choose_inactivity_followup_slot(j.id,j.flow_id,j.scheduled_at,true,v_ignore);
    UPDATE public.auto_contact_flow_jobs SET scheduled_at=v_new WHERE id=j.id;
  END LOOP;
END;
$backfill$;

-- Database-level invariant, not just a best-effort check in the edge worker.
CREATE UNIQUE INDEX auto_contact_followup_unique_scheduled_minute
ON public.auto_contact_flow_jobs ((date_trunc('minute',scheduled_at AT TIME ZONE 'UTC')))
WHERE action_type='send_message' AND status IN ('pending','processing')
  AND flow_id IN ('flow-inatividade-contato-inicial','flow-inatividade-em-atendimento','91bd8fe4-a695-4a43-992b-69815698e5d5');

CREATE TRIGGER reserve_inactivity_followup_schedule
BEFORE INSERT OR UPDATE OF scheduled_at,status,flow_id,action_type
ON public.auto_contact_flow_jobs
FOR EACH ROW EXECUTE FUNCTION private.reserve_inactivity_followup_schedule();

COMMIT;
