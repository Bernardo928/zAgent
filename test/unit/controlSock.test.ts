// Caminho do socket de controle: curto fica em runDir; longo vai para uma pasta 0700 em tmpdir; sem saída, erro claro.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { controlSocketPath, SOCK_MAX } from '../../src/core/hub/control';

const posix = process.platform !== 'win32';

test('caminho curto: fica no runDir', { skip: !posix }, () => {
  const run = mkdtempSync(join(tmpdir(), 'zs-'));
  try {
    assert.equal(controlSocketPath(run, 'abc'), join(run, 'hub-abc.sock'));
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test('caminho longo: pasta curta 0700 em tmpdir, e o socket abre', { skip: !posix }, async () => {
  const base = mkdtempSync(join(tmpdir(), 'zs-'));
  const run = join(base, 'x'.repeat(120), 'run');
  mkdirSync(run, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), 'zt-'));
  try {
    const p = controlSocketPath(run, 'abcdef0123456789', tmp);
    assert.ok(Buffer.byteLength(p) <= SOCK_MAX, p);
    assert.ok(p.startsWith(tmp + '/zagent-'));
    assert.equal(statSync(join(p, '..')).mode & 0o777, 0o700);
    assert.equal(controlSocketPath(run, 'abcdef0123456789', tmp), p); // mesmo runDir, mesma pasta
    const srv = createServer();
    await new Promise<void>((res, rej) => (srv.once('error', rej), srv.listen(p, () => res())));
    srv.close();
  } finally {
    rmSync(base, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('pasta curta trocada por link: recusa', { skip: !posix }, () => {
  const base = mkdtempSync(join(tmpdir(), 'zs-'));
  const run = join(base, 'y'.repeat(120));
  const tmp = mkdtempSync(join(tmpdir(), 'zt-'));
  try {
    const p = controlSocketPath(run, 'id', tmp);
    const dir = join(p, '..');
    rmSync(dir, { recursive: true });
    symlinkSync(base, dir);
    assert.throws(() => controlSocketPath(run, 'id', tmp), /não é uma pasta/);
  } finally {
    rmSync(base, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('nem a pasta curta cabe: erro que diz a causa', { skip: !posix }, () => {
  assert.throws(() => controlSocketPath('/r/' + 'z'.repeat(150), 'id', '/t/' + 'w'.repeat(120)), /passa de 100 bytes .*ZAGENT_HOME/);
});
