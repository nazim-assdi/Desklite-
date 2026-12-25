import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_GEMINI_MODEL,
  getGeminiFallbackReason,
  getGeminiModelFallbackChain,
} from './model-fallback.js';

test('default model stays first and falls back to Flash-Lite then Hydrogen', () => {
  assert.deepEqual(getGeminiModelFallbackChain(), [
    DEFAULT_GEMINI_MODEL,
    'gemini-3.5-flash-lite',
    'gemini-4-hydrogen',
  ]);
});

test('a custom primary model is retained and duplicate defaults are removed', () => {
  assert.deepEqual(getGeminiModelFallbackChain('gemini-4-neon'), [
    'gemini-4-neon',
    DEFAULT_GEMINI_MODEL,
    'gemini-3.5-flash-lite',
    'gemini-4-hydrogen',
  ]);
});

test('quota and rate-limit errors activate model fallback', () => {
  assert.equal(getGeminiFallbackReason({ status: 429, message: 'RESOURCE_EXHAUSTED' }), 'quota or rate limit');
  assert.equal(getGeminiFallbackReason(new Error('Too many requests: rate limit')), 'quota or rate limit');
});

test('model-specific missing or forbidden models activate fallback', () => {
  assert.equal(getGeminiFallbackReason({ status: 404, message: 'NOT_FOUND' }), 'model unavailable');
  assert.equal(getGeminiFallbackReason({ status: 403, message: 'PERMISSION_DENIED for this model' }), 'model access denied');
});

test('temporary upstream errors activate fallback', () => {
  assert.equal(getGeminiFallbackReason({ status: 503, message: 'UNAVAILABLE' }), 'temporary service issue');
  assert.equal(getGeminiFallbackReason({ status: 529, message: 'overloaded' }), 'temporary service issue');
});

test('invalid API keys and unrelated errors do not trigger model rotation', () => {
  assert.equal(getGeminiFallbackReason({ status: 401, message: 'API_KEY_INVALID' }), null);
  assert.equal(getGeminiFallbackReason(new Error('The prompt is too long.')), null);
});
