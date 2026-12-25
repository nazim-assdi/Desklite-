import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidScreenshotFilename } from './browser';

test('isValidScreenshotFilename only accepts strict UUID png filenames', () => {
  assert.equal(isValidScreenshotFilename('550e8400-e29b-41d4-a716-446655440000.png'), true);
  assert.equal(isValidScreenshotFilename('../secret.png'), false);
  assert.equal(isValidScreenshotFilename('550e8400-e29b-41d4-a716-446655440000.jpg'), false);
  assert.equal(isValidScreenshotFilename('index.html'), false);
  assert.equal(isValidScreenshotFilename(''), false);
});
