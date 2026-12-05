// Backends: parsers (linhas de exemplo e a saída do scripts/fake-claude.mjs) e comandos montados.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claude, claudeParser, DENY_RULES } from '../../src/core/backends/claude';
import { summarizeTool } from '../../src/core/backends/common';
import { opencode, OPENCODE_DENY, opencodeParser } from '../../src/core/backends/opencode';
import { backend, BACKENDS } from '../../src/core/backends/registry';
import type { NEvent, StreamParser, WorkerCtx } from '../../src/core/backends/types';
import { MAIN_ALLOWED_TOOLS } from '../../src/core/orchestrator/prompts';

const feed = (p: StreamParser, lines: unknown[]): NEvent[] => lines.flatMap((l) => p.line(typeof l === 'string' ? l : JSON.stringify(l)));
const tmp = () => mkdtempSync(join(tmpdir(), 'zagent-unit-'));
const ctx = (over: Partial<WorkerCtx> = {}): WorkerCtx => ({
  agent: { id: 'abc123', name: 'api' },
  prompt: 'faça a API',
  cwd: '/proj/.zagent/worktrees/api-abc123',
  systemPrompt: 'REGRAS',
  commands: 'guarded',
  exec: 'terminal',
  runDir: '/run',
  ...over,
});

// ---------------------------------------------------------------- resumo das ferramentas

test('Bash mostra o comando numa linha só', () => {
  assert.equal(summarizeTool('Bash', { command: 'npm   test\n  -- --watch' }), 'npm test -- --watch');
});

test('arquivos mostram só as duas últimas partes do caminho', () => {
  assert.equal(summarizeTool('Edit', { file_path: '/home/u/proj/src/app.ts' }), 'src/app.ts');
  assert.equal(summarizeTool('Read', { filePath: 'C:\\proj\\src\\main.ts' }), 'src/main.ts');
  assert.equal(summarizeTool('NotebookEdit', { notebook_path: '/a/b/c.ipynb' }), 'b/c.ipynb');
});

test('texto longo é cortado com reticências', () => {
  const s = summarizeTool('Grep', { pattern: 'x'.repeat(300) });
  assert.equal(s.length, 100);
  assert.ok(s.endsWith('…'));
});

test('ferramentas sem resumo próprio mostram a entrada em JSON', () => {
  assert.equal(summarizeTool('TodoWrite', { todos: [] }), 'atualizou a lista de tarefas');
  assert.equal(summarizeTool('mcp__zagent__board_post', { to: 'todos' }), '{"to":"todos"}');
});

// ---------------------------------------------------------------- parser do Claude Code

test('claude: init, texto, ferramenta, subagente, erro bloqueado e resultado', () => {
  const p = claudeParser();
  const evs = feed(p, [
    { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-x' },
    { type: 'assistant', message: { content: [{ type: 'text', text: '  Olá  ' }], usage: { output_tokens: 7 } } },
    { type: 'assistant', parent_tool_use_id: 't0', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/a/b/c.ts' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: [{ type: 'text', text: 'Permission to use Bash has been denied.' }] }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'FAIL x.test.ts' }, { type: 'tool_result', content: 'ok' }] } },
    'isto não é json',
    { type: 'result', subtype: 'success', is_error: false, result: 'Pronto.', total_cost_usd: 0.5, num_turns: 3 },
  ]);
  assert.deepEqual(evs, [
    { t: 'session', id: 's1', model: 'claude-x' },
    { t: 'usage', tokensOut: 7 },
    { t: 'text', text: 'Olá' },
    { t: 'tool', tool: 'Read', summary: 'b/c.ts', sub: true },
    { t: 'tool_error', text: 'Permission to use Bash has been denied.', blocked: true },
    { t: 'tool_error', text: 'FAIL x.test.ts' },
    { t: 'usage', costUsd: 0.5, turns: 3 },
    { t: 'final', ok: true, text: 'Pronto.' },
  ]);
  assert.deepEqual(p.end(0, ''), [], 'depois do result, o fim do processo não gera outro final');
});

test('claude: resultado com erro e fim sem resultado', () => {
  const erro = feed(claudeParser(), [{ type: 'result', subtype: 'error_max_turns', is_error: true }]);
  assert.deepEqual(erro.at(-1), { t: 'final', ok: false, text: 'error_max_turns' });
  assert.deepEqual(claudeParser().end(1, '  boom\n'), [{ t: 'final', ok: false, text: 'boom' }]);
  assert.deepEqual(claudeParser().end(0, ''), [{ t: 'final', ok: true, text: 'O processo saiu com código 0.' }]);
});

test('claude: saída do scripts/fake-claude.mjs', () => {
  const run = (task: string) => {
    const r = spawnSync(process.execPath, ['scripts/fake-claude.mjs', '-p'], {
      input: `Sua tarefa: ${task}`,
      env: { ...process.env, FAKE_CLAUDE_FAST: '1' },
      encoding: 'utf8',
    });
    const p = claudeParser();
    return [...feed(p, r.stdout.split('\n').filter(Boolean)), ...p.end(r.status, r.stderr)];
  };
  const ok = run('corrigir o 404');
  assert.equal(ok[0].t, 'session');
  assert.equal((ok[0] as { model?: string }).model, 'modelo-falso');
  const tools = ok.filter((e) => e.t === 'tool').map((e) => (e as { tool: string }).tool);
  assert.deepEqual(tools, ['Glob', 'Read', 'Edit', 'Bash', 'Edit', 'Bash', 'Bash']);
  const errors = ok.filter((e) => e.t === 'tool_error') as Array<{ blocked?: boolean }>;
  assert.equal(errors.length, 2);
  assert.equal(errors.filter((e) => e.blocked).length, 1);
  const sum = (k: 'tokensOut' | 'costUsd' | 'turns') => ok.reduce((t, e) => t + (e.t === 'usage' ? e[k] ?? 0 : 0), 0);
  assert.equal(sum('tokensOut'), 660);
  assert.equal(sum('turns'), 11);
  assert.equal(sum('costUsd'), 0.1437);
  const fim = ok.filter((e) => e.t === 'final');
  assert.equal(fim.length, 1);
  assert.equal((fim[0] as { ok: boolean }).ok, true);

  const falha = run('migração (falha)').filter((e) => e.t === 'final');
  assert.deepEqual(falha, [{ t: 'final', ok: false, text: 'Não consegui rodar a migração: o banco de teste não existe.' }]);
});

// ---------------------------------------------------------------- parser do OpenCode

test('opencode: sessão, texto, ferramentas, bloqueio, código de saída e custo', () => {
  const p = opencodeParser();
  const evs = feed(p, [
    { type: 'step_start', sessionID: 'ses_1', part: {} },
    { type: 'text', sessionID: 'ses_1', part: { text: ' Vou ler. ' } },
    { type: 'tool_use', sessionID: 'ses_1', part: { tool: 'read', state: { status: 'completed', title: 'src/a.ts', input: { filePath: '/p/src/a.ts' } } } },
    { type: 'tool_use', sessionID: 'ses_1', part: { tool: 'bash', state: { status: 'error', title: 'git push', error: 'The user has specified a rule which prevents you from using this specific tool call' } } },
    { type: 'tool_use', sessionID: 'ses_1', part: { tool: 'bash', state: { status: 'completed', title: 'npm test', metadata: { exit: 1 }, output: ' 2 falharam \n' } } },
    { type: 'step_finish', sessionID: 'ses_1', part: { cost: 0.01, tokens: { output: 42 } } },
  ]);
  assert.deepEqual(evs, [
    { t: 'session', id: 'ses_1' },
    { t: 'text', text: 'Vou ler.' },
    { t: 'tool', tool: 'Read', summary: 'src/a.ts' },
    { t: 'tool', tool: 'Bash', summary: 'git push' },
    { t: 'tool_error', text: 'regra do zAgent impediu: git push', blocked: true },
    { t: 'tool', tool: 'Bash', summary: 'npm test' },
    { t: 'tool_error', text: 'saiu com código 1: 2 falharam' },
    { t: 'usage', turns: 1, costUsd: 0.01, tokensOut: 42 },
  ]);
  // Sem evento final: o resumo é a última resposta em texto.
  assert.deepEqual(p.end(0, ''), [{ t: 'final', ok: true, text: 'Vou ler.' }]);
});

test('opencode: evento de erro encerra como falha; sem texto, vale o código de saída', () => {
  const p = opencodeParser();
  const evs = feed(p, [
    { type: 'text', part: { text: 'quase' } },
    { type: 'error', error: { name: 'APIError', data: { message: 'chave inválida' } } },
  ]);
  assert.deepEqual(evs.slice(-2), [
    { t: 'tool_error', text: 'chave inválida' },
    { t: 'final', ok: false, text: 'chave inválida' },
  ]);
  assert.deepEqual(p.end(0, ''), []);
  assert.deepEqual(opencodeParser().end(2, 'Error: sem provedor'), [{ t: 'final', ok: false, text: 'Error: sem provedor' }]);
});

// ---------------------------------------------------------------- comandos do Claude Code

test('claude: agente paralelo seguro, sem MCP: isolado do projeto e sem Bash nenhum', () => {
  const l = claude.workerCommand(ctx({ commands: 'none' }));
  assert.deepEqual(l.args, [
    '-p', '--output-format', 'stream-json', '--verbose', '--setting-sources', 'user', '--settings', '/run/worker-abc123.json',
    '--strict-mcp-config', '--disallowedTools', 'Bash', '--permission-mode', 'acceptEdits', '--append-system-prompt', 'REGRAS',
  ]);
  assert.equal(l.stdin, 'faça a API');
  assert.deepEqual(l.env, { CLAUDE_CODE_MAX_RETRIES: process.env.CLAUDE_CODE_MAX_RETRIES || '2' });
  assert.equal(l.files.length, 1);
  assert.deepEqual(JSON.parse(l.files[0].content), {
    disableAllHooks: false,
    permissions: { allow: ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'TodoWrite'], deny: DENY_RULES },
  });
});

test('claude: agente paralelo com MCP, modelo e sessão retomada', () => {
  const mcp = { url: 'http://127.0.0.1:9/agent/abc123', headers: { Authorization: 'Bearer t' } };
  const l = claude.workerCommand(ctx({ mcp, model: 'sonnet', resumeId: '0f1e2d3c-aaaa-4bbb-8ccc-000000000001' }));
  assert.deepEqual(l.args, [
    '-p', '--output-format', 'stream-json', '--verbose', '--setting-sources', 'user', '--settings', '/run/worker-abc123.json',
    '--strict-mcp-config', '--mcp-config', '/run/worker-abc123.mcp.json', '--permission-mode', 'acceptEdits',
    '--model', 'sonnet', '--resume=0f1e2d3c-aaaa-4bbb-8ccc-000000000001',
  ]);
  assert.deepEqual(JSON.parse(l.files[0].content).permissions.allow, [
    'Read', 'Edit', 'Write', 'Glob', 'Grep', 'TodoWrite', 'Bash', 'mcp__zagent__board_post', 'mcp__zagent__board_read',
  ]);
  assert.deepEqual(JSON.parse(l.files[1].content), { mcpServers: { zagent: { type: 'http', ...mcp } } });
  const full = claude.workerCommand(ctx({ commands: 'bypass' })).args;
  assert.ok(full.includes('--dangerously-skip-permissions'));
  assert.ok(!full.includes('--disallowedTools'));
});

test('claude: agente principal e pergunta única', () => {
  const mcp = { url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer t' } };
  const m = claude.mainCommand!({ cwd: '/p', mcp, systemPrompt: 'PRINCIPAL', extra: ['--model', 'opus'], runDir: '/run', tag: '42' });
  assert.deepEqual(m.args, [
    '--mcp-config', '/run/main-42.mcp.json', '--append-system-prompt-file', '/run/main-42.prompt.md',
    '--allowedTools', MAIN_ALLOWED_TOOLS, '--model', 'opus',
  ]);
  assert.deepEqual(m.files.map((f) => f.path), ['/run/main-42.mcp.json', '/run/main-42.prompt.md']);
  assert.equal(m.files[1].content, 'PRINCIPAL');
  // wait_agents pode durar até 30 minutos: o Claude não pode desistir antes.
  assert.equal(m.env.MCP_TOOL_TIMEOUT, process.env.MCP_TOOL_TIMEOUT || '1800000');

  const o = claude.oneshotCommand!({ prompt: 'APROVA?', cwd: '/p', model: 'haiku', jsonSchema: { type: 'object' } });
  assert.deepEqual(o.args, [
    '-p', '--tools', '', '--setting-sources', 'user', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json',
    '--model', 'haiku', '--json-schema', '{"type":"object"}',
  ]);
  assert.equal(o.stdin, 'APROVA?');
});

// ---------------------------------------------------------------- comandos do OpenCode

/** OpenCode falso que só responde a versão. */
function fakeOpencode(version: string): string {
  const bin = join(tmp(), 'opencode');
  writeFileSync(bin, `#!/bin/sh\necho "${version}"\n`);
  chmodSync(bin, 0o755);
  return bin;
}

test('opencode: agente paralelo (1.x) com MCP, modelo provedor/modelo e sessão', (t) => {
  const prev = process.env.ZAGENT_OPENCODE_BIN;
  t.after(() => (prev === undefined ? delete process.env.ZAGENT_OPENCODE_BIN : (process.env.ZAGENT_OPENCODE_BIN = prev)));
  process.env.ZAGENT_OPENCODE_BIN = fakeOpencode('1.4.0');

  const mcp = { url: 'http://127.0.0.1:9/agent/abc123', headers: { Authorization: 'Bearer t' } };
  const l = opencode.workerCommand(ctx({ mcp, model: 'anthropic/claude-x', resumeId: 'ses_9' }));
  assert.equal(l.bin, process.env.ZAGENT_OPENCODE_BIN);
  assert.deepEqual(l.args, [
    'run', '--format', 'json', '--auto', '--dir', '/proj/.zagent/worktrees/api-abc123',
    '--model', 'anthropic/claude-x', '--session=ses_9',
  ]);
  assert.deepEqual(l.env, { OPENCODE_CONFIG: '/run/worker-abc123.opencode.json' });
  assert.deepEqual(l.files.map((f) => f.path), ['/run/worker-abc123.prompt.md', '/run/worker-abc123.opencode.json']);
  assert.equal(l.files[0].content, 'REGRAS');
  assert.deepEqual(JSON.parse(l.files[1].content), {
    permission: { '*': 'allow', edit: 'allow', bash: { '*': 'allow', ...OPENCODE_DENY }, external_directory: 'deny' },
    instructions: ['/run/worker-abc123.prompt.md'],
    mcp: { zagent: { type: 'remote', ...mcp, enabled: true } },
  });
  assert.equal(OPENCODE_DENY['git push *'], 'deny');

  // Alias do Claude não serve ao OpenCode; sem comandos, bash fica negado.
  const safe = opencode.workerCommand(ctx({ model: 'sonnet', commands: 'none' }));
  assert.ok(!safe.args.includes('--model'));
  assert.equal(JSON.parse(safe.files[1].content).permission.bash, 'deny');
  assert.equal(JSON.parse(opencode.workerCommand(ctx({ commands: 'bypass' })).files[1].content).permission.external_directory, 'allow');
});

test('opencode 2.x: --standalone no paralelo e no principal', (t) => {
  const prev = process.env.ZAGENT_OPENCODE_BIN;
  t.after(() => (prev === undefined ? delete process.env.ZAGENT_OPENCODE_BIN : (process.env.ZAGENT_OPENCODE_BIN = prev)));
  process.env.ZAGENT_OPENCODE_BIN = fakeOpencode('opencode 2.1.0');

  assert.deepEqual(opencode.resolve(), { path: process.env.ZAGENT_OPENCODE_BIN, version: '2.1.0' });
  assert.deepEqual(opencode.workerCommand(ctx()).args.slice(6), ['--standalone', '--archived']);

  const mcp = { url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer t' } };
  const m = opencode.mainCommand!({ cwd: '/p', mcp, systemPrompt: 'PRINCIPAL', extra: ['-c'], runDir: '/run', tag: '42' });
  assert.deepEqual(m.args, ['--standalone', '-c']);
  assert.deepEqual(m.env, { OPENCODE_CONFIG: '/run/main-42.opencode.json' });
  assert.deepEqual(JSON.parse(m.files[1].content), {
    $schema: 'https://opencode.ai/config.json',
    mcp: { zagent: { type: 'remote', ...mcp, enabled: true } },
    instructions: ['/run/main-42.prompt.md'],
  });
});

test('registro: claude e opencode', () => {
  assert.deepEqual(BACKENDS.map((b) => b.id), ['claude', 'opencode']);
  assert.equal(backend('opencode').label, 'OpenCode');
  assert.throws(() => backend('nada'), /desconhecido/);
});

test('id de sessão do histórico nunca vira flag: inválido = não retoma, com erro', () => {
  const bad = ['--dangerously-skip-permissions', '-p', 'abc def', 'x'.repeat(100), '../../etc', '12345678; rm -rf /'];
  for (const id of bad) {
    assert.throws(() => claude.workerCommand(ctx({ resumeId: id })), /sessão inválido/, id);
    assert.throws(() => opencode.workerCommand(ctx({ resumeId: id })), /sessão inválido/, id);
  }
  assert.throws(() => opencode.workerCommand(ctx({ resumeId: 'ses_--auto' })), /sessão inválido/);
  const l = claude.workerCommand(ctx({ resumeId: 'ABCDEF01-2345-6789-abcd-ef0123456789' }));
  assert.ok(l.args.includes('--resume=ABCDEF01-2345-6789-abcd-ef0123456789'));
  assert.ok(!l.args.includes('--resume'));
});
