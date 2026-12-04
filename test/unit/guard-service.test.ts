// Serviço da guarda (política, revisor, fila com prazo, auditoria) e a ferramenta MCP `aprovar`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerGuardTool, type GuardAgent } from '../../src/core/guard/mcpTool';
import type { Reviewer } from '../../src/core/guard/reviewer';
import { auditFile, GuardService, type GuardServiceOptions } from '../../src/core/guard/service';
import type { AuditEntry, ReviewVerdict } from '../../src/core/guard/types';

const SAFE = 'echo oi';
const DANGER = 'git push origin main';
const CATA = 'rm -rf /';
const agent: GuardAgent = { projectId: 'p1', id: 'a1', name: 'ana', cwd: '/w/agente', isolated: true };
const chk = (command: string) => ({ projectId: 'p1', agentId: 'a1', agentName: 'ana', command, cwd: agent.cwd, isolated: true });

function rev(verdict: ReviewVerdict, calls: string[] = []): Reviewer {
  return { review: async (r) => (calls.push(r.command), { verdict, motivo: `motivo ${verdict}` }) };
}
function svc(o: Partial<GuardServiceOptions> = {}) {
  const log: AuditEntry[] = [];
  const s = new GuardService({ policy: 'review', home: '/home/u', audit: (e) => log.push(e), ...o });
  return { s, log };
}
/** Espera a fila ter um item e responde. */
async function answerNext(s: GuardService, allow: boolean) {
  while (!s.pending().length) await new Promise((r) => setTimeout(r, 5));
  const v = s.pending()[0];
  assert.ok(s.answer(v.id, allow));
  return v;
}

test('seguro passa sem revisor e sem fila', async () => {
  const calls: string[] = [];
  const { s, log } = svc({ reviewer: rev('RECUSA', calls) });
  assert.deepEqual(await s.check(chk(SAFE)), { allow: true, message: '' });
  assert.equal(calls.length, 0);
  assert.equal(log[0].decision, 'allow');
  assert.equal(log[0].by, 'politica');
  assert.equal(log[0].level, 'safe');
});

test('review: APROVA libera, RECUSA nega com o motivo', async () => {
  assert.equal((await svc({ reviewer: rev('APROVA') }).s.check(chk(DANGER))).allow, true);
  const { s, log } = svc({ reviewer: rev('RECUSA') });
  const r = await s.check(chk(DANGER));
  assert.equal(r.allow, false);
  assert.match(r.message, /motivo RECUSA/);
  assert.equal(log[0].by, 'revisor');
  assert.equal(log[0].level, 'dangerous');
  assert.equal(log[0].shown, DANGER);
});

test('review: DÚVIDA vai à fila com o veredito; answer decide', async () => {
  const { s, log } = svc({ reviewer: rev('DUVIDA') });
  const p = s.check(chk(DANGER));
  const v = await answerNext(s, true);
  assert.deepEqual(v.reviewer, { verdict: 'DUVIDA', motivo: 'motivo DUVIDA' });
  assert.equal(v.agentName, 'ana');
  assert.equal(v.level, 'dangerous');
  assert.ok(v.expiresAt - v.createdAt === 600_000);
  assert.equal((await p).allow, true);
  assert.equal(log[0].by, 'usuario');
  assert.equal(s.pending().length, 0);
  assert.equal(s.answer(v.id, true), false);
});

test('review sem revisor cai para a fila', async () => {
  const { s } = svc({ reviewer: null });
  const p = s.check(chk(DANGER));
  const v = await answerNext(s, false);
  assert.equal(v.reviewer, undefined);
  const r = await p;
  assert.equal(r.allow, false);
  assert.match(r.message, /usuário recusou/);
});

test('catastrófico nunca vai ao revisor e vai à fila mesmo em auto', async () => {
  const calls: string[] = [];
  const { s } = svc({ policy: 'auto', reviewer: rev('APROVA', calls) });
  const p = s.check(chk(CATA));
  const v = await answerNext(s, false);
  assert.equal(v.level, 'catastrophic');
  assert.equal((await p).allow, false);
  assert.equal(calls.length, 0);
});

test('auto libera o perigoso; ask manda à fila', async () => {
  assert.equal((await svc({ policy: 'auto' }).s.check(chk(DANGER))).allow, true);
  const { s } = svc({ policy: () => 'ask', reviewer: rev('APROVA') });
  const p = s.check(chk(DANGER));
  await answerNext(s, true);
  assert.equal((await p).allow, true);
});

test('prazo da fila: sem resposta = recusa', async () => {
  const { s, log } = svc({ policy: 'ask', approvalTimeoutSec: 0.05 });
  const r = await s.check(chk(DANGER));
  assert.equal(r.allow, false);
  assert.match(r.message, /ninguém aprovou/);
  assert.equal(log[0].by, 'prazo');
  assert.equal(s.pending().length, 0);
});

test('onChange avisa ao entrar e sair da fila; cancelar para de avisar', async () => {
  const { s } = svc({ policy: 'ask' });
  let n = 0;
  const off = s.onChange(() => n++);
  const p = s.check(chk(DANGER));
  await answerNext(s, true);
  await p;
  assert.equal(n, 2);
  off();
  const p2 = s.check(chk(DANGER));
  await answerNext(s, true);
  await p2;
  assert.equal(n, 2);
});

test('comando exibido com invisíveis expostos', async () => {
  const { s } = svc({ policy: 'ask' });
  const p = s.check(chk('git push ‮x'));
  const v = await answerNext(s, false);
  await p;
  assert.match(v.shown, /⟨U\+202E⟩/);
});

test('auditFile grava JSONL', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'zagent-audit-')), '.zagent', 'state', 'guard.jsonl');
  const w = auditFile(f);
  const e: AuditEntry = { at: 'x', projectId: 'p', agent: 'a', shown: 'ls', level: 'safe', decision: 'allow', by: 'politica' };
  w(e);
  w(e);
  const lines = readFileSync(f, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[1]), e);
});

async function client(s: GuardService) {
  const server = new McpServer({ name: 'zagent', version: '0' });
  registerGuardTool(server, agent, s);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const c = new Client({ name: 't', version: '0' });
  await c.connect(b);
  return async (args: Record<string, unknown>) => JSON.parse(((await c.callTool({ name: 'aprovar', arguments: args })).content as any)[0].text);
}

test('ferramenta aprovar: formato do --permission-prompt-tool', async () => {
  const call = await client(svc({ reviewer: rev('RECUSA') }).s);
  const input = { command: SAFE, description: 'diz oi' };
  assert.deepEqual(await call({ tool_name: 'Bash', input, tool_use_id: 't1' }), { behavior: 'allow', updatedInput: input });
  const d = await call({ tool_name: 'Bash', input: { command: DANGER }, tool_use_id: 't2' });
  assert.equal(d.behavior, 'deny');
  assert.match(d.message, /motivo RECUSA/);
  const w = await call({ tool_name: 'Write', input: { file_path: '/etc/x', content: '' }, tool_use_id: 't3' });
  assert.equal(w.behavior, 'deny');
  assert.match(w.message, /Write/);
  assert.equal((await call({ tool_name: 'Bash', input: {} })).behavior, 'deny');
});
