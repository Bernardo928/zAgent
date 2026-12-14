// Fase 2: proxy de saída do modo Container. Só túnel (CONNECT) e só para os hosts liberados.
import assert from 'node:assert/strict';
import { connect, createServer, type Server } from 'node:net';
import { test } from 'node:test';
import { allowList, hostOfUrl, parseTarget, startEgressProxy } from '../../src/core/exec/egress';

test('lista: host sem porta vale 443; nada de curinga ou de outra porta', () => {
  const ok = allowList(['api.anthropic.com', 'Exemplo.COM:8443', '', 'lixo inválido']);
  assert.equal(ok('api.anthropic.com', 443), true);
  assert.equal(ok('API.ANTHROPIC.COM', 443), true);
  assert.equal(ok('api.anthropic.com', 80), false);
  assert.equal(ok('x.api.anthropic.com', 443), false);
  assert.equal(ok('exemplo.com', 8443), true);
  assert.equal(ok('exemplo.com', 443), false);
  assert.deepEqual(parseTarget('[::1]:443'), { host: '::1', port: 443 });
  assert.equal(parseTarget('a.com:99999'), null);
  assert.equal(parseTarget('a.com'), null);
  assert.equal(hostOfUrl('https://meu-proxy.local/v1'), 'meu-proxy.local:443');
  assert.equal(hostOfUrl('http://10.0.0.2:8080'), '10.0.0.2:8080');
  assert.equal(hostOfUrl('file:///etc/passwd'), null);
  assert.equal(hostOfUrl(undefined), null);
});

/** Manda uma requisição crua ao proxy e devolve a primeira linha da resposta e o que veio depois. */
function raw(port: number, req: string, after?: string): Promise<{ status: string; rest: string }> {
  return new Promise((res, rej) => {
    const s = connect(port, '127.0.0.1');
    let buf = '';
    let sent = false;
    s.on('data', (c) => {
      buf += c;
      const i = buf.indexOf('\r\n\r\n');
      if (i >= 0 && after !== undefined && !sent && buf.startsWith('HTTP/1.1 200')) {
        sent = true;
        s.write(after);
      }
      if (i >= 0 && (after === undefined || !buf.startsWith('HTTP/1.1 200') || buf.length > i + 4)) {
        s.end();
        res({ status: buf.split('\r\n')[0], rest: buf.slice(i + 4) });
      }
    });
    s.on('error', rej);
    s.write(req);
  });
}

test('proxy: túnel para o liberado; 403 para o resto; 405 para HTTP aberto', async () => {
  const echo: Server = createServer((c) => c.on('data', (d) => c.write('eco:' + d)));
  const other: Server = createServer((c) => c.end('não devia chegar'));
  await new Promise<void>((r) => echo.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  const ep = (echo.address() as { port: number }).port;
  const op = (other.address() as { port: number }).port;
  const blocked: string[] = [];
  const p = await startEgressProxy({ host: '127.0.0.1', allow: allowList([`127.0.0.1:${ep}`]), log: (m) => blocked.push(m) });
  try {
    const ok = await raw(p.port, `CONNECT 127.0.0.1:${ep} HTTP/1.1\r\nHost: 127.0.0.1:${ep}\r\n\r\n`, 'oi');
    assert.equal(ok.status, 'HTTP/1.1 200 Connection Established');
    assert.equal(ok.rest, 'eco:oi');
    const no = await raw(p.port, `CONNECT 127.0.0.1:${op} HTTP/1.1\r\nHost: x\r\n\r\n`);
    assert.equal(no.status, 'HTTP/1.1 403 Forbidden');
    assert.match(blocked.join('\n'), new RegExp(`127.0.0.1:${op}`));
    const get = await raw(p.port, `GET http://127.0.0.1:${ep}/ HTTP/1.1\r\nHost: 127.0.0.1:${ep}\r\n\r\n`);
    assert.match(get.status, /^HTTP\/1.1 405/);
    const bad = await raw(p.port, `CONNECT nada HTTP/1.1\r\nHost: x\r\n\r\n`);
    assert.equal(bad.status, 'HTTP/1.1 400 Bad Request');
  } finally {
    p.close();
    echo.close();
    other.close();
  }
});
