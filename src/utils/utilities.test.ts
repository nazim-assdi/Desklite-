import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeText,
  convertUnit,
  decodeBase64,
  encodeBase64,
  formatBytes,
  formatJsonSafe,
  generateStrongPassword,
} from './utilities';
import { isSafeHref, validateSafeWebUrl } from './urlSafety';

test('JSON formatter handles valid and invalid input', () => {
  const ok = formatJsonSafe('{"a":1}');
  assert.equal(ok.ok, true);
  if (ok.ok) assert.match(ok.output, /\n  "a": 1\n/);
  assert.equal(formatJsonSafe('{bad json').ok, false);
});

test('Base64 roundtrip preserves UTF-8 including Bangla text', () => {
  const sample = 'DeskLite বাংলা 123';
  const encoded = encodeBase64(sample);
  const decoded = decodeBase64(encoded);
  assert.equal(decoded.ok, true);
  if (decoded.ok) assert.equal(decoded.output, sample);
});

test('unit converter converts data, weight, and temperature accurately', () => {
  assert.equal(convertUnit('data', 'GB', 'MB', 2), 2048);
  assert.equal(convertUnit('temperature', 'C', 'F', 100), 212);
  assert.equal(convertUnit('length', 'km', 'm', 1.5), 1500);
});

test('text analyzer and formatBytes return expected metrics', () => {
  const stats = analyzeText('One two\nthree four');
  assert.equal(stats.words, 4);
  assert.equal(stats.lines, 2);
  assert.equal(formatBytes(1536), '1.5 KB');
});

test('generateStrongPassword respects length and character sets', () => {
  const pw = generateStrongPassword(20, true);
  assert.equal(pw.length, 20);
  assert.match(pw, /[A-Z]/);
  assert.match(pw, /[0-9]/);
});

test('validateSafeWebUrl blocks unsafe schemes and local network hosts', () => {
  assert.equal(validateSafeWebUrl('https://developer.mozilla.org').valid, true);
  assert.equal(validateSafeWebUrl('example.com').valid, true);
  const jsRes = validateSafeWebUrl('javascript:alert(1)');
  assert.equal(jsRes.valid, false);
  if (!jsRes.valid) assert.equal(jsRes.error, 'Only http:// and https:// addresses are allowed.');
  const dataRes = validateSafeWebUrl('data:text/html,hi');
  assert.equal(dataRes.valid, false);
  if (!dataRes.valid) assert.equal(dataRes.error, 'Only http:// and https:// addresses are allowed.');
  assert.equal(validateSafeWebUrl('http://localhost:3000').valid, false);
  assert.equal(validateSafeWebUrl('http://127.0.0.1').valid, false);
  assert.equal(validateSafeWebUrl('http://169.254.169.254/latest').valid, false);
  assert.equal(isSafeHref('javascript:alert(1)'), false);
  assert.equal(isSafeHref('https://example.com'), true);
});
