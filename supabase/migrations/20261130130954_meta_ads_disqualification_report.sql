BEGIN;

-- Reactivation and loss share the current disqualified outcome. Earlier
-- qualification remains a historical milestone with its original timestamp.
INSERT INTO public.meta_funnel_stages(stage_id,milestone)
VALUES ('c6131bfc-9d6a-430e-af7c-44f5d6731186','lost');

CREATE OR REPLACE FUNCTION public.meta_funnel_report(p_actor uuid,p_from date,p_to date,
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
        CASE WHEN a.current_stage='lost' AND a.attribution_issue IS NULL THEN 'disqualified'
          WHEN q.corrected_at IS NOT NULL THEN 'corrected'
          WHEN q.id IS NOT NULL THEN 'qualified'
          WHEN a.attribution_issue IS NOT NULL THEN 'unattributed'
          WHEN a.current_stage IN ('qualified','converted') THEN 'qualified_without_date'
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
      'qualified',(SELECT count(*) FROM results WHERE qualification_corrected_at IS NULL
        AND (qualified_at IS NOT NULL OR commercial_status='qualified_without_date')),
      'qualifiedWithDate',(SELECT count(*) FROM results WHERE qualified_at IS NOT NULL AND qualification_corrected_at IS NULL),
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

COMMIT;
