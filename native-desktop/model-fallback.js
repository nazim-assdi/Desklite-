export const DEFAULT_GEMINI_MODEL = 'gemini-helium';

// Known text/agent models are used as a safe fallback if model discovery is
// temporarily unavailable. The live API list is merged with this list below.
export const GEMINI_FALLBACK_MODELS = Object.freeze([
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-3.1-pro-preview',
  'gemini-3-flash-preview',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
]);

const MODEL_PRIORITY = new Map(
  GEMINI_FALLBACK_MODELS.map((model, index) => [model, index]),
);

function normalizeGeminiModelId(model) {
  const raw = typeof model === 'string'
    ? model
    : model?.baseModelId || model?.name || '';
  return String(raw).replace(/^models\//, '').trim();
}

function isChatCapableGeminiModel(model) {
  const id = normalizeGeminiModelId(model);
  if (!/^gemini-[a-z0-9.-]+$/i.test(id)) return false;

  // These are specialist endpoints, not general chat/agent models.
  if (/(?:^|[-.])(?:image|nano-banana|tts|live|transcribe|translate|embedding|embed|video|audio|omni)(?:[-.]|$)/i.test(id)) {
    return false;
  }

  const actions = model && typeof model === 'object'
    ? model.supportedGenerationMethods || model.supportedActions
    : undefined;
  if (Array.isArray(actions) && actions.length > 0) {
    const normalized = actions.map((action) => String(action).toLowerCase().replace(/[^a-z]/g, ''));
    if (!normalized.some((action) => action === 'generatecontent' || action.includes('interactions'))) {
      return false;
    }
  }
  return true;
}

function compareModelPriority(a, b) {
  const aPriority = MODEL_PRIORITY.has(a) ? MODEL_PRIORITY.get(a) : Number.MAX_SAFE_INTEGER;
  const bPriority = MODEL_PRIORITY.has(b) ? MODEL_PRIORITY.get(b) : Number.MAX_SAFE_INTEGER;
  if (aPriority !== bPriority) return aPriority - bPriority;

  const version = (id) => {
    const match = id.match(/^gemini-(\d+)(?:\.(\d+))?/i);
    return match ? Number(match[1]) * 100 + Number(match[2] || 0) : 0;
  };
  const byVersion = version(b) - version(a);
  return byVersion || a.localeCompare(b);
}

export function getGeminiModelFallbackChain(primaryModel = DEFAULT_GEMINI_MODEL, discoveredModels = []) {
  const primary = typeof primaryModel === 'string' && primaryModel.trim()
    ? primaryModel.trim()
    : DEFAULT_GEMINI_MODEL;
  const discovered = Array.isArray(discoveredModels)
    ? discoveredModels.map(normalizeGeminiModelId).filter((id) => id && isChatCapableGeminiModel(id))
    : [];

  // When live discovery succeeds, use only models exposed by this API key.
  // The curated list is a fallback for cases where models.list itself fails.
  const availablePool = discovered.length > 0 ? discovered : GEMINI_FALLBACK_MODELS;
  const remaining = [...new Set(availablePool)]
    .filter((id) => id !== primary)
    .sort(compareModelPriority);
  return [primary, ...remaining];
}

/**
 * Discover every Gemini model exposed by this API key that is suitable for
 * general text generation. Specialized image/audio/live/TTS/transcription
 * endpoints are excluded because they cannot run DeskLite's chat/tool loop.
 *
 * Google only lists models visible to this API key. Each candidate is then
 * validated by the actual Interactions request before it becomes active.
 */
export async function discoverGeminiModelFallbackChain(ai, primaryModel = DEFAULT_GEMINI_MODEL) {
  const discovered = [];
  try {
    const pager = await ai.models.list({ config: { pageSize: 100 } });
    for await (const model of pager) {
      if (isChatCapableGeminiModel(model)) {
        discovered.push(normalizeGeminiModelId(model));
      }
    }
  } catch {
    // Use the curated list if model discovery is unavailable or rate-limited.
  }
  return getGeminiModelFallbackChain(primaryModel, discovered);
}

function collectErrorText(error) {
  return [
    error?.message,
    error?.statusText,
    error?.error?.message,
    error?.error?.error?.message,
    error?.response?.data?.error?.message,
    error?.cause?.message,
  ].filter((value) => typeof value === 'string').join(' ').toLowerCase();
}

function collectErrorStatus(error, text) {
  const values = [
    error?.status,
    error?.statusCode,
    error?.response?.status,
    error?.error?.code,
    error?.error?.status,
    error?.code,
  ];
  for (const value of values) {
    const status = Number(value);
    if (Number.isInteger(status) && status > 0) return status;
  }
  const match = text.match(/\b(?:http\s*)?(400|401|403|404|408|429|500|502|503|504|529)\b/i);
  return match ? Number(match[1]) : 0;
}

export function getGeminiFallbackReason(error) {
  const text = collectErrorText(error);
  const status = collectErrorStatus(error, text);

  if (/api_key_invalid|invalid api key|api key not valid|api_key_service_blocked|unauthenticated/.test(text) || status === 401) {
    return null;
  }
  if (status === 429 || /resource_exhausted|quota|rate.?limit|too_many_requests|429/.test(text)) {
    return 'quota or rate limit';
  }
  if (status === 404 || /not_found|model.{0,40}(not found|unavailable|unknown)|unknown model|404/.test(text)) {
    return 'model unavailable';
  }
  if (status === 403 || /permission_denied|not authorized|model access denied|403/.test(text)) {
    return 'model access denied';
  }
  if (
    status === 400 &&
    /(?:does not support|not supported|unsupported|cannot use).{0,100}(?:function|tool|interaction|google.?search|url.?context)|(?:function|tool|interaction).{0,100}(?:not supported|unsupported)/.test(text)
  ) {
    return 'agent tools are unsupported by this model';
  }
  if ([408, 500, 502, 503, 504, 529].includes(status) ||
      /high demand|overloaded|temporarily unavailable|service unavailable|deadline exceeded|timed out/.test(text)) {
    return 'temporary service issue';
  }
  return null;
}
