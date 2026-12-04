// Política da guarda: nível × política × modo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asPolicy, decide } from '../../src/core/guard/policy';

test('seguro sempre passa', () => {
  for (const p of ['review', 'ask', 'auto'] as const) for (const m of ['main', 'worker'] as const) assert.equal(decide('safe', p, m), 'pass');
});

test('perigoso conforme a política', () => {
  assert.equal(decide('dangerous', 'auto', 'worker'), 'pass');
  assert.equal(decide('dangerous', 'ask', 'worker'), 'queue');
  assert.equal(decide('dangerous', 'review', 'worker'), 'review');
  assert.equal(decide('dangerous', 'auto', 'main'), 'pass');
  assert.equal(decide('dangerous', 'ask', 'main'), 'queue');
  assert.equal(decide('dangerous', 'review', 'main'), 'queue');
});

test('catastrófico sempre vai para você, nunca para o revisor', () => {
  for (const p of ['review', 'ask', 'auto'] as const) for (const m of ['main', 'worker'] as const) assert.equal(decide('catastrophic', p, m), 'queue');
});

test('asPolicy: valor desconhecido vira review', () => {
  assert.equal(asPolicy('auto'), 'auto');
  assert.equal(asPolicy('yolo'), 'review');
  assert.equal(asPolicy(undefined), 'review');
});
