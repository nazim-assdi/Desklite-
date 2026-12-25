export function formatJsonSafe(raw: string, indent = 2): { ok: true; output: string } | { ok: false; error: string } {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Paste JSON text to format.' };
  }
  try {
    const parsed = JSON.parse(trimmed);
    return { ok: true, output: JSON.stringify(parsed, null, indent) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON.' };
  }
}

export function minifyJsonSafe(raw: string): { ok: true; output: string } | { ok: false; error: string } {
  return formatJsonSafe(raw, 0);
}

export function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text ?? '');
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function decodeBase64(b64: string): { ok: true; output: string } | { ok: false; error: string } {
  const cleaned = (b64 ?? '').trim();
  if (!cleaned) {
    return { ok: true, output: '' };
  }
  try {
    const binary = atob(cleaned);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return { ok: true, output: new TextDecoder().decode(bytes) };
  } catch {
    return { ok: false, error: 'Invalid Base64 string.' };
  }
}

export interface TextMetrics {
  characters: number;
  charactersNoSpaces: number;
  words: number;
  lines: number;
  readingMinutes: number;
}

export function analyzeText(text: string): TextMetrics {
  const content = text ?? '';
  const characters = content.length;
  const charactersNoSpaces = content.replace(/\s+/g, '').length;
  const words = content.trim() ? content.trim().split(/\s+/).length : 0;
  const lines = content === '' ? 0 : content.split(/\r\n|\r|\n/).length;
  const readingMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / 200));
  return { characters, charactersNoSpaces, words, lines, readingMinutes };
}

export type UnitCategory = 'data' | 'length' | 'weight' | 'temperature';

export interface UnitOption {
  id: string;
  label: string;
  toBase: (v: number) => number;
  fromBase: (v: number) => number;
}

export const UNIT_GROUPS: Record<UnitCategory, UnitOption[]> = {
  data: [
    { id: 'B', label: 'Bytes (B)', toBase: (v) => v, fromBase: (v) => v },
    { id: 'KB', label: 'Kilobytes (KB)', toBase: (v) => v * 1024, fromBase: (v) => v / 1024 },
    { id: 'MB', label: 'Megabytes (MB)', toBase: (v) => v * 1024 ** 2, fromBase: (v) => v / 1024 ** 2 },
    { id: 'GB', label: 'Gigabytes (GB)', toBase: (v) => v * 1024 ** 3, fromBase: (v) => v / 1024 ** 3 },
    { id: 'TB', label: 'Terabytes (TB)', toBase: (v) => v * 1024 ** 4, fromBase: (v) => v / 1024 ** 4 },
  ],
  length: [
    { id: 'cm', label: 'Centimeters (cm)', toBase: (v) => v / 100, fromBase: (v) => v * 100 },
    { id: 'm', label: 'Meters (m)', toBase: (v) => v, fromBase: (v) => v },
    { id: 'km', label: 'Kilometers (km)', toBase: (v) => v * 1000, fromBase: (v) => v / 1000 },
    { id: 'in', label: 'Inches (in)', toBase: (v) => v * 0.0254, fromBase: (v) => v / 0.0254 },
    { id: 'ft', label: 'Feet (ft)', toBase: (v) => v * 0.3048, fromBase: (v) => v / 0.3048 },
    { id: 'mi', label: 'Miles (mi)', toBase: (v) => v * 1609.344, fromBase: (v) => v / 1609.344 },
  ],
  weight: [
    { id: 'g', label: 'Grams (g)', toBase: (v) => v / 1000, fromBase: (v) => v * 1000 },
    { id: 'kg', label: 'Kilograms (kg)', toBase: (v) => v, fromBase: (v) => v },
    { id: 'lb', label: 'Pounds (lb)', toBase: (v) => v * 0.45359237, fromBase: (v) => v / 0.45359237 },
    { id: 'oz', label: 'Ounces (oz)', toBase: (v) => v * 0.028349523125, fromBase: (v) => v / 0.028349523125 },
  ],
  temperature: [
    { id: 'C', label: 'Celsius (°C)', toBase: (v) => v, fromBase: (v) => v },
    { id: 'F', label: 'Fahrenheit (°F)', toBase: (v) => (v - 32) * (5 / 9), fromBase: (v) => v * (9 / 5) + 32 },
    { id: 'K', label: 'Kelvin (K)', toBase: (v) => v - 273.15, fromBase: (v) => v + 273.15 },
  ],
};

export function convertUnit(category: UnitCategory, fromId: string, toId: string, value: number): number {
  const options = UNIT_GROUPS[category];
  const from = options.find((u) => u.id === fromId);
  const to = options.find((u) => u.id === toId);
  if (!from || !to || !Number.isFinite(value)) {
    throw new Error('Invalid conversion parameters.');
  }
  const base = from.toBase(value);
  const out = to.fromBase(base);
  return Math.round(out * 1e6) / 1e6;
}

export function generateStrongPassword(length = 16, includeSymbols = true): string {
  const safeLength = Math.max(8, Math.min(64, Math.floor(length)));
  const lowers = 'abcdefghijkmnopqrstuvwxyz';
  const uppers = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const symbols = '!@#$%&*?-_+=';
  const alphabet = lowers + uppers + digits + (includeSymbols ? symbols : '');

  const required = [lowers, uppers, digits];
  if (includeSymbols) required.push(symbols);

  const randomValues = new Uint32Array(safeLength);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(randomValues);
  } else {
    throw new Error('Secure random generator is unavailable.');
  }

  const chars: string[] = [];
  for (let i = 0; i < required.length && i < safeLength; i++) {
    const pool = required[i];
    chars.push(pool[randomValues[i] % pool.length]);
  }
  for (let i = chars.length; i < safeLength; i++) {
    chars.push(alphabet[randomValues[i] % alphabet.length]);
  }
  // Fisher-Yates shuffle
  const shuffleValues = new Uint32Array(chars.length);
  globalThis.crypto.getRandomValues(shuffleValues);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = shuffleValues[i] % (i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 10 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

export function formatUptime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
