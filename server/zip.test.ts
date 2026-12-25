import test from 'node:test';
import assert from 'node:assert/strict';
import { buildZipBuffer } from './zip';

test('buildZipBuffer produces a valid PKZIP archive with local and central headers', () => {
  const buf = buildZipBuffer([
    { name: 'desklite-desktop/README.md', content: 'Hello DeskLite Desktop' },
    { name: 'desklite-desktop/package.json', content: '{"name":"desklite-desktop"}' },
  ]);
  // Local file header signature PK\x03\x04
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  // End of central directory signature PK\x05\x06 at tail - 22
  assert.equal(buf.readUInt32LE(buf.length - 22), 0x06054b50);
  // Entry count matches 2
  assert.equal(buf.readUInt16LE(buf.length - 12), 2);
});
