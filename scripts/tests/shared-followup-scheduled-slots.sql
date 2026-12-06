-- Run ONLY against a fresh disposable PostgreSQL database:
-- psql -X -v ON_ERROR_STOP=1 "$TEST_DATABASE_URL" -f scripts/tests/shared-followup-scheduled-slots.sql
-- No production data or WhatsApp provider is required.
\set ON_ERROR_STOP on
DO $guard$
BEGIN
  IF to_regclass('public.auto_contact_flow_jobs') IS NOT NULL
    OR to_regclass('public.integration_settings') IS NOT NULL THEN
    RAISE EXCEPTION 'This fixture requires a fresh disposable database';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
END
$guard$;
CREATE SCHEMA IF NOT EXISTS private;
CREATE TABLE public.integration_settings (slug text PRIMARY KEY, settings jsonb NOT NULL);
CREATE TABLE public.auto_contact_flow_jobs (
  id uuid PRIMARY KEY, flow_id text NOT NULL, action_type text NOT NULL,
  status text NOT NULL, scheduled_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.integration_settings VALUES ('whatsapp_auto_contact',
  '{"scheduling":{"timezone":"America/Sao_Paulo","skipHolidays":false,"allowedWeekdays":[1,2,3,4,5,6]},
    "flows":[
      {"id":"flow-inatividade-contato-inicial","ativo":true,"scheduling":{"startHour":"10:00","endHour":"18:00","dailySendLimit":5}},
      {"id":"flow-inatividade-em-atendimento","ativo":true,"scheduling":{"startHour":"10:00","endHour":"18:00","dailySendLimit":5}},
      {"id":"91bd8fe4-a695-4a43-992b-69815698e5d5","ativo":false,"scheduling":{"startHour":"10:45","endHour":"19:00","dailySendLimit":5}}
    ]}'::jsonb);
-- Start on the next Monday, independent of when the fixture runs.
CREATE TABLE public.fixture_date AS
SELECT ((((now() AT TIME ZONE 'America/Sao_Paulo')::date
  + (8-EXTRACT(isodow FROM now() AT TIME ZONE 'America/Sao_Paulo')::integer))
  + time '10:00') AT TIME ZONE 'America/Sao_Paulo') AS start_at;
INSERT INTO public.auto_contact_flow_jobs(id,flow_id,action_type,status,scheduled_at,created_at)
SELECT md5('followup-'||n)::uuid,
  CASE WHEN n%2=0 THEN 'flow-inatividade-contato-inicial' ELSE 'flow-inatividade-em-atendimento' END,
  'send_message','pending',start_at,start_at + n*interval '1 second'
FROM public.fixture_date CROSS JOIN generate_series(1,12) n;
-- Unrelated lead-created outreach and non-message step must not move.
INSERT INTO public.auto_contact_flow_jobs(id,flow_id,action_type,status,scheduled_at)
SELECT md5('other')::uuid,'flow-1767987622968','send_message','pending',start_at FROM public.fixture_date
UNION ALL SELECT md5('status-step')::uuid,'flow-inatividade-contato-inicial','update_status','pending',start_at FROM public.fixture_date;
\ir ../../supabase/migrations/20261206235648_shared_followup_scheduled_slots.sql
DO $assert$
DECLARE
  v_start timestamptz := (SELECT start_at FROM public.fixture_date);
BEGIN
  IF (SELECT count(*) FROM public.auto_contact_flow_jobs WHERE action_type='send_message' AND flow_id LIKE 'flow-inatividade-%') <> 12
    THEN RAISE EXCEPTION 'Backfill lost jobs'; END IF;
  IF (SELECT count(*) FROM public.auto_contact_flow_jobs WHERE flow_id LIKE 'flow-inatividade-%' AND action_type='send_message' AND scheduled_at < v_start + interval '8 hours') <> 10
    THEN RAISE EXCEPTION 'Expected ten reservations on first day'; END IF;
  IF EXISTS (
    SELECT 1 FROM (
      SELECT scheduled_at,lag(scheduled_at) OVER (ORDER BY scheduled_at) prev
      FROM public.auto_contact_flow_jobs WHERE flow_id LIKE 'flow-inatividade-%' AND action_type='send_message'
    ) s WHERE scheduled_at-prev<interval '48 minutes'
  ) THEN RAISE EXCEPTION 'Expected shared 48-minute initial cadence'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.auto_contact_flow_jobs WHERE flow_id LIKE 'flow-inatividade-%' AND action_type='send_message'
    GROUP BY flow_id,(scheduled_at AT TIME ZONE 'America/Sao_Paulo')::date HAVING count(*)>5
  ) THEN RAISE EXCEPTION 'Per-flow quota exceeded'; END IF;
  IF EXISTS (SELECT 1 FROM public.auto_contact_flow_jobs WHERE id IN (md5('other')::uuid,md5('status-step')::uuid) AND scheduled_at<>v_start)
    THEN RAISE EXCEPTION 'Unrelated job changed'; END IF;

  -- Rescheduling into a reserved minute must select a different minute,
  -- and must not move earlier than the request.
  UPDATE public.auto_contact_flow_jobs SET scheduled_at=v_start
  WHERE id=md5('followup-12')::uuid;
  IF (SELECT scheduled_at FROM public.auto_contact_flow_jobs WHERE id=md5('followup-12')::uuid)<v_start
    THEN RAISE EXCEPTION 'Reservation moved earlier'; END IF;

  INSERT INTO public.auto_contact_flow_jobs(id,flow_id,action_type,status,scheduled_at)
  VALUES (md5('new-job')::uuid,'flow-inatividade-em-atendimento','send_message','pending',v_start);
  IF EXISTS (
    SELECT 1 FROM public.auto_contact_flow_jobs WHERE flow_id LIKE 'flow-inatividade-%' AND action_type='send_message'
    GROUP BY date_trunc('minute',scheduled_at AT TIME ZONE 'UTC') HAVING count(*)>1
  ) THEN RAISE EXCEPTION 'Duplicate minute after insert/reschedule'; END IF;

  -- Even direct transition to processing cannot bypass unique index.
  BEGIN
    INSERT INTO public.auto_contact_flow_jobs(id,flow_id,action_type,status,scheduled_at)
      SELECT md5('collision')::uuid,'flow-inatividade-em-atendimento','send_message','processing',scheduled_at
      FROM public.auto_contact_flow_jobs WHERE id=md5('followup-1')::uuid;
    RAISE EXCEPTION 'Expected unique constraint to reject collision';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END;
$assert$;
