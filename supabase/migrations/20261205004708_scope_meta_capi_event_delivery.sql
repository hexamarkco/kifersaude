BEGIN;

ALTER TABLE public.meta_capi_authorizations
  ADD COLUMN form_id text CHECK (form_id ~ '^[0-9]+$'),
  ADD COLUMN contract_completed_approved boolean NOT NULL DEFAULT false;

-- Scope follows the approved form and the time of submission, including for later funnel events.
CREATE FUNCTION public.meta_capi_event_in_scope(
  e public.meta_conversion_events,
  a public.meta_lead_attributions,
  approval public.meta_capi_authorizations
)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT a.campaign_id=approval.campaign_id
    AND a.form_id=approval.form_id
    AND a.meta_created_at>=approval.earliest_event_at
    AND e.occurred_at>=approval.earliest_event_at
    AND e.occurred_at>now()-interval '7 days'
    AND e.occurred_at<=now()
    AND CASE e.kind
      WHEN 'initial_lead' THEN approval.initial_lead_approved
      WHEN 'qualified_lead' THEN true
      WHEN 'contract_completed' THEN approval.contract_completed_approved
      ELSE false
    END;
$$;

REVOKE ALL ON FUNCTION public.meta_capi_event_in_scope(
  public.meta_conversion_events,public.meta_lead_attributions,public.meta_capi_authorizations
) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.meta_capi_gate(p_reference text,p_dataset text,p_qualified text,p_contract text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN a.reference IS NULL THEN 'AUTHORIZATION_MISSING'
    WHEN a.revoked_at IS NOT NULL OR a.expires_at<=now() OR a.approved_at>now() THEN 'AUTHORIZATION_INACTIVE'
    WHEN a.paused_at IS NOT NULL THEN 'GLOBALLY_PAUSED'
    WHEN a.dataset_id IS DISTINCT FROM p_dataset OR a.ad_account_id IS DISTINCT FROM s.settings->>'adAccountId' THEN 'DATASET_MISMATCH'
    WHEN a.campaign_id IS NULL THEN 'CAMPAIGN_SCOPE_REQUIRED'
    WHEN a.form_id IS NULL THEN 'FORM_SCOPE_REQUIRED'
    WHEN NOT a.initial_lead_approved THEN 'INITIAL_LEAD_NOT_APPROVED'
    WHEN lower(p_qualified)='lead' OR lower(p_contract)='lead' OR lower(p_qualified)=lower(p_contract) THEN 'EVENT_MAPPING_MISMATCH'
    WHEN a.qualified_event IS DISTINCT FROM p_qualified OR a.contract_event IS DISTINCT FROM p_contract THEN 'EVENT_MAPPING_MISMATCH'
    END
  FROM (SELECT p_reference AS reference) request
  LEFT JOIN public.meta_capi_authorizations a USING(reference)
  LEFT JOIN public.integration_settings s ON s.slug='facebook_ads_manager';
$$;

CREATE OR REPLACE FUNCTION public.meta_capi_claim(p_reference text,p_dataset text,p_qualified text,p_contract text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_event public.meta_conversion_events;
  v_authorization public.meta_capi_authorizations;
BEGIN
  IF public.meta_capi_gate(p_reference,p_dataset,p_qualified,p_contract) IS NOT NULL THEN RETURN NULL; END IF;
  SELECT * INTO STRICT v_authorization FROM public.meta_capi_authorizations WHERE reference=p_reference;
  WITH released AS (
    SELECT e.event_id FROM public.meta_conversion_events e LEFT JOIN public.meta_commercial_reviews r ON r.id=e.review_id
    JOIN public.meta_lead_attributions a ON a.id=e.attribution_id
    WHERE e.status='held' AND (e.kind='initial_lead' OR (r.funnel_kind=e.kind AND r.corrected_at IS NULL))
      AND public.meta_capi_event_in_scope(e,a,v_authorization)
      AND (e.dataset_id IS NULL OR (e.dataset_id=p_dataset AND e.approval_reference=p_reference
        AND e.event_name=CASE e.kind WHEN 'initial_lead' THEN 'Lead' WHEN 'qualified_lead' THEN p_qualified ELSE p_contract END))
    ORDER BY e.occurred_at,e.event_id LIMIT 100 FOR UPDATE OF e SKIP LOCKED
  )
  UPDATE public.meta_conversion_events e SET status='pending',dataset_id=p_dataset,approval_reference=p_reference,
    event_name=CASE e.kind WHEN 'initial_lead' THEN 'Lead' WHEN 'qualified_lead' THEN p_qualified ELSE p_contract END,next_attempt_at=now(),last_error_code=NULL
  FROM released r WHERE e.event_id=r.event_id;

  SELECT e.* INTO v_event FROM public.meta_conversion_events e LEFT JOIN public.meta_commercial_reviews r ON r.id=e.review_id
  JOIN public.meta_lead_attributions a ON a.id=e.attribution_id
  WHERE e.dataset_id=p_dataset AND e.approval_reference=p_reference AND (e.kind='initial_lead' OR (r.funnel_kind=e.kind AND r.corrected_at IS NULL))
    AND e.event_name=CASE e.kind WHEN 'initial_lead' THEN 'Lead' WHEN 'qualified_lead' THEN p_qualified ELSE p_contract END
    AND public.meta_capi_event_in_scope(e,a,v_authorization)
    AND ((e.status='pending' AND e.next_attempt_at<=now()) OR (e.status='processing' AND e.locked_until<now()))
  ORDER BY e.next_attempt_at,e.occurred_at,e.event_id LIMIT 1 FOR UPDATE OF e SKIP LOCKED;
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

CREATE OR REPLACE FUNCTION public.meta_capi_validate(p_id uuid,p_lock uuid,p_reference text,p_dataset text,p_qualified text,p_contract text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT coalesce(public.meta_capi_gate(p_reference,p_dataset,p_qualified,p_contract),
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM public.meta_conversion_events e
      LEFT JOIN public.meta_commercial_reviews r ON r.id=e.review_id
      JOIN public.meta_lead_attributions a ON a.id=e.attribution_id
      JOIN public.meta_capi_authorizations approved_scope ON approved_scope.reference=p_reference
      WHERE e.event_id=p_id AND e.lock_token=p_lock AND e.status='processing' AND e.locked_until>now()
        AND e.approval_reference=p_reference AND e.dataset_id=p_dataset
        AND public.meta_capi_event_in_scope(e,a,approved_scope)
        AND e.event_name=CASE e.kind WHEN 'initial_lead' THEN 'Lead' WHEN 'qualified_lead' THEN p_qualified ELSE p_contract END
        AND (
          (e.kind='initial_lead' AND e.occurred_at=public.meta_capi_initial_time(a))
          OR (e.kind<>'initial_lead' AND r.funnel_kind=e.kind AND r.corrected_at IS NULL
            AND public.meta_funnel_attribution_issue(a) IS NULL
            AND (e.kind='qualified_lead' OR (r.contract_completed AND r.contract_id::text=e.subject_key
              AND public.meta_ads_contract_is_related(a.lead_id,greatest(a.meta_created_at,a.imported_at),r.contract_id,r.opportunity_id))))
        )
    ) THEN 'COMMERCIAL_SIGNAL_REVOKED' END);
$$;

COMMIT;
