import { supabase } from "../../../infrastructure/supabase";
import type {
  AiFeatureWithConfig,
  AiFeatureConfigRow,
  AiGlobalConfigRow,
  AiProviderSlug,
  AiReasoningEffort,
  AiModelCatalogCapability,
  AiModelCatalogWithPricing,
} from "./aiConfigTypes";
import { TASK_TYPE_REQUIRED_CAPABILITIES } from "./aiConfigTypes";
import {
  mergeAiModelCatalogWithPricing,
  type AiModelCatalogDbRow,
  type AiModelPricingDbRow,
} from "./aiModelCatalog";

type ServiceResult<T> = { data: T | null; error: string | null };

const TABLE_FEATURES = "ai_features";
const TABLE_CONFIGS = "ai_feature_configs";
const TABLE_GLOBAL = "ai_global_configs";
// `sandbox.chat` was superseded by `autonomous.reply`: the interactive
// sandbox intentionally executes the same attendant configuration as live
// autonomous attendance. Keep this guard while clients transition to the
// migration that removes the obsolete database record.
const RETIRED_FEATURE_KEYS = ["sandbox.chat"] as const;

const fetchModelsWithPricing = async (
  includeInactive: boolean,
): Promise<ServiceResult<AiModelCatalogWithPricing[]>> => {
  let modelQuery = supabase
    .from("ai_models")
    .select("id, provider, model, display_name, capabilities, active, deprecated_at, created_at, updated_at");

  if (!includeInactive) modelQuery = modelQuery.eq("active", true);

  const [{ data: modelRows, error: modelError }, { data: pricingRows, error: pricingError }] = await Promise.all([
    modelQuery.order("provider").order("display_name"),
    supabase
      .from("ai_model_pricing")
      .select("provider, model, input_per_million, output_per_million, active, effective_from, effective_to")
      .eq("active", true)
      .order("effective_from", { ascending: false }),
  ]);

  if (modelError) return { data: null, error: modelError.message };
  if (pricingError) return { data: null, error: pricingError.message };

  return {
    data: mergeAiModelCatalogWithPricing(
      (modelRows ?? []) as AiModelCatalogDbRow[],
      (pricingRows ?? []) as AiModelPricingDbRow[],
    ),
    error: null,
  };
};

export const aiConfigService = {
  async fetchRecentRuns(signal: AbortSignal) {
    return supabase
      .from("ai_call_logs")
      .select("id, feature_key, final_model, success, created_at")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(30)
      .abortSignal(signal);
  },

  async fetchFeaturesWithConfigs(): Promise<ServiceResult<AiFeatureWithConfig[]>> {
    const { data: features, error: featErr } = await supabase
      .from(TABLE_FEATURES)
      .select("*")
      .not("key", "in", `(${RETIRED_FEATURE_KEYS.join(",")})`)
      .order("category")
      .order("name");

    if (featErr) return { data: null, error: featErr.message };

    const { data: configs, error: cfgErr } = await supabase
      .from(TABLE_CONFIGS)
      .select("*")
      .order("version", { ascending: false });

    if (cfgErr) return { data: null, error: cfgErr.message };

    const activeByFeature = new Map<string, AiFeatureConfigRow>();
    const latestByFeature = new Map<string, AiFeatureConfigRow>();
    const countByFeature = new Map<string, number>();

    for (const cfg of configs ?? []) {
      if (!latestByFeature.has(cfg.feature_id)) {
        latestByFeature.set(cfg.feature_id, cfg);
      }
      if (cfg.is_active && !activeByFeature.has(cfg.feature_id)) {
        activeByFeature.set(cfg.feature_id, cfg);
      }
      const prev = countByFeature.get(cfg.feature_id) ?? 0;
      countByFeature.set(cfg.feature_id, prev + 1);
    }

    const result: AiFeatureWithConfig[] = (features ?? []).map((f: Record<string, unknown>) => ({
      ...(f as AiFeatureWithConfig),
      active_config: activeByFeature.get(f.id as string) ?? null,
      latest_config: latestByFeature.get(f.id as string) ?? null,
      config_count: countByFeature.get(f.id as string) ?? 0,
    }));

    return { data: result, error: null };
  },

  async fetchConfigHistory(featureId: string): Promise<ServiceResult<AiFeatureConfigRow[]>> {
    const { data, error } = await supabase
      .from(TABLE_CONFIGS)
      .select("*")
      .eq("feature_id", featureId)
      .order("version", { ascending: false });

    return { data: data ?? [], error: error?.message ?? null };
  },

  async createConfig(
    featureId: string,
    payload: {
      feature_prompt: string;
      output_instructions: string;
      temperature: number;
      max_output_tokens: number;
      provider?: AiProviderSlug;
      model?: string;
      model_override_enabled?: boolean;
      reasoning_effort?: AiReasoningEffort | null;
    },
  ): Promise<ServiceResult<AiFeatureConfigRow>> {
    const { data: existing, error: fetchErr } = await supabase
      .from(TABLE_CONFIGS)
      .select("version")
      .eq("feature_id", featureId)
      .order("version", { ascending: false })
      .limit(1);

    if (fetchErr) return { data: null, error: fetchErr.message };

    const nextVersion = (existing?.[0]?.version ?? 0) + 1;

    // Desativar todas as versões ativas anteriores desta feature
    const { error: deactivateError } = await supabase
      .from(TABLE_CONFIGS)
      .update({ is_active: false })
      .eq("feature_id", featureId)
      .eq("is_active", true);

    if (deactivateError) {
      console.error('[AIConfig] Failed to deactivate old versions:', deactivateError.message);
    }

    const insertPayload: Record<string, unknown> = {
      feature_id: featureId,
      version: nextVersion,
      feature_prompt: payload.feature_prompt,
      output_instructions: payload.output_instructions,
      temperature: payload.temperature,
      max_output_tokens: payload.max_output_tokens,
      is_active: true,
    };

    if (payload.provider !== undefined) insertPayload.provider = payload.provider;
    if (payload.model !== undefined) insertPayload.model = payload.model;
    if (payload.model_override_enabled !== undefined) {
      insertPayload.model_override_enabled = payload.model_override_enabled;
    }
    if (payload.reasoning_effort !== undefined) {
      insertPayload.reasoning_effort = payload.reasoning_effort;
    }

    const { data, error } = await supabase
      .from(TABLE_CONFIGS)
      .insert(insertPayload)
      .select()
      .single();

    return { data: data ?? null, error: error?.message ?? null };
  },

  async deactivateConfig(configId: string): Promise<ServiceResult<boolean>> {
    const { error } = await supabase
      .from(TABLE_CONFIGS)
      .update({ is_active: false })
      .eq("id", configId);

    return { data: error ? null : true, error: error?.message ?? null };
  },

  async activateConfig(configId: string): Promise<ServiceResult<boolean>> {
    const { error } = await supabase
      .from(TABLE_CONFIGS)
      .update({
        is_active: true,
      })
      .eq("id", configId);

    return { data: error ? null : true, error: error?.message ?? null };
  },

  async fetchGlobalConfigs(): Promise<ServiceResult<AiGlobalConfigRow[]>> {
    const { data, error } = await supabase
      .from(TABLE_GLOBAL)
      .select("*")
      .order("key");

    return { data: data ?? [], error: error?.message ?? null };
  },

  async updateGlobalConfig(
    key: string,
    value: string,
  ): Promise<ServiceResult<AiGlobalConfigRow>> {
    const { data, error } = await supabase
      .from(TABLE_GLOBAL)
      .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" })
      .select()
      .single();

    return { data: data ?? null, error: error?.message ?? null };
  },

  async deleteConfig(configId: string): Promise<ServiceResult<boolean>> {
    const { error } = await supabase
      .from(TABLE_CONFIGS)
      .delete()
      .eq("id", configId);

    return { data: error ? null : true, error: error?.message ?? null };
  },

  async fetchAvailableModels(): Promise<ServiceResult<AiModelCatalogWithPricing[]>> {
    return fetchModelsWithPricing(false);
  },

  async fetchModelCatalog(): Promise<ServiceResult<AiModelCatalogWithPricing[]>> {
    return fetchModelsWithPricing(true);
  },

  async fetchRoutingSettings(): Promise<ServiceResult<Record<string, unknown>>> {
    const { data, error } = await supabase
      .from("integration_settings")
      .select("settings")
      .eq("slug", "ai_routing")
      .maybeSingle();

    if (error) return { data: null, error: error.message };
    const settings = data?.settings;
    return {
      data: typeof settings === "object" && settings !== null && !Array.isArray(settings)
        ? settings as Record<string, unknown>
        : {},
      error: null,
    };
  },

  async validateModelOverride(
    provider: AiProviderSlug,
    model: string,
    taskType: string,
  ): Promise<{ valid: boolean; error?: string }> {
    const requiredCaps = TASK_TYPE_REQUIRED_CAPABILITIES[taskType];
    if (!requiredCaps) return { valid: true };

    const { data, error } = await supabase
      .from("ai_models")
      .select("capabilities, active, deprecated_at")
      .eq("provider", provider)
      .eq("model", model)
      .single();

    if (error || !data) {
      return { valid: false, error: `Modelo "${model}" não encontrado no catálogo.` };
    }

    if (!data.active) {
      return { valid: false, error: `Modelo "${model}" está desativado.` };
    }

    if (data.deprecated_at) {
      return { valid: false, error: `Modelo "${model}" foi descontinuado pelo provider.` };
    }

    const caps = (data.capabilities ?? []) as AiModelCatalogCapability[];
    const missing = requiredCaps.filter((c) => !caps.includes(c));
    if (missing.length > 0) {
      return {
        valid: false,
        error: `Modelo "${model}" não suporta: ${missing.join(", ")}. Capacidades necessárias para esta feature: ${requiredCaps.join(", ")}.`,
      };
    }

    return { valid: true };
  },

  async fetchEffectiveModel(
    featureKey: string,
    aiTask: string,
  ): Promise<ServiceResult<{ provider: string; model: string; source: string; sourceLabel: string }>> {
    const { data, error } = await supabase.functions.invoke("resolve-ai-model", {
      body: { featureKey, aiTask },
    });

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  },

  async fetchProviderModels(provider: AiProviderSlug): Promise<ServiceResult<Array<{
    value: string;
    label: string;
    reasoningEfforts: AiReasoningEffort[];
  }>>> {
    const { data, error } = await supabase.functions.invoke("list-ai-models", {
      body: { provider },
    });

    if (error) return { data: null, error: error.message };
    return { data: data?.models ?? [], error: null };
  },
};
