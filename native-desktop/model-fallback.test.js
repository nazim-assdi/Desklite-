import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_GEMINI_MODEL,
  GEMINI_FALLBACK_MODELS,
  discoverGeminiModelFallbackChain,
  getGeminiFallbackReason,
  getGeminiModelFallbackChain,
} from './model-fallback.js';

test('default model stays first and uses all known general text-model fallbacks', () => {
  const chain = getGeminiModelFallbackChain();
  assert.equal(chain[0], DEFAULT_GEMINI_MODEL);
  for (const model of GEMINI_FALLBACK_MODELS) assert.ok(chain.includes(model));
  assert.equal(chain.length, GEMINI_FALLBACK_MODELS.length + 1);
});

test('a custom primary model is retained and duplicates are removed', () => {
  const chain = getGeminiModelFallbackChain('gemini-4-neon', ['models/gemini-4-neon', 'gemini-3.5-flash-lite']);
  assert.equal(chain[0], 'gemini-4-neon');
  assert.equal(chain.filter((model) => model === 'gemini-4-neon').length, 1);
  assert.equal(chain.filter((model) => model === 'gemini-3.5-flash-lite').length, 1);
});

test('live discovery adds all listed chat-capable Gemini models and excludes specialist models', async () => {
  const modelEntries = [
    { name: 'models/gemini-4-carbon', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-4-neon', supportedActions: ['generateContent'] },
    { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-nano-banana-3', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-live-1', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.8-flash-tts', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-4-experimental', supportedGenerationMethods: ['generateContent'] },
  ];
  const ai = {
    models: {
      list: async () => ({
        async *[Symbol.asyncIterator]() {
          for (const model of modelEntries) yield model;
        },
      }),
    },
  };

  const chain = await discoverGeminiModelFallbackChain(ai);
  assert.equal(chain[0], DEFAULT_GEMINI_MODEL);
  assert.ok(chain.includes('gemini-4-carbon'));
  assert.ok(chain.includes('gemini-4-neon'));
  assert.ok(chain.includes('gemini-4-experimental'));
  assert.ok(!chain.includes('gemini-3.5-flash-lite'));
  assert.ok(!chain.includes('gemini-nano-banana-3'));
  assert.ok(!chain.includes('gemini-live-1'));
  assert.ok(!chain.includes('gemini-3.8-flash-tts'));
  assert.ok(!chain.includes('text-embedding-004'));
});

test('model discovery failure falls back to the full curated list', async () => {
  const ai = { models: { list: async () => { throw new Error('temporarily unavailable'); } } };
  const chain = await discoverGeminiModelFallbackChain(ai);
  assert.ok(chain.includes('gemini-4-hydrogen'));
  assert.ok(chain.includes('gemini-3.1-pro-preview'));
});

test('quota and rate-limit errors activate model fallback', () => {
  assert.equal(getGeminiFallbackReason({ status: 429, message: 'RESOURCE_EXHAUSTED' }), 'quota or rate limit');
  assert.equal(getGeminiFallbackReason(new Error('Too many requests: rate limit')), 'quota or rate limit');
});

test('model-specific missing, forbidden, and unsupported-tool errors activate fallback', () => {
  assert.equal(getGeminiFallbackReason({ status: 404, message: 'NOT_FOUND' }), 'model unavailable');
  assert.equal(getGeminiFallbackReason({ status: 403, message: 'PERMISSION_DENIED for this model' }), 'model access denied');
  assert.equal(getGeminiFallbackReason({ status: 400, message: 'This model does not support function calling tools' }), 'agent tools are unsupported by this model');
});

test('temporary upstream errors activate fallback', () => {
  assert.equal(getGeminiFallbackReason({ status: 503, message: 'UNAVAILABLE' }), 'temporary service issue');
  assert.equal(getGeminiFallbackReason({ status: 529, message: 'overloaded' }), 'temporary service issue');
});

test('invalid API keys and unrelated errors do not trigger model rotation', () => {
  assert.equal(getGeminiFallbackReason({ status: 401, message: 'API_KEY_INVALID' }), null);
  assert.equal(getGeminiFallbackReason(new Error('The prompt is too long.')), null);
});
