// Hook PreToolUse da guarda: decisões com o stdin real gravado do claude (hook-entradas.jsonl),
// o processo do hook de verdade (stdin, stdout, código de saída) e o GuardHook/settings gerados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workerSettingsJson } from '../../src/core/backends/claude';
import { guardHookFor, hookDecision, hookSettings, HOOK_ENV } from '../../src/core/guard/hookConfig';

const entradas = readFileSync('test/fixtures/claude/hook-entradas.jsonl', 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l).input);
const comCmd = (command: string) => JSON.stringify({ ...entradas[0], cwd: '/w', tool_input: { command, description: 'x' } });
const env = (mode: string, policy: string, extra: Record<string, string> = {}) => ({
  [HOOK_ENV.mode]: mode,
  [HOOK_ENV.policy]: policy,
  [HOOK_ENV.isolated]: '1',
  [HOOK_ENV.root]: '/w',
  ...extra,
});
const decision = (r: { stdout?: string }) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : 'nenhuma');

test('stdin real: echo e touch são "sem decisão"; node -e 0 pede aprovação', () => {
  // Sem ZAGENT_GUARD_ROOT: a raiz é o cwd gravado (<HOME>/projeto).
  const d = (i: number) => hookDecision(JSON.stringify(entradas[i]), { [HOOK_ENV.isolated]: '1' }, '/home/u');
  assert.deepEqual(d(0), { code: 0 });
  assert.deepEqual(d(1), { code: 0 });
  const r = d(3);
  assert.equal(r.code, 0);
  const o = JSON.parse(r.stdout!).hookSpecificOutput;
  assert.equal(o.hookEventName, 'PreToolUse');
  assert.equal(o.permissionDecision, 'ask');
  assert.match(o.permissionDecisionReason, /perigoso/);
});

test('nunca responde allow', () => {
  for (const c of ['echo oi', 'git push', 'rm -rf /', 'npm test', 'node -e 0'])
    for (const m of ['main', 'worker'])
      for (const p of ['auto', 'ask', 'review']) assert.notEqual(decision(hookDecision(comCmd(c), env(m, p), '/home/u')), 'allow');
});

test('worker: pede a partir de perigoso em qualquer política (a política vale no hub)', () => {
  assert.equal(decision(hookDecision(comCmd('git push'), env('worker', 'auto'), '/home/u')), 'ask');
  assert.equal(decision(hookDecision(comCmd('echo oi'), env('worker', 'auto'), '/home/u')), 'nenhuma');
  assert.equal(decision(hookDecision(comCmd('git push'), env('worker', 'review'), '/home/u')), 'ask');
  assert.equal(decision(hookDecision(comCmd('rm -rf /'), env('worker', 'auto'), '/home/u')), 'ask');
});

test('main: ask/review pedem; auto só o catastrófico', () => {
  assert.equal(decision(hookDecision(comCmd('git push'), env('main', 'review'), '/home/u')), 'ask');
  assert.equal(decision(hookDecision(comCmd('git push'), env('main', 'ask'), '/home/u')), 'ask');
  assert.equal(decision(hookDecision(comCmd('git push'), env('main', 'auto'), '/home/u')), 'nenhuma');
  assert.equal(decision(hookDecision(comCmd('rm -rf ~'), env('main', 'auto'), '/home/u')), 'ask');
});

test('sem ambiente: modo worker e política review (fechado)', () => {
  assert.equal(decision(hookDecision(comCmd('git push'), {}, '/home/u')), 'ask');
});

test('entrada ilegível ou sem comando: deny; outra ferramenta: sem decisão', () => {
  assert.equal(decision(hookDecision('isto não é json', {}, '/h')), 'deny');
  assert.equal(decision(hookDecision(JSON.stringify({ tool_name: 'Bash', tool_input: {} }), {}, '/h')), 'deny');
  assert.deepEqual(hookDecision(JSON.stringify({ tool_name: 'Write', tool_input: {} }), {}, '/h'), { code: 0 });
});

test('processo do hook: JSON válido no stdout ou nada, código 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zagent-hook-'));
  const file = join(dir, 'guard-hook.js');
  // esbuild pela CLI: o pacote não roda empacotado dentro do teste.
  const b = spawnSync('node_modules/esbuild/bin/esbuild', ['src/entries/guard-hook.ts', '--bundle', '--platform=node', '--format=cjs', '--log-level=error', `--outfile=${file}`]);
  assert.equal(b.status, 0, String(b.stderr));
  const run = (input: string, e: Record<string, string>) => spawnSync(process.execPath, [file], { input, env: { PATH: process.env.PATH, ...e }, encoding: 'utf8' });
  const seguro = run(JSON.stringify(entradas[0]), env('worker', 'review'));
  assert.equal(seguro.status, 0);
  assert.equal(seguro.stdout, '');
  const perig = run(comCmd('git push'), env('worker', 'review'));
  assert.equal(perig.status, 0);
  assert.equal(JSON.parse(perig.stdout).hookSpecificOutput.permissionDecision, 'ask');
  const lixo = run('{', {});
  assert.equal(JSON.parse(lixo.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('guardHookFor: comando com o script entre aspas e só dados não secretos no ambiente', () => {
  const h = guardHookFor('worker', { policy: 'ask', agentRoot: "/w/it's", isolated: true, script: '/d/guard-hook.js' });
  assert.ok(h.command.endsWith(" '/d/guard-hook.js'"));
  assert.deepEqual(h.env, { ZAGENT_GUARD_MODE: 'worker', ZAGENT_GUARD_POLICY: 'ask', ZAGENT_GUARD_ISOLATED: '1', ZAGENT_GUARD_APPROVAL_SEC: '600', ZAGENT_GUARD_ROOT: "/w/it's" });
  const m = guardHookFor('main', { policy: 'review', isolated: false, script: '/d/g.js' });
  assert.equal(m.env.ZAGENT_GUARD_MODE, 'main');
  assert.equal(m.env.ZAGENT_GUARD_ROOT, undefined);
});

test('settings do hook passam na validação: matcher Bash, onFailure block, timeout curto', () => {
  const hooks = hookSettings(guardHookFor('worker', { policy: 'review', isolated: true, script: '/d/g.js' }));
  const s = JSON.parse(workerSettingsJson({ disableAllHooks: false, permissions: { allow: [], deny: [] }, hooks }));
  const h = s.hooks.PreToolUse[0];
  assert.equal(h.matcher, 'Bash');
  assert.equal(h.hooks[0].onFailure, 'block');
  assert.ok(h.hooks[0].timeout <= 60);
});
