// Ligação da guarda nos backends: Claude (paralelo e principal), OpenCode e o plugin do OpenCode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { claude, DENY_RULES } from '../../src/core/backends/claude';
import { opencode } from '../../src/core/backends/opencode';
import type { WorkerCtx } from '../../src/core/backends/types';
import { guardHookFor } from '../../src/core/guard/hookConfig';
import { registerGuardTool } from '../../src/core/guard/mcpTool';
import { guardBefore, PLUGIN_ENV } from '../../src/core/guard/opencodeGuard';
import { GuardService } from '../../src/core/guard/service';

const hook = guardHookFor('worker', { policy: 'review', agentRoot: '/w', isolated: true, script: '/d/guard-hook.js' });
const mcp = { url: 'http://127.0.0.1:9/agent/a1', headers: { Authorization: 'Bearer t' } };
const ctx = (o: Partial<WorkerCtx> = {}): WorkerCtx => ({
  agent: { id: 'a1', name: 'ana' }, prompt: 'p', cwd: '/w', systemPrompt: 's', commands: 'guarded', exec: 'terminal', runDir: '/run', mcp, guardHook: hook, ...o,
});
const after = (args: string[], f: string) => args[args.indexOf(f) + 1];

test('claude paralelo guardado: hook, --permission-prompt-tool, sem deny fixo, ambiente da guarda', () => {
  const l = claude.workerCommand(ctx());
  assert.equal(after(l.args, '--permission-prompt-tool'), 'mcp__zagent__aprovar');
  assert.equal(after(l.args, '--setting-sources'), 'user');
  assert.ok(l.args.includes('--strict-mcp-config'));
  assert.ok(!l.args.includes('--bare') && !l.args.includes('--dangerously-skip-permissions'));
  const s = JSON.parse(l.files.find((f) => f.path === after(l.args, '--settings'))!.content);
  assert.equal(s.disableAllHooks, false);
  assert.deepEqual(s.permissions.deny, []);
  assert.ok(s.permissions.allow.includes('Bash'));
  assert.equal(s.hooks.PreToolUse[0].hooks[0].command, hook.command);
  assert.equal(s.hooks.PreToolUse[0].hooks[0].onFailure, 'block');
  assert.equal(l.env.ZAGENT_GUARD_MODE, 'worker');
  assert.ok(Number(l.env.MCP_TOOL_TIMEOUT) >= 660_000);
});

test('claude paralelo sem guarda (none/bypass ou sem hook): sem hook e sem prompt tool', () => {
  for (const o of [{ commands: 'none' as const }, { commands: 'bypass' as const }, { guardHook: undefined }]) {
    const l = claude.workerCommand(ctx(o));
    assert.ok(!l.args.includes('--permission-prompt-tool'));
    const s = JSON.parse(l.files[0].content);
    assert.equal(s.hooks, undefined);
    assert.deepEqual(s.permissions.deny, DENY_RULES);
  }
});

test('claude principal com guarda: settings com o hook e modo main', () => {
  const h = guardHookFor('main', { policy: 'ask', agentRoot: '/p', isolated: false, script: '/d/g.js' });
  const m = claude.mainCommand!({ cwd: '/p', mcp, systemPrompt: 's', extra: ['-c'], runDir: '/run', tag: '1', guardHook: h });
  const s = JSON.parse(m.files.find((f) => f.path === after(m.args, '--settings'))!.content);
  assert.equal(s.disableAllHooks, false);
  assert.equal(s.permissions, undefined);
  assert.equal(s.hooks.PreToolUse[0].matcher, 'Bash');
  assert.equal(m.env.ZAGENT_GUARD_MODE, 'main');
  assert.equal(m.args.at(-1), '-c');
  const sem = claude.mainCommand!({ cwd: '/p', mcp, systemPrompt: 's', extra: [], runDir: '/run', tag: '1' });
  assert.ok(!sem.args.includes('--settings'));
});

test('opencode guardado: config por OPENCODE_CONFIG_CONTENT, plugin, task negada, junta com a sua', (t) => {
  const prev = process.env.OPENCODE_CONFIG_CONTENT;
  t.after(() => (prev === undefined ? delete process.env.OPENCODE_CONFIG_CONTENT : (process.env.OPENCODE_CONFIG_CONTENT = prev)));
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ provider: { x: { npm: 'p' } }, plugin: ['meu'], permission: { bash: 'allow', task: 'allow' } });
  process.env.ZAGENT_OPENCODE_PLUGIN = '/d/opencode-plugin.js';
  const l = opencode.workerCommand(ctx());
  delete process.env.ZAGENT_OPENCODE_PLUGIN;
  assert.equal(l.env.OPENCODE_CONFIG, undefined);
  const c = JSON.parse(l.env.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(c.provider, { x: { npm: 'p' } });
  assert.deepEqual(c.plugin, ['meu', 'file:///d/opencode-plugin.js']);
  assert.equal(c.permission.task, 'deny');
  assert.equal(c.permission.zagent_aprovar, 'deny');
  assert.equal(c.permission.bash, 'allow');
  assert.equal(c.permission.external_directory, 'deny');
  assert.equal(c.mcp.zagent.url, mcp.url);
  assert.equal(l.env[PLUGIN_ENV.url], mcp.url);
  assert.equal(l.env[PLUGIN_ENV.auth], 'Bearer t');
  assert.equal(l.env.ZAGENT_GUARD_POLICY, 'review');
  // Sem guarda: o caminho de antes (arquivo em OPENCODE_CONFIG).
  assert.ok(opencode.workerCommand(ctx({ guardHook: undefined })).env.OPENCODE_CONFIG);
});

test('plugin do OpenCode: seguro passa, perigoso pergunta à aprovar, task e falhas bloqueiam', async (t) => {
  const service = new GuardService({ policy: 'review', reviewer: { review: async (r) => ({ verdict: r.command.includes('ok') ? 'APROVA' : 'RECUSA', motivo: 'motivo-x' }) }, home: '/home/u' });
  const http = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer t') return void res.writeHead(401).end();
    let body = '';
    for await (const c of req) body += c;
    const server = new McpServer({ name: 'zagent', version: '0' });
    registerGuardTool(server, { projectId: 'p', id: 'a1', name: 'ana', cwd: '/w', isolated: true }, service);
    const tr = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => (tr.close(), server.close()));
    await server.connect(tr);
    await tr.handleRequest(req, res, JSON.parse(body));
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  t.after(() => http.close());
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  const env = { ...hook.env, [PLUGIN_ENV.url]: url, [PLUGIN_ENV.auth]: 'Bearer t' };
  const before = guardBefore('/w', env, '/home/u');

  await before({ tool: 'bash' }, { args: { command: 'echo oi' } });
  await before({ tool: 'edit' }, { args: {} });
  await before({ tool: 'bash' }, { args: { command: 'node -e 0 # ok' } });
  await assert.rejects(before({ tool: 'bash' }, { args: { command: 'node -e 1' } }), /motivo-x/);
  await assert.rejects(before({ tool: 'task' }, { args: {} }), /task/);
  await assert.rejects(before({ tool: 'bash' }, { args: {} }), /inválido/);
  await assert.rejects(guardBefore('/w', { ...env, [PLUGIN_ENV.auth]: 'Bearer errado' }, '/home/u')({ tool: 'bash' }, { args: { command: 'node -e 0 # ok' } }), /não respondeu/);
  await assert.rejects(guardBefore('/w', hook.env, '/home/u')({ tool: 'bash' }, { args: { command: 'git push' } }), /sem endpoint/);
});

test('MCP_TOOL_TIMEOUT do paralelo guardado: nunca menor que o prazo da aprovação + 60 s', (t) => {
  const prev = process.env.MCP_TOOL_TIMEOUT;
  t.after(() => (prev === undefined ? delete process.env.MCP_TOOL_TIMEOUT : (process.env.MCP_TOOL_TIMEOUT = prev)));
  const h = (approvalTimeoutSec?: number) => guardHookFor('worker', { policy: 'review', isolated: true, script: '/d/g.js', approvalTimeoutSec });
  process.env.MCP_TOOL_TIMEOUT = '60000';
  assert.equal(claude.workerCommand(ctx({ guardHook: h() })).env.MCP_TOOL_TIMEOUT, '660000');
  assert.equal(claude.workerCommand(ctx({ guardHook: h(1200) })).env.MCP_TOOL_TIMEOUT, '1260000');
  process.env.MCP_TOOL_TIMEOUT = '5000000';
  assert.equal(claude.workerCommand(ctx({ guardHook: h() })).env.MCP_TOOL_TIMEOUT, '5000000');
  delete process.env.MCP_TOOL_TIMEOUT;
  assert.equal(claude.workerCommand(ctx({ guardHook: h(30) })).env.MCP_TOOL_TIMEOUT, '90000');
});
