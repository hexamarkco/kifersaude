BEGIN;

CREATE TABLE private.meta_capi_consent_notices (
  form_id text PRIMARY KEY CHECK (form_id ~ '^[0-9]{1,32}$'),
  notice_version text NOT NULL CHECK (length(btrim(notice_version)) BETWEEN 1 AND 100),
  checkbox_key text NOT NULL CHECK (checkbox_key ~ '^[A-Za-z0-9_-]{1,100}$'),
  approved_by uuid NOT NULL,
  active_from timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE private.meta_capi_consents (
  attribution_id uuid PRIMARY KEY REFERENCES public.meta_lead_attributions(id) ON DELETE CASCADE,
  notice_version text NOT NULL,
  checkbox_key text NOT NULL,
  consented_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE private.meta_capi_consent_withdrawals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  recorded_by uuid NOT NULL,
  withdrawn_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX meta_capi_withdrawals_lead_time
  ON private.meta_capi_consent_withdrawals (lead_id, withdrawn_at DESC);

ALTER TABLE private.meta_capi_consent_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.meta_capi_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.meta_capi_consent_withdrawals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.meta_capi_consent_notices, private.meta_capi_consents,
  private.meta_capi_consent_withdrawals FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.meta_capi_consent_notice(p_id text, p_lock uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object('notice_version', n.notice_version, 'checkbox_key', n.checkbox_key)
  FROM public.meta_lead_receipts r
  JOIN private.meta_capi_consent_notices n ON n.form_id = r.form_id
  WHERE r.leadgen_id = p_id AND r.lock_token = p_lock AND r.status = 'processing'
    AND r.locked_until > now() AND r.meta_created_at >= n.active_from;
$$;

CREATE FUNCTION public.meta_ads_import_with_capi_consent(
  p_id text, p_lock uuid, p_lead jsonb, p_consent jsonb
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_notice jsonb;
  v_lead uuid;
BEGIN
  PERFORM 1 FROM public.meta_lead_receipts WHERE leadgen_id = p_id FOR UPDATE;
  v_notice := public.meta_capi_consent_notice(p_id, p_lock);
  v_lead := public.meta_ads_import(p_id, p_lock, p_lead);

  IF v_notice IS NOT NULL AND v_notice = p_consent THEN
    INSERT INTO private.meta_capi_consents (attribution_id, notice_version, checkbox_key, consented_at)
    SELECT id, v_notice->>'notice_version', v_notice->>'checkbox_key', meta_created_at
    FROM public.meta_lead_attributions WHERE leadgen_id = p_id
    ON CONFLICT (attribution_id) DO NOTHING;
  END IF;
  RETURN v_lead;
END;
$$;

CREATE FUNCTION public.meta_capi_withdraw_consent(p_actor uuid, p_attribution_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id = p_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  INSERT INTO private.meta_capi_consent_withdrawals (lead_id, recorded_by)
  SELECT lead_id, p_actor FROM public.meta_lead_attributions WHERE id = p_attribution_id;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.meta_capi_consent_notice(text, uuid),
  public.meta_ads_import_with_capi_consent(text, uuid, jsonb, jsonb),
  public.meta_capi_withdraw_consent(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.meta_capi_consent_notice(text, uuid),
  public.meta_ads_import_with_capi_consent(text, uuid, jsonb, jsonb),
  public.meta_capi_withdraw_consent(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.meta_capi_event_in_scope(
  e public.meta_conversion_events,
  a public.meta_lead_attributions,
  approval public.meta_capi_authorizations
)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT a.campaign_id = approval.campaign_id
    AND a.form_id = approval.form_id
    AND a.meta_created_at >= approval.earliest_event_at
    AND e.occurred_at >= approval.earliest_event_at
    AND e.occurred_at > now() - interval '7 days'
    AND e.occurred_at <= now()
    AND NOT EXISTS (
      SELECT 1 FROM private.meta_capi_consent_withdrawals w
      WHERE w.lead_id = a.lead_id AND w.withdrawn_at >= a.meta_created_at
    )
    AND EXISTS (
      SELECT 1 FROM private.meta_capi_consents c
      JOIN private.meta_capi_consent_notices n ON n.form_id = a.form_id
      WHERE c.attribution_id = a.id AND c.notice_version = n.notice_version
        AND c.checkbox_key = n.checkbox_key AND c.consented_at = a.meta_created_at
        AND c.consented_at >= n.active_from
    )
    AND CASE e.kind
      WHEN 'initial_lead' THEN approval.initial_lead_approved
      WHEN 'qualified_lead' THEN EXISTS (
        SELECT 1 FROM public.meta_commercial_reviews r
        WHERE r.id = e.review_id
          AND r.stage_id = '3f83fc0a-40da-482d-a362-4a9af96a570d' -- Proposta Enviada
      )
      ELSE false
    END;
$$;

CREATE OR REPLACE FUNCTION public.meta_capi_gate(p_reference text,p_dataset text,p_qualified text,p_contract text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN a.reference IS NULL THEN 'AUTHORIZATION_MISSING'
    WHEN a.revoked_at IS NOT NULL OR a.expires_at <= now() OR a.approved_at > now() THEN 'AUTHORIZATION_INACTIVE'
    WHEN a.paused_at IS NOT NULL THEN 'GLOBALLY_PAUSED'
    WHEN a.dataset_id IS DISTINCT FROM p_dataset OR a.ad_account_id IS DISTINCT FROM s.settings->>'adAccountId' THEN 'DATASET_MISMATCH'
    WHEN a.campaign_id IS NULL THEN 'CAMPAIGN_SCOPE_REQUIRED'
    WHEN a.form_id IS NULL THEN 'FORM_SCOPE_REQUIRED'
    WHEN NOT a.initial_lead_approved THEN 'INITIAL_LEAD_NOT_APPROVED'
    WHEN NOT EXISTS (SELECT 1 FROM private.meta_capi_consent_notices n WHERE n.form_id = a.form_id)
      THEN 'CONSENT_NOTICE_REQUIRED'
    WHEN lower(p_qualified) = 'lead' OR lower(p_contract) = 'lead' OR lower(p_qualified) = lower(p_contract)
      THEN 'EVENT_MAPPING_MISMATCH'
    WHEN a.qualified_event IS DISTINCT FROM p_qualified OR a.contract_event IS DISTINCT FROM p_contract
      THEN 'EVENT_MAPPING_MISMATCH'
    END
  FROM (SELECT p_reference AS reference) request
  LEFT JOIN public.meta_capi_authorizations a USING(reference)
  LEFT JOIN public.integration_settings s ON s.slug = 'facebook_ads_manager';
$$;

COMMIT;
