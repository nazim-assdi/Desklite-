import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyCommandRisk,
  evaluateMathExpression,
  parseSandboxCommand,
} from './commandSafety';

test('parseSandboxCommand parses quoted arguments cleanly', () => {
  const res = parseSandboxCommand('echo "Hello DeskLite"');
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.parsed.name, 'echo');
    assert.deepEqual(res.parsed.args, ['Hello DeskLite']);
  }
});

test('parseSandboxCommand blocks shell chaining operators and unknown commands', () => {
  assert.equal(parseSandboxCommand('ls; rm -rf /').ok, false);
  assert.equal(parseSandboxCommand('echo hi | cat').ok, false);
  assert.equal(parseSandboxCommand('curl http://example.com').ok, false);
  assert.equal(parseSandboxCommand('node script.js').ok, false);
  assert.equal(parseSandboxCommand('node -v').ok, true);
});

test('evaluateMathExpression calculates safely without eval', () => {
  assert.equal(evaluateMathExpression('(120 * 1.15) + 40'), 178);
  assert.equal(evaluateMathExpression('10 % 3'), 1);
  assert.throws(() => evaluateMathExpression('10 / 0'));
  assert.throws(() => evaluateMathExpression('process.exit(1)'));
});

test('classifyCommandRisk separates safe checks from destructive commands', () => {
  assert.equal(classifyCommandRisk('ipconfig /flushdns'), 'safe');
  assert.equal(classifyCommandRisk('Get-ChildItem $HOME'), 'safe');
  assert.equal(classifyCommandRisk('rm -rf ~/Downloads/*'), 'caution');
  assert.equal(classifyCommandRisk('taskkill /F /PID 1234'), 'caution');
});
