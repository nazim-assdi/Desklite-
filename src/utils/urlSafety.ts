/**
 * Validates an external web URL for browsing/bookmarks.
 * Allows only http/https schemes and blocks loopback, private, and link-local hosts.
 */
export function validateSafeWebUrl(rawUrl: string): { valid: true; url: string } | { valid: false; error: string } {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) {
    return { valid: false, error: 'Please enter a valid web address.' };
  }

  // Reject explicit URI schemes other than http:/https: (including javascript:, data:, file:)
  // while still allowing bare domains like example.com or example.com:8080.
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  const looksLikeHostPort = /^[^/\s:]+\.[a-zA-Z]{2,}:\d+/.test(trimmed) || /^(localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3}):\d+/i.test(trimmed);

  let withScheme = trimmed;
  if (schemeMatch && !looksLikeHostPort) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      return { valid: false, error: 'Only http:// and https:// addresses are allowed.' };
    }
  } else if (!/^https?:\/\//i.test(trimmed)) {
    withScheme = `https://${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { valid: false, error: 'That does not look like a valid URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: 'Only http:// and https:// addresses are allowed.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return { valid: false, error: 'Local and private network addresses cannot be browsed.' };
  }

  return { valid: true, url: parsed.toString() };
}

/**
 * Safe link guard for rendering external URLs in href attributes.
 */
export function isSafeHref(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
