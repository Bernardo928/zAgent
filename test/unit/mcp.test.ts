// Servidor MCP: só o próprio endereço local, token, POST, corpo até 1 MB, erro genérico e /control/shutdown.
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { after, test } from 'node:test';
import { startMcpServer, type McpHandle } from '../../src/core/mcp/server';
import type { Orchestrator } from '../../src/core/orchestrator/orchestrator';

interface Res {
  status: number;
  body: string;
}

/** Requisição crua (o fetch não deixa trocar o Host). Resolve na resposta, mesmo se o envio for cortado. */
function call(port: number, o: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer; chunked?: boolean }): Promise<Res> {
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = request({ host: '127.0.0.1', port, method: o.method ?? 'POST', path: o.path ?? '/mcp', headers: o.headers }, (res) => {
      answered = true;
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      res.on('error', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', (e) => !answered && reject(e));
    if (o.chunked && o.body) {
      // Sem Content-Length: o limite tem que valer contando os pedaços.
      const b = Buffer.from(o.body);
      for (let i = 0; i < b.length; i += 64 * 1024) req.write(b.subarray(i, i + 64 * 1024));
    } else if (o.body) {
      req.write(o.body);
    }
    req.end();
  });
}

const logs: string[] = [];
let shutdowns = 0;
const orch = {
  setMcpBase() {},
  agentByToken(id: string) {
    if (id === 'explode') throw new Error('detalhe interno /home/segredo');
    return undefined;
  },
} as unknown as Orchestrator;

const handles: McpHandle[] = [];
async function server(withShutdown = true) {
  const h = await startMcpServer(orch, { log: (m) => logs.push(m), onShutdown: withShutdown ? () => shutdowns++ : undefined });
  handles.push(h);
  const port = Number(new URL(h.url).port);
  const headers = (extra: Record<string, string> = {}) => ({
    host: `127.0.0.1:${port}`,
    authorization: `Bearer ${h.token}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...extra,
  });
  return { h, port, headers };
}
after(() => handles.forEach((h) => h.close()));

const INIT = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'teste', version: '0' } },
});

test('aceita uma chamada MCP com token e Host certos', async () => {
  const { port, headers } = await server();
  const r = await call(port, { headers: headers(), body: INIT });
  assert.equal(r.status, 200, r.body);
  assert.match(r.body, /"serverInfo"/);
  const r2 = await call(port, { headers: headers({ host: `localhost:${port}`, origin: `http://localhost:${port}` }), body: INIT });
  assert.equal(r2.status, 200);
});

test('403 para outro Host ou outra Origin (DNS rebinding)', async () => {
  const { port, headers } = await server();
  assert.equal((await call(port, { headers: headers({ host: `evil.example:${port}` }), body: INIT })).status, 403);
  assert.equal((await call(port, { headers: headers({ host: '127.0.0.1:1' }), body: INIT })).status, 403);
  assert.equal((await call(port, { headers: headers({ origin: 'http://evil.example' }), body: INIT })).status, 403);
  assert.equal((await call(port, { headers: headers({ origin: 'null' }), body: INIT })).status, 403);
});

test('401 sem o token ou com token errado (inclusive na rota de um agente)', async () => {
  const { h, port, headers } = await server();
  assert.equal((await call(port, { headers: headers({ authorization: '' }), body: INIT })).status, 401);
  assert.equal((await call(port, { headers: headers({ authorization: `Bearer ${h.token}x` }), body: INIT })).status, 401);
  assert.equal((await call(port, { headers: headers({ authorization: h.token }), body: INIT })).status, 401);
  assert.equal((await call(port, { path: '/agent/abc', headers: headers(), body: INIT })).status, 401);
});

test('405 para o que não é POST; 404 fora de /mcp', async () => {
  const { port, headers } = await server();
  const get = await call(port, { method: 'GET', headers: headers() });
  assert.equal(get.status, 405);
  assert.equal((await call(port, { method: 'DELETE', headers: headers() })).status, 405);
  assert.equal((await call(port, { path: '/outra', headers: headers(), body: INIT })).status, 404);
});

test('413 acima de 1 MB, com ou sem Content-Length; 400 para JSON inválido', async () => {
  const { port, headers } = await server();
  const big = 'x'.repeat(1024 * 1024 + 10);
  assert.equal((await call(port, { headers: headers({ 'content-length': String(big.length) }), body: big })).status, 413);
  assert.equal((await call(port, { headers: headers(), body: big, chunked: true })).status, 413);
  assert.equal((await call(port, { headers: headers(), body: '{x' })).status, 400);
  // O servidor continua de pé depois.
  assert.equal((await call(port, { headers: headers(), body: INIT })).status, 200);
});

test('500 genérico: o detalhe do erro vai só para o log', async () => {
  const { port, headers } = await server();
  logs.length = 0;
  const r = await call(port, { path: '/agent/explode', headers: headers(), body: INIT });
  assert.equal(r.status, 500);
  assert.equal(r.body, 'internal error');
  assert.equal(logs.length, 1);
  assert.match(logs[0], /detalhe interno \/home\/segredo/);
});

test('/control/shutdown: só POST com o token principal', async () => {
  const { h, port, headers } = await server();
  shutdowns = 0;
  assert.equal((await call(port, { path: '/control/shutdown', headers: headers({ authorization: '' }) })).status, 401);
  assert.equal((await call(port, { path: '/control/shutdown', headers: headers({ host: `evil:${port}` }) })).status, 403);
  assert.equal((await call(port, { method: 'GET', path: '/control/shutdown', headers: headers() })).status, 405);
  await new Promise((r) => setImmediate(r));
  assert.equal(shutdowns, 0);
  const ok = await fetch(h.url.replace(/\/mcp$/, '/control/shutdown'), { method: 'POST', headers: { authorization: `Bearer ${h.token}` } });
  assert.equal(ok.status, 200);
  await new Promise((r) => setImmediate(r));
  assert.equal(shutdowns, 1);
  // Sem onShutdown (app desktop), a rota não existe.
  const d = await server(false);
  assert.equal((await call(d.port, { path: '/control/shutdown', headers: d.headers() })).status, 404);
});
