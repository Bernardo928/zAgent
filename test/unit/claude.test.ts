// Claude Code: parser contra as saídas gravadas do claude real (test/fixtures/claude) e o --settings do agente.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { claude, claudeParser, DENY_RULES, workerSettingsJson } from '../../src/core/backends/claude';
import type { NEvent, WorkerCtx } from '../../src/core/backends/types';

/** Passa uma fixture inteira pelo parser e soma o fim do processo (código de saída). */
function run(name: string, code = 0): NEvent[] {
  const p = claudeParser();
  const lines = readFileSync(`test/fixtures/claude/${name}.jsonl`, 'utf8').split('\n').filter(Boolean);
  return [...lines.flatMap((l) => p.line(l)), ...p.end(code, '')];
}
const of = <T extends NEvent['t']>(evs: NEvent[], t: T) => evs.filter((e) => e.t === t) as Array<NEvent & { t: T }>;

test('fixture sessao-normal: sessão, ferramentas e resultado', () => {
  const evs = run('sessao-normal');
  assert.equal(of(evs, 'session')[0].model, '<MODELO>');
  assert.deepEqual(of(evs, 'tool').map((e) => e.summary), ['echo oi', 'touch marca.txt']);
  assert.deepEqual(of(evs, 'final'), [{ t: 'final', ok: true, text: 'Pronto: criei marca.txt.' }]);
  assert.equal(of(evs, 'usage').reduce((n, u) => n + (u.turns ?? 0), 0), 3);
});

test('fixture ferramenta-recusada: hook da guarda e permission_denied viram bloqueio', () => {
  const errs = of(run('ferramenta-recusada'), 'tool_error');
  assert.equal(errs.length, 2);
  assert.ok(errs.every((e) => e.blocked), JSON.stringify(errs));
  assert.match(errs[0].text, /motivo X/);
  assert.equal(errs[1].text, 'This command requires approval');
});

test('fixture erro: api_retry vira aviso; result com is_error e subtype "success" é falha', () => {
  const evs = run('erro', 1);
  assert.deepEqual(of(evs, 'notice').map((e) => e.text), ['API recusou (401 authentication_failed): tentativa 1 de 1; nova tentativa em 0.6 s']);
  assert.deepEqual(of(evs, 'final'), [{ t: 'final', ok: false, text: 'Invalid API key · Fix external API key' }]);
});

test('fixture subagente: task_started e task_notification aparecem como do subagente', () => {
  const evs = run('subagente');
  const sub = evs.filter((e) => 'sub' in e && e.sub);
  assert.ok(sub.some((e) => e.t === 'text' && e.text === 'Subagente começou: subtarefa de teste'));
  assert.ok(sub.some((e) => e.t === 'text' && e.text === 'Subagente terminou: Sub fim.'));
  assert.ok(sub.some((e) => e.t === 'tool_error' && e.blocked), 'Bash do subagente recusado pela guarda');
  assert.deepEqual(of(evs, 'final'), [{ t: 'final', ok: true, text: 'Fim principal.' }]);
});

test('fixture resume e defer: uma sessão e um fim, sem quebrar', () => {
  for (const f of ['resume', 'defer', 'defer-retomada']) {
    const evs = run(f);
    assert.equal(of(evs, 'final').length, 1, f);
    assert.ok(of(evs, 'session').length >= 1, f);
  }
});

test('permission_denied marca como bloqueado o tool_result daquela ferramenta, qualquer que seja o texto', () => {
  const p = claudeParser();
  p.line(JSON.stringify({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: 't1', message: 'x' }));
  const evs = p.line(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'não rodou' }] } }));
  assert.deepEqual(evs, [{ t: 'tool_error', text: 'não rodou', blocked: true }]);
});

test('settings do agente: esquema estrito (valor inválido descartaria o arquivo inteiro no claude)', () => {
  const ok = { disableAllHooks: false as const, permissions: { allow: ['Bash', 'mcp__zagent__board_post'], deny: DENY_RULES } };
  assert.deepEqual(JSON.parse(workerSettingsJson(ok)), ok);
  const hook = (onFailure: string) => ({
    ...ok,
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command' as const, command: 'node guarda.js', timeout: 30, onFailure }] }] },
  });
  assert.doesNotThrow(() => workerSettingsJson(hook('block') as never));
  assert.throws(() => workerSettingsJson(hook('xyz') as never), /onFailure/);
  assert.throws(() => workerSettingsJson({ ...ok, disableAllHooks: true } as never), /disableAllHooks/);
  assert.throws(() => workerSettingsJson({ ...ok, chave: 1 } as never), /settings do agente inválido/);
  assert.throws(() => workerSettingsJson({ ...ok, permissions: { allow: ['Bash('], deny: [] } }), /permissions/);
});

test('nunca --bare (desliga os hooks do --settings)', () => {
  const ctx: WorkerCtx = { agent: { id: 'a', name: 'a' }, prompt: 'x', cwd: '/p', systemPrompt: 'R', commands: 'guarded', exec: 'terminal', runDir: '/run' };
  const mcp = { url: 'http://127.0.0.1:9/mcp', headers: {} };
  const all = [
    claude.workerCommand(ctx),
    claude.workerCommand({ ...ctx, commands: 'bypass', resumeId: '01234567-89ab-4cde-8f01-23456789abcd' }),
    claude.mainCommand!({ cwd: '/p', mcp, systemPrompt: 'P', extra: [], runDir: '/run', tag: '1' }),
    claude.oneshotCommand!({ prompt: 'x', cwd: '/p' }),
  ];
  for (const l of all) assert.ok(!l.args.includes('--bare'), l.args.join(' '));
});
