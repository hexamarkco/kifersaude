BEGIN;

-- Stable IDs for new transitions. Historical labels come only from the CRM's
-- existing history and are used when they resolve to exactly one stage.
CREATE TABLE public.meta_funnel_stages (
  stage_id uuid PRIMARY KEY,
  milestone text NOT NULL CHECK (milestone IN ('qualified','converted','lost','duplicate')),
  rule_version text NOT NULL DEFAULT 'crm-funnel-v1' CHECK (length(rule_version) BETWEEN 1 AND 64)
);
INSERT INTO public.meta_funnel_stages(stage_id,milestone) VALUES
  ('85251243-f0bf-4b03-a020-12eecdacf258','qualified'),
  ('3f83fc0a-40da-482d-a362-4a9af96a570d','qualified'),
  ('92ca736c-5bc9-48af-bf01-589c836122e2','qualified'),
  ('97c1b01f-505f-43d0-8171-3fa970b7beb5','qualified'),
  ('e426dc42-d736-49b1-a8b5-a5c328283b34','converted'),
  ('e6dfc1b0-720d-446a-8ed1-d773f781bbba','lost'),
  ('bfcc30a9-f027-4a8f-ad15-627f1942a05a','duplicate');

ALTER TABLE public.meta_commercial_reviews
  ALTER COLUMN actor_id DROP NOT NULL,
  ALTER COLUMN eligible_business DROP NOT NULL,
  ALTER COLUMN lives DROP NOT NULL,
  ALTER COLUMN region_served DROP NOT NULL,
  ALTER COLUMN interest_confirmed DROP NOT NULL,
  ADD COLUMN funnel_kind text CHECK (funnel_kind IN ('qualified_lead','contract_completed')),
  ADD COLUMN stage_id uuid,
  ADD COLUMN evidence_source text CHECK (evidence_source IN ('authenticated','backend','database','autonomous','stage_history')),
  ADD COLUMN history_id uuid,
  ADD COLUMN corrected_at timestamptz,
  ADD COLUMN corrected_by uuid,
  ADD COLUMN correction_reason text,
  ADD CONSTRAINT meta_review_evidence CHECK (
    (funnel_kind IS NULL AND actor_id IS NOT NULL AND eligible_business IS NOT NULL
      AND lives IS NOT NULL AND region_served IS NOT NULL AND interest_confirmed IS NOT NULL)
    OR (funnel_kind IS NOT NULL AND stage_id IS NOT NULL AND evidence_source IS NOT NULL
      AND qualified AND eligible_business IS NULL AND lives IS NULL AND region_served IS NULL
      AND interest_confirmed IS NULL
      AND (evidence_source <> 'authenticated' OR actor_id IS NOT NULL)
      AND ((evidence_source = 'stage_history') = (history_id IS NOT NULL)))
  );
ALTER TABLE public.meta_commercial_reviews DROP CONSTRAINT meta_reviews_qualification_by_criteria;
ALTER TABLE public.meta_commercial_reviews ADD CONSTRAINT meta_reviews_qualification_by_criteria CHECK (
  CASE WHEN funnel_kind IS NOT NULL THEN qualified
    WHEN criteria_version = 'all-modalities-v2' THEN
      contracting_modality IS NOT NULL AND eligibility_confirmed IS NOT NULL
      AND qualified = (eligibility_confirmed AND lives >= 1 AND region_served AND interest_confirmed)
      AND eligible_business = (contracting_modality = 'business' AND eligibility_confirmed)
    ELSE qualified = (eligible_business AND lives >= 2 AND region_served AND interest_confirmed) END
);
CREATE UNIQUE INDEX meta_one_funnel_milestone ON public.meta_commercial_reviews(attribution_id,funnel_kind)
  WHERE funnel_kind IS NOT NULL;
ALTER TABLE public.meta_conversion_events ADD COLUMN dispatched_at timestamptz;

CREATE TABLE public.meta_capi_authorizations (
  reference text PRIMARY KEY CHECK (length(btrim(reference)) BETWEEN 1 AND 160 AND btrim(reference)=reference),
  dataset_id text NOT NULL CHECK (dataset_id ~ '^[0-9]{1,32}$'),
  ad_account_id text NOT NULL CHECK (ad_account_id ~ '^act_[0-9]+$'),
  qualified_event text NOT NULL CHECK (qualified_event ~ '^[A-Za-z][A-Za-z0-9_]{0,63}$'),
  contract_event text NOT NULL CHECK (contract_event ~ '^[A-Za-z][A-Za-z0-9_]{0,63}$' AND contract_event<>qualified_event),
  approved_by uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  earliest_event_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  paused_at timestamptz,
  paused_by uuid,
  revoked_at timestamptz,
  CHECK (expires_at > approved_at)
);
CREATE TABLE public.meta_capi_pause_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference text NOT NULL REFERENCES public.meta_capi_authorizations(reference),
  actor_id uuid NOT NULL,
  paused boolean NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_funnel_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_capi_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_capi_pause_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meta_funnel_stages,public.meta_capi_authorizations,public.meta_capi_pause_audit FROM PUBLIC,anon,authenticated,service_role;

-- Existing contacts have no reliable negotiation-to-form link. Preserve their
-- original CRM record and report the ambiguous attribution instead of guessing.
CREATE FUNCTION public.meta_funnel_attribution_issue(a public.meta_lead_attributions)
RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN a.traffic_type <> 'paid' THEN 'NOT_PAID'
    WHEN a.matched_existing THEN 'EXISTING_CONTACT'
    WHEN a.leadgen_id !~ '^[0-9]{15,17}$' OR coalesce(a.ad_id,'') !~ '^[0-9]+$'
      OR coalesce(a.adset_id,'') !~ '^[0-9]+$' OR coalesce(a.campaign_id,'') !~ '^[0-9]+$'
      THEN 'INCOMPLETE_ATTRIBUTION'
    WHEN NOT EXISTS (SELECT 1 FROM public.meta_lead_receipts r WHERE r.leadgen_id=a.leadgen_id
      AND r.lead_id=a.lead_id AND r.page_id=a.page_id AND r.form_id=a.form_id AND r.status='imported')
      THEN 'RECEIPT_MISMATCH' END;
$$;

CREATE FUNCTION public.meta_funnel_record(p_attr uuid,p_stage uuid,p_at timestamptz,p_source text,
  p_actor uuid,p_history uuid DEFAULT NULL,p_capture_qualification boolean DEFAULT true)
RETURNS void LANGUAGE sql SET search_path = pg_catalog, public AS $$
  INSERT INTO public.meta_commercial_reviews(attribution_id,actor_id,criteria_version,qualified,
    reviewed_at,funnel_kind,stage_id,evidence_source,history_id)
  SELECT a.id,p_actor,s.rule_version,true,p_at,k.kind,p_stage,p_source,p_history
  FROM public.meta_lead_attributions a CROSS JOIN public.meta_funnel_stages s
  CROSS JOIN (VALUES ('qualified_lead'),('contract_completed')) k(kind)
  WHERE a.id=p_attr AND s.stage_id=p_stage AND s.milestone IN ('qualified','converted')
    AND ((k.kind='qualified_lead' AND p_capture_qualification) OR (k.kind='contract_completed' AND s.milestone='converted'))
    AND p_at>=a.meta_created_at AND p_at>=a.imported_at
    AND public.meta_funnel_attribution_issue(a) IS NULL
  ON CONFLICT (attribution_id,funnel_kind) WHERE funnel_kind IS NOT NULL DO UPDATE
    SET reviewed_at=excluded.reviewed_at, stage_id=excluded.stage_id, actor_id=excluded.actor_id,
      evidence_source=excluded.evidence_source, history_id=excluded.history_id, criteria_version=excluded.criteria_version
    WHERE excluded.reviewed_at < meta_commercial_reviews.reviewed_at
      AND meta_commercial_reviews.corrected_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.meta_conversion_events e WHERE e.review_id=meta_commercial_reviews.id);
$$;

CREATE FUNCTION public.meta_capture_funnel_stage()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_attr uuid; v_actor uuid; v_source text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.meta_funnel_stages WHERE stage_id=NEW.status_id AND milestone IN ('qualified','converted'))
    OR EXISTS (SELECT 1 FROM public.meta_funnel_stages WHERE stage_id=OLD.status_id AND milestone='duplicate')
    THEN RETURN NEW; END IF;
  SELECT id INTO v_attr FROM public.meta_lead_attributions a
    WHERE lead_id=NEW.id AND public.meta_funnel_attribution_issue(a) IS NULL
    ORDER BY imported_at,id LIMIT 1;
  IF v_attr IS NOT NULL THEN
    v_actor := auth.uid();
    v_source := CASE
      WHEN current_setting('request.path',true)='/rpc/complete_ai_autonomous_attendance_handoff' THEN 'autonomous'
      WHEN v_actor IS NOT NULL THEN 'authenticated'
      WHEN nullif(current_setting('request.jwt.claims',true),'') IS NOT NULL THEN 'backend'
      ELSE 'database' END;
    PERFORM public.meta_funnel_record(v_attr,NEW.status_id,clock_timestamp(),v_source,v_actor,NULL,
      NOT EXISTS (SELECT 1 FROM public.meta_funnel_stages WHERE stage_id=OLD.status_id AND milestone IN ('qualified','converted')));
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER meta_capture_funnel_stage AFTER UPDATE ON public.leads FOR EACH ROW
  WHEN (OLD.status_id IS DISTINCT FROM NEW.status_id) EXECUTE FUNCTION public.meta_capture_funnel_stage();

CREATE FUNCTION public.meta_funnel_historical(p_attr uuid)
RETURNS TABLE(kind text,stage_id uuid,occurred_at timestamptz,history_id uuid)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT DISTINCT ON (k.kind) k.kind,s.stage_id,h.created_at,h.id
  FROM public.meta_lead_attributions a
  JOIN public.lead_status_history h ON h.lead_id=a.lead_id AND h.created_at>=greatest(a.meta_created_at,a.imported_at)
  JOIN private.lead_status_aliases destination ON destination.name_key=lower(btrim(h.status_novo))
  JOIN public.meta_funnel_stages s ON s.stage_id=destination.status_id
  LEFT JOIN private.lead_status_aliases origin ON origin.name_key=lower(btrim(h.status_anterior))
  LEFT JOIN public.meta_funnel_stages previous ON previous.stage_id=origin.status_id
  CROSS JOIN (VALUES ('qualified_lead'),('contract_completed')) k(kind)
  WHERE a.id=p_attr AND public.meta_funnel_attribution_issue(a) IS NULL
    AND s.milestone IN ('qualified','converted')
    AND ((k.kind='qualified_lead' AND coalesce(previous.milestone,'') NOT IN ('qualified','converted'))
      OR (k.kind='contract_completed' AND s.milestone='converted'))
    AND previous.milestone IS DISTINCT FROM 'duplicate'
    AND lower(btrim(h.status_anterior)) IS DISTINCT FROM lower(btrim(h.status_novo))
    AND h.created_at<=now()
  ORDER BY k.kind,h.created_at,h.id;
$$;

-- Conversion follows the CRM milestone. Contracts provide traceability only.
-- A directly linked or shared-opportunity contract must be uniquely identifiable.
CREATE FUNCTION public.meta_funnel_contracts(p_attr uuid)
RETURNS TABLE(contract_id uuid,opportunity_id uuid)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT c.id, CASE WHEN c.lead_id<>a.lead_id THEN related.id END
  FROM public.meta_lead_attributions a
  JOIN public.contracts c ON c.created_at>=greatest(a.meta_created_at,a.imported_at)
  LEFT JOIN LATERAL (
    SELECT o.id FROM public.opportunities o
      JOIN public.opportunity_leads lead ON lead.opportunity_id=o.id AND lead.lead_id=a.lead_id AND lead.removed_at IS NULL
      JOIN public.opportunity_leads beneficiary ON beneficiary.opportunity_id=o.id AND beneficiary.lead_id=c.lead_id AND beneficiary.removed_at IS NULL
    WHERE NOT o.archived ORDER BY o.id LIMIT 1
  ) related ON c.lead_id<>a.lead_id
  WHERE a.id=p_attr AND (c.lead_id=a.lead_id OR related.id IS NOT NULL);
$$;

CREATE FUNCTION public.meta_funnel_reconcile()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_count integer;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('meta-funnel-reconcile',0)) THEN RETURN 0; END IF;
  -- Re-read recorded history in batches. Missing historical dates are never
  -- filled from the current column or from leads.updated_at.
  PERFORM public.meta_funnel_record(a.id,h.stage_id,h.occurred_at,'stage_history',NULL,h.history_id,h.kind='qualified_lead')
  FROM public.meta_lead_attributions a CROSS JOIN LATERAL public.meta_funnel_historical(a.id) h
  WHERE NOT EXISTS (SELECT 1 FROM public.meta_commercial_reviews r
    WHERE r.attribution_id=a.id AND r.funnel_kind=h.kind AND
      (r.reviewed_at<=h.occurred_at OR r.corrected_at IS NOT NULL OR EXISTS
        (SELECT 1 FROM public.meta_conversion_events e WHERE e.review_id=r.id)))
  ORDER BY h.occurred_at,a.id LIMIT 500;

  WITH candidates AS (
    SELECT r.id,r.attribution_id,c.contract_id,c.opportunity_id
    FROM public.meta_commercial_reviews r
    CROSS JOIN LATERAL (
      SELECT m.*,count(*) OVER () AS matches FROM public.meta_funnel_contracts(r.attribution_id) m
    ) c
    WHERE r.funnel_kind='contract_completed' AND r.corrected_at IS NULL AND NOT r.contract_completed
      AND c.matches=1
      AND NOT EXISTS (SELECT 1 FROM public.meta_conversion_events e
        WHERE e.kind='contract_completed' AND e.subject_key=c.contract_id::text AND e.attribution_id<>r.attribution_id)
    ORDER BY r.reviewed_at,r.id LIMIT 500
  )
  UPDATE public.meta_commercial_reviews r
    SET contract_id=c.contract_id,opportunity_id=c.opportunity_id,contract_completed=true,sale_closed=true
  FROM candidates c WHERE r.id=c.id AND r.corrected_at IS NULL AND NOT r.contract_completed;

  -- Adopt an unsent legacy draft only when it has no routing or attempt.
  UPDATE public.meta_conversion_events e SET review_id=r.id,occurred_at=r.reviewed_at
  FROM public.meta_commercial_reviews r
  WHERE e.attribution_id=r.attribution_id AND e.kind=r.funnel_kind AND r.corrected_at IS NULL
    AND e.subject_key=coalesce(r.contract_id::text,'qualification')
    AND e.status='held' AND e.dataset_id IS NULL AND e.attempts=0 AND e.review_id<>r.id;

  INSERT INTO public.meta_conversion_events(attribution_id,review_id,kind,subject_key,occurred_at)
  SELECT r.attribution_id,r.id,r.funnel_kind,coalesce(r.contract_id::text,'qualification'),r.reviewed_at
  FROM public.meta_commercial_reviews r
  WHERE r.funnel_kind IS NOT NULL AND r.corrected_at IS NULL
    AND (r.funnel_kind='qualified_lead' OR r.contract_completed)
    AND NOT EXISTS (SELECT 1 FROM public.meta_conversion_events e
      WHERE (e.attribution_id=r.attribution_id AND e.kind=r.funnel_kind)
        OR (e.kind='contract_completed' AND e.subject_key=r.contract_id::text))
  ORDER BY r.reviewed_at,r.id LIMIT 500
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE FUNCTION public.meta_capi_gate(p_reference text,p_dataset text,p_qualified text,p_contract text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN a.reference IS NULL THEN 'AUTHORIZATION_MISSING'
    WHEN a.revoked_at IS NOT NULL OR a.expires_at<=now() OR a.approved_at>now() THEN 'AUTHORIZATION_INACTIVE'
    WHEN a.paused_at IS NOT NULL THEN 'GLOBALLY_PAUSED'
    WHEN a.dataset_id IS DISTINCT FROM p_dataset OR a.ad_account_id IS DISTINCT FROM s.settings->>'adAccountId' THEN 'DATASET_MISMATCH'
    WHEN a.qualified_event IS DISTINCT FROM p_qualified OR a.contract_event IS DISTINCT FROM p_contract THEN 'EVENT_MAPPING_MISMATCH'
    END
  FROM (SELECT p_reference AS reference) request
  LEFT JOIN public.meta_capi_authorizations a USING(reference)
  LEFT JOIN public.integration_settings s ON s.slug='facebook_ads_manager';
$$;

CREATE FUNCTION public.meta_capi_set_pause(p_actor uuid,p_reference text,p_paused boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id=p_actor AND role='admin') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  UPDATE public.meta_capi_authorizations SET paused_at=CASE WHEN p_paused THEN now() END,paused_by=p_actor
  WHERE reference=p_reference AND revoked_at IS NULL AND expires_at>now() AND (paused_at IS NOT NULL) IS DISTINCT FROM p_paused;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.meta_capi_pause_audit(reference,actor_id,paused) VALUES(p_reference,p_actor,p_paused);
  RETURN true;
END;
$$;

CREATE FUNCTION public.meta_funnel_correct(p_actor uuid,p_attribution uuid,p_kind text,p_reason text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_review uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id=p_actor AND role='admin') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF length(btrim(coalesce(p_reason,''))) NOT BETWEEN 1 AND 300 THEN RAISE EXCEPTION 'INVALID_REVIEW'; END IF;
  UPDATE public.meta_commercial_reviews SET corrected_at=clock_timestamp(),corrected_by=p_actor,correction_reason=btrim(p_reason)
  WHERE attribution_id=p_attribution AND funnel_kind=p_kind AND corrected_at IS NULL RETURNING id INTO v_review;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.meta_conversion_events SET status='dead',last_error_code='COMMERCIAL_SIGNAL_REVOKED'
    WHERE review_id=v_review AND status IN ('held','pending');
  RETURN true;
END;
$$;

CREATE FUNCTION public.meta_capi_claim(p_reference text,p_dataset text,p_qualified text,p_contract text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_event public.meta_conversion_events; v_earliest timestamptz;
BEGIN
  IF public.meta_capi_gate(p_reference,p_dataset,p_qualified,p_contract) IS NOT NULL THEN RETURN NULL; END IF;
  SELECT earliest_event_at INTO STRICT v_earliest FROM public.meta_capi_authorizations WHERE reference=p_reference;
  WITH released AS (
    SELECT e.event_id FROM public.meta_conversion_events e JOIN public.meta_commercial_reviews r ON r.id=e.review_id
    WHERE e.status='held' AND r.funnel_kind=e.kind AND r.corrected_at IS NULL
      AND e.occurred_at>=v_earliest AND e.occurred_at>now()-interval '7 days' AND e.occurred_at<=now()
      AND (e.dataset_id IS NULL OR (e.dataset_id=p_dataset AND e.approval_reference=p_reference
        AND e.event_name=CASE WHEN e.kind='qualified_lead' THEN p_qualified ELSE p_contract END))
    ORDER BY e.occurred_at,e.event_id LIMIT 100 FOR UPDATE OF e SKIP LOCKED
  )
  UPDATE public.meta_conversion_events e SET status='pending',dataset_id=p_dataset,approval_reference=p_reference,
    event_name=CASE WHEN e.kind='qualified_lead' THEN p_qualified ELSE p_contract END,next_attempt_at=now(),last_error_code=NULL
  FROM released r WHERE e.event_id=r.event_id;

  SELECT e.* INTO v_event FROM public.meta_conversion_events e JOIN public.meta_commercial_reviews r ON r.id=e.review_id
  WHERE e.dataset_id=p_dataset AND e.approval_reference=p_reference AND r.funnel_kind=e.kind
    AND e.event_name=CASE WHEN e.kind='qualified_lead' THEN p_qualified ELSE p_contract END
    AND e.occurred_at>=v_earliest AND e.occurred_at>now()-interval '7 days' AND e.occurred_at<=now()
    AND ((e.status='pending' AND e.next_attempt_at<=now()) OR (e.status='processing' AND e.locked_until<now()))
  ORDER BY e.next_attempt_at,e.event_id LIMIT 1 FOR UPDATE OF e SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_event.attempts>=8 THEN
    UPDATE public.meta_conversion_events SET status='dead',locked_until=NULL,last_error_code='ATTEMPTS_EXHAUSTED'
      WHERE event_id=v_event.event_id;
    INSERT INTO public.meta_integration_attempts(direction,entity_id,attempt,outcome,error_code)
      VALUES ('outbound',v_event.event_id::text,v_event.attempts,'dead','ATTEMPTS_EXHAUSTED');
    RETURN NULL;
  END IF;
  UPDATE public.meta_conversion_events SET status='processing',attempts=attempts+1,
    lock_token=gen_random_uuid(),locked_until=now()+interval '2 minutes'
    WHERE event_id=v_event.event_id RETURNING * INTO v_event;
  INSERT INTO public.meta_integration_attempts(direction,entity_id,attempt,outcome)
    VALUES ('outbound',v_event.event_id::text,v_event.attempts,'started');
  RETURN to_jsonb(v_event) || (SELECT jsonb_build_object('leadgen_id',a.leadgen_id,'meta_created_at',a.meta_created_at)
    FROM public.meta_lead_attributions a WHERE a.id=v_event.attribution_id);
END;
$$;

CREATE FUNCTION public.meta_capi_validate(p_id uuid,p_lock uuid,p_reference text,p_dataset text,p_qualified text,p_contract text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT coalesce(public.meta_capi_gate(p_reference,p_dataset,p_qualified,p_contract),
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM public.meta_conversion_events e
      JOIN public.meta_commercial_reviews r ON r.id=e.review_id
      JOIN public.meta_lead_attributions a ON a.id=e.attribution_id
      WHERE e.event_id=p_id AND e.lock_token=p_lock AND e.status='processing' AND e.locked_until>now()
        AND e.approval_reference=p_reference AND e.dataset_id=p_dataset
        AND r.funnel_kind=e.kind AND r.corrected_at IS NULL
        AND public.meta_funnel_attribution_issue(a) IS NULL
        AND (e.kind='qualified_lead' OR (r.contract_completed AND r.contract_id::text=e.subject_key
          AND public.meta_ads_contract_is_related(a.lead_id,greatest(a.meta_created_at,a.imported_at),r.contract_id,r.opportunity_id)))
    ) THEN 'COMMERCIAL_SIGNAL_REVOKED' END);
$$;

-- The existing finish RPC sets sent_at only after a positive acknowledgment.
CREATE FUNCTION public.meta_capi_record_dispatch(p_id uuid,p_lock uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE public.meta_conversion_events SET dispatched_at=clock_timestamp()
  WHERE event_id=p_id AND lock_token=p_lock AND status='processing';
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.meta_funnel_attribution_issue(public.meta_lead_attributions),
  public.meta_funnel_record(uuid,uuid,timestamptz,text,uuid,uuid,boolean),public.meta_capture_funnel_stage(),
  public.meta_funnel_historical(uuid),public.meta_funnel_contracts(uuid),
  public.meta_funnel_reconcile(),public.meta_capi_gate(text,text,text,text),
  public.meta_capi_set_pause(uuid,text,boolean),public.meta_funnel_correct(uuid,uuid,text,text),
  public.meta_capi_claim(text,text,text,text),public.meta_capi_validate(uuid,uuid,text,text,text,text),
  public.meta_capi_record_dispatch(uuid,uuid)
FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.meta_funnel_reconcile(),public.meta_capi_gate(text,text,text,text),
  public.meta_capi_set_pause(uuid,text,boolean),public.meta_funnel_correct(uuid,uuid,text,text),
  public.meta_capi_claim(text,text,text,text),public.meta_capi_validate(uuid,uuid,text,text,text,text),
  public.meta_capi_record_dispatch(uuid,uuid) TO service_role;

CREATE FUNCTION public.meta_funnel_report(p_actor uuid,p_from date,p_to date,
  p_campaign text DEFAULT NULL,p_adset text DEFAULT NULL,p_ad text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id=p_actor AND role='admin') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to<p_from OR p_to-p_from>365 THEN RAISE EXCEPTION 'INVALID_REPORT_PERIOD'; END IF;
  RETURN (
    WITH period AS (
      SELECT a.*,s.milestone AS current_stage,public.meta_funnel_attribution_issue(a) AS attribution_issue
      FROM public.meta_lead_attributions a JOIN public.leads l ON l.id=a.lead_id
      LEFT JOIN public.meta_funnel_stages s ON s.stage_id=l.status_id
      WHERE a.meta_created_at>=p_from::timestamp AT TIME ZONE 'America/Sao_Paulo'
        AND a.meta_created_at<(p_to+1)::timestamp AT TIME ZONE 'America/Sao_Paulo'
    ), cohort AS (
      SELECT * FROM period
      WHERE (p_campaign IS NULL OR campaign_id=p_campaign)
        AND (p_adset IS NULL OR adset_id=p_adset)
        AND (p_ad IS NULL OR ad_id=p_ad)
    ), results AS (
      SELECT a.*,l.nome_completo AS lead_name,q.reviewed_at AS qualified_at,v.reviewed_at AS converted_at,
        q.corrected_at AS qualification_corrected_at,v.corrected_at AS conversion_corrected_at,
        CASE
          WHEN a.attribution_issue IS NOT NULL THEN a.attribution_issue
          WHEN v.corrected_at IS NULL AND v.id IS NOT NULL AND NOT v.contract_completed THEN
            CASE (SELECT count(*) FROM public.meta_funnel_contracts(a.id))
              WHEN 0 THEN 'CONTRACT_MISSING' WHEN 1 THEN 'CONTRACT_ALREADY_ATTRIBUTED' ELSE 'CONTRACT_AMBIGUOUS' END
          WHEN v.corrected_at IS NULL AND v.id IS NOT NULL AND v.contract_completed AND NOT EXISTS (
            SELECT 1 FROM public.meta_conversion_events e WHERE e.review_id=v.id
          ) AND EXISTS (SELECT 1 FROM public.meta_conversion_events e WHERE e.kind='contract_completed' AND e.subject_key=v.contract_id::text)
            THEN 'CONTRACT_ALREADY_ATTRIBUTED'
          WHEN (q.id IS NULL AND a.current_stage IN ('qualified','converted')) OR (v.id IS NULL AND a.current_stage='converted')
            THEN 'STAGE_HISTORY_MISSING'
        END AS reconciliation_issue,
        CASE WHEN q.corrected_at IS NOT NULL THEN 'corrected'
          WHEN q.id IS NOT NULL THEN 'qualified'
          WHEN a.attribution_issue IS NOT NULL THEN 'unattributed'
          WHEN a.current_stage IN ('qualified','converted') THEN 'qualified_without_date'
          WHEN a.current_stage='lost' THEN 'disqualified'
          WHEN a.current_stage='duplicate' THEN 'duplicate'
          ELSE 'awaiting' END AS commercial_status
      FROM cohort a JOIN public.leads l ON l.id=a.lead_id
      LEFT JOIN public.meta_commercial_reviews q ON q.attribution_id=a.id AND q.funnel_kind='qualified_lead'
      LEFT JOIN public.meta_commercial_reviews v ON v.attribution_id=a.id AND v.funnel_kind='contract_completed'
    ), events AS (
      SELECT e.* FROM public.meta_conversion_events e JOIN cohort a ON a.id=e.attribution_id
    ), options AS (
      SELECT DISTINCT campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name FROM period
    )
    SELECT jsonb_build_object(
      'adAccountId',(SELECT settings->>'adAccountId' FROM public.integration_settings WHERE slug='facebook_ads_manager'),
      'received',(SELECT count(*) FROM cohort),
      'paidReceived',(SELECT count(*) FROM cohort WHERE traffic_type='paid'),
      'crmLeads',(SELECT count(DISTINCT lead_id) FROM cohort),
      'qualified',(SELECT count(*) FROM results WHERE commercial_status IN ('qualified','qualified_without_date')),
      'qualifiedWithDate',(SELECT count(*) FROM results WHERE commercial_status='qualified'),
      'converted',(SELECT count(*) FROM results WHERE conversion_corrected_at IS NULL
        AND (converted_at IS NOT NULL OR (current_stage='converted' AND attribution_issue IS NULL))),
      'disqualified',(SELECT count(*) FROM results WHERE commercial_status='disqualified'),
      'awaiting',(SELECT count(*) FROM results WHERE commercial_status='awaiting'),
      'reconciliationPending',(SELECT count(*) FROM results WHERE reconciliation_issue IS NOT NULL AND reconciliation_issue<>'NOT_PAID'),
      'eventsGenerated',(SELECT count(*) FROM events),
      'eventsReleased',(SELECT count(*) FROM events WHERE dataset_id IS NOT NULL),
      'eventsHeld',(SELECT count(*) FROM events WHERE status='held'),
      'eventsPending',(SELECT count(*) FROM events WHERE status IN ('pending','processing')),
      'eventsDispatched',(SELECT count(*) FROM events WHERE dispatched_at IS NOT NULL OR sent_at IS NOT NULL),
      'eventsAccepted',(SELECT count(*) FROM events WHERE status='sent' AND sent_at IS NOT NULL),
      'eventsFailed',(SELECT count(*) FROM events WHERE status='dead'),
      'lastAcceptedAt',(SELECT max(sent_at) FROM events WHERE status='sent'),
      'options',coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.campaign_id,o.adset_id,o.ad_id) FROM options o),'[]'::jsonb),
      'rows',coalesce((SELECT jsonb_agg(to_jsonb(items) ORDER BY items.meta_created_at DESC,items.id) FROM (
        SELECT a.id,a.lead_name,a.meta_created_at,a.commercial_status,a.qualified_at,a.converted_at,
          a.qualification_corrected_at,a.conversion_corrected_at,a.reconciliation_issue,a.ad_name,
          coalesce((SELECT jsonb_agg(jsonb_build_object('kind',e.kind,'status',e.status,
            'eventId',e.event_id,'occurredAt',e.occurred_at,'released',e.dataset_id IS NOT NULL,
            'dispatchedAt',coalesce(e.dispatched_at,e.sent_at),'acceptedAt',e.sent_at,'error',e.last_error_code) ORDER BY e.occurred_at,e.event_id)
            FROM events e WHERE e.attribution_id=a.id),'[]'::jsonb) AS events
        FROM results a ORDER BY a.meta_created_at DESC,a.id LIMIT 50
      ) items),'[]'::jsonb)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.meta_funnel_report(uuid,date,date,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.meta_funnel_report(uuid,date,date,text,text,text) TO service_role;

-- Read-only migration rehearsal. Intentionally independent of transport settings.
CREATE FUNCTION public.meta_funnel_dry_run()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH evidence AS (
    SELECT a.id,public.meta_funnel_attribution_issue(a) AS attribution_issue,s.milestone,
      coalesce(q.reviewed_at,history.qualified_at) AS qualified_at,
      coalesce(v.reviewed_at,history.converted_at) AS converted_at,
      q.corrected_at AS qualification_corrected_at,v.corrected_at AS conversion_corrected_at,
      contracts.total AS linked_contracts,contracts.available AS available_contracts
    FROM public.meta_lead_attributions a JOIN public.leads l ON l.id=a.lead_id
    LEFT JOIN public.meta_funnel_stages s ON s.stage_id=l.status_id
    LEFT JOIN public.meta_commercial_reviews q ON q.attribution_id=a.id AND q.funnel_kind='qualified_lead'
    LEFT JOIN public.meta_commercial_reviews v ON v.attribution_id=a.id AND v.funnel_kind='contract_completed'
    LEFT JOIN LATERAL (
      SELECT min(h.occurred_at) FILTER (WHERE h.kind='qualified_lead') AS qualified_at,
        min(h.occurred_at) FILTER (WHERE h.kind='contract_completed') AS converted_at
      FROM public.meta_funnel_historical(a.id) h
    ) history ON true
    LEFT JOIN LATERAL (
      SELECT count(*) AS total,count(*) FILTER (WHERE NOT EXISTS (
        SELECT 1 FROM public.meta_conversion_events e WHERE e.kind='contract_completed'
          AND e.subject_key=c.contract_id::text AND e.attribution_id<>a.id)) AS available
      FROM public.meta_funnel_contracts(a.id) c
    ) contracts ON coalesce(v.reviewed_at,history.converted_at) IS NOT NULL
  ), eligible AS (
    SELECT * FROM evidence WHERE attribution_issue IS NULL
  ), candidates AS (
    SELECT a.id,k.kind,k.occurred_at FROM eligible a CROSS JOIN LATERAL (VALUES
      ('qualified_lead',CASE WHEN a.qualification_corrected_at IS NULL THEN a.qualified_at END),
      ('contract_completed',CASE WHEN a.conversion_corrected_at IS NULL AND a.linked_contracts=1 AND a.available_contracts=1 THEN a.converted_at END)
    ) k(kind,occurred_at)
    WHERE k.occurred_at IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.meta_conversion_events e WHERE e.attribution_id=a.id AND e.kind=k.kind)
  )
  SELECT jsonb_build_object(
    'eligible',(SELECT count(*) FROM eligible),
    'qualified',(SELECT count(*) FROM eligible WHERE qualification_corrected_at IS NULL
      AND (qualified_at IS NOT NULL OR milestone IN ('qualified','converted'))),
    'converted',(SELECT count(*) FROM eligible WHERE conversion_corrected_at IS NULL
      AND (converted_at IS NOT NULL OR milestone='converted')),
    'awaiting',(SELECT count(*) FROM eligible WHERE qualified_at IS NULL
      AND coalesce(milestone,'') NOT IN ('qualified','converted','lost','duplicate')),
    'missingStageHistory',(SELECT count(*) FROM eligible WHERE (qualified_at IS NULL AND milestone IN ('qualified','converted'))
      OR (converted_at IS NULL AND milestone='converted')),
    'contractPending',(SELECT count(*) FROM eligible WHERE converted_at IS NOT NULL AND conversion_corrected_at IS NULL
      AND (linked_contracts<>1 OR available_contracts<>1)),
    'attributionIssues',(SELECT coalesce(jsonb_object_agg(attribution_issue,total),'{}'::jsonb) FROM
      (SELECT attribution_issue,count(*) AS total FROM evidence WHERE attribution_issue IS NOT NULL GROUP BY attribution_issue) issues),
    'inWindow',(SELECT count(*) FROM candidates WHERE occurred_at>now()-interval '7 days' AND occurred_at<=now()),
    'outsideWindow',(SELECT count(*) FROM candidates WHERE occurred_at<=now()-interval '7 days')
  );
$$;

REVOKE ALL ON FUNCTION public.meta_funnel_dry_run() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.meta_funnel_dry_run() TO service_role;

COMMIT;
