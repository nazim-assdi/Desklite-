export const DEFAULT_GEMINI_MODEL = 'gemini-helium';

export const GEMINI_FALLBACK_MODELS = Object.freeze([
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
]);

export function getGeminiModelFallbackChain(primaryModel = DEFAULT_GEMINI_MODEL) {
  const primary = typeof primaryModel === 'string' && primaryModel.trim()
    ? primaryModel.trim()
    : DEFAULT_GEMINI_MODEL;
  return [...new Set([primary, DEFAULT_GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS])];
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
  const match = text.match(/\b(?:http\s*)?(401|403|404|408|429|500|502|503|504|529)\b/i);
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
  if ([408, 500, 502, 503, 504, 529].includes(status) ||
      /high demand|overloaded|temporarily unavailable|service unavailable|deadline exceeded|timed out/.test(text)) {
    return 'temporary service issue';
  }
  return null;
}
