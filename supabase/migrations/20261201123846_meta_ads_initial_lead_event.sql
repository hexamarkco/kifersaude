BEGIN;

ALTER TABLE public.meta_conversion_events
  ALTER COLUMN review_id DROP NOT NULL,
  DROP CONSTRAINT meta_conversion_events_kind_check,
  ADD CONSTRAINT meta_conversion_events_kind_review_check CHECK (
    (kind='initial_lead' AND review_id IS NULL AND subject_key='crm_import')
    OR (kind IN ('qualified_lead','contract_completed') AND review_id IS NOT NULL)
  );

ALTER TABLE public.meta_capi_authorizations
  ADD COLUMN initial_lead_approved boolean NOT NULL DEFAULT false,
  ADD COLUMN campaign_id text CHECK (campaign_id ~ '^[0-9]+$');

-- A new form receipt can be acknowledged independently of any earlier negotiation.
CREATE FUNCTION public.meta_capi_initial_time(a public.meta_lead_attributions)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT r.imported_at FROM public.meta_lead_receipts r
  WHERE r.leadgen_id=a.leadgen_id AND r.lead_id=a.lead_id AND r.page_id=a.page_id AND r.form_id=a.form_id
    AND r.status='imported' AND a.traffic_type='paid'
    AND a.leadgen_id ~ '^[0-9]{15,17}$' AND a.ad_id ~ '^[0-9]+$'
    AND a.adset_id ~ '^[0-9]+$' AND a.campaign_id ~ '^[0-9]+$'
    AND date_trunc('second',r.imported_at)>date_trunc('second',a.meta_created_at)
    AND r.imported_at<=now();
$$;

CREATE FUNCTION public.meta_capi_queue_initial_leads()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_inserted integer;
BEGIN
  INSERT INTO public.meta_conversion_events(attribution_id,kind,subject_key,occurred_at)
  SELECT a.id,'initial_lead','crm_import',p.event_time
  FROM public.meta_lead_attributions a
  CROSS JOIN LATERAL (SELECT public.meta_capi_initial_time(a) AS event_time) p
  WHERE a.imported_at>now()-interval '7 days' AND p.event_time>now()-interval '7 days'
    AND NOT EXISTS (SELECT 1 FROM public.meta_conversion_events e
      WHERE e.attribution_id=a.id AND e.kind='initial_lead' AND e.subject_key='crm_import')
  ORDER BY p.event_time,a.id LIMIT 500 ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.meta_capi_initial_time(public.meta_lead_attributions),
  public.meta_capi_queue_initial_leads() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.meta_capi_queue_initial_leads() TO service_role;


CREATE OR REPLACE FUNCTION public.meta_capi_gate(p_reference text,p_dataset text,p_qualified text,p_contract text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN a.reference IS NULL THEN 'AUTHORIZATION_MISSING'
    WHEN a.revoked_at IS NOT NULL OR a.expires_at<=now() OR a.approved_at>now() THEN 'AUTHORIZATION_INACTIVE'
    WHEN a.paused_at IS NOT NULL THEN 'GLOBALLY_PAUSED'
    WHEN a.dataset_id IS DISTINCT FROM p_dataset OR a.ad_account_id IS DISTINCT FROM s.settings->>'adAccountId' THEN 'DATASET_MISMATCH'
    WHEN a.campaign_id IS NULL THEN 'CAMPAIGN_SCOPE_REQUIRED'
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
DECLARE v_event public.meta_conversion_events; v_earliest timestamptz; v_campaign text;
BEGIN
  IF public.meta_capi_gate(p_reference,p_dataset,p_qualified,p_contract) IS NOT NULL THEN RETURN NULL; END IF;
  SELECT earliest_event_at,campaign_id INTO STRICT v_earliest,v_campaign FROM public.meta_capi_authorizations WHERE reference=p_reference;
  WITH released AS (
    SELECT e.event_id FROM public.meta_conversion_events e LEFT JOIN public.meta_commercial_reviews r ON r.id=e.review_id
    JOIN public.meta_lead_attributions a ON a.id=e.attribution_id AND a.campaign_id=v_campaign
    WHERE e.status='held' AND (e.kind='initial_lead' OR (r.funnel_kind=e.kind AND r.corrected_at IS NULL))
      AND e.occurred_at>=v_earliest AND e.occurred_at>now()-interval '7 days' AND e.occurred_at<=now()
      AND (e.dataset_id IS NULL OR (e.dataset_id=p_dataset AND e.approval_reference=p_reference
        AND e.event_name=CASE e.kind WHEN 'initial_lead' THEN 'Lead' WHEN 'qualified_lead' THEN p_qualified ELSE p_contract END))
    ORDER BY e.occurred_at,e.event_id LIMIT 100 FOR UPDATE OF e SKIP LOCKED
  )
  UPDATE public.meta_conversion_events e SET status='pending',dataset_id=p_dataset,approval_reference=p_reference,
    event_name=CASE e.kind WHEN 'initial_lead' THEN 'Lead' WHEN 'qualified_lead' THEN p_qualified ELSE p_contract END,next_attempt_at=now(),last_error_code=NULL
  FROM released r WHERE e.event_id=r.event_id;

  SELECT e.* INTO v_event FROM public.meta_conversion_events e LEFT JOIN public.meta_commercial_reviews r ON r.id=e.review_id
  JOIN public.meta_lead_attributions a ON a.id=e.attribution_id AND a.campaign_id=v_campaign
  WHERE e.dataset_id=p_dataset AND e.approval_reference=p_reference AND (e.kind='initial_lead' OR (r.funnel_kind=e.kind AND r.corrected_at IS NULL))
    AND e.event_name=CASE e.kind WHEN 'initial_lead' THEN 'Lead' WHEN 'qualified_lead' THEN p_qualified ELSE p_contract END
    AND e.occurred_at>=v_earliest AND e.occurred_at>now()-interval '7 days' AND e.occurred_at<=now()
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
      WHERE e.event_id=p_id AND e.lock_token=p_lock AND e.status='processing' AND e.locked_until>now()
        AND e.approval_reference=p_reference AND e.dataset_id=p_dataset
        AND a.campaign_id=(SELECT campaign_id FROM public.meta_capi_authorizations WHERE reference=p_reference)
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
