// Pastas e arquivos com token, e comparação de tokens.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { secureDir, tokenEquals, writeSecret } from '../../src/core/util/secret';

const tmp = () => mkdtempSync(join(tmpdir(), 'zagent-secret-'));
const mode = (p: string) => statSync(p).mode & 0o777;
const posix = process.platform !== 'win32';

test('secureDir cria em 0700 e corrige uma pasta aberta demais', { skip: !posix }, () => {
  const novo = join(tmp(), 'a', 'run');
  secureDir(novo);
  assert.equal(mode(novo), 0o700);
  const aberta = join(tmp(), 'run');
  mkdirSync(aberta, { mode: 0o755 });
  chmodSync(aberta, 0o755);
  secureDir(aberta);
  assert.equal(mode(aberta), 0o700);
});

test('secureDir recusa um link no lugar da pasta', { skip: !posix }, () => {
  const base = tmp();
  mkdirSync(join(base, 'outra'));
  symlinkSync(join(base, 'outra'), join(base, 'run'));
  assert.throws(() => secureDir(join(base, 'run')), /não é uma pasta/);
});

test('writeSecret grava em 0600 e não escreve através de um link', { skip: !posix }, () => {
  const base = tmp();
  const alvo = join(base, 'alvo.txt');
  writeFileSync(alvo, 'original');
  symlinkSync(alvo, join(base, 'mcp.json'));
  writeSecret(join(base, 'mcp.json'), 'token');
  assert.equal(readFileSync(alvo, 'utf8'), 'original');
  assert.equal(readFileSync(join(base, 'mcp.json'), 'utf8'), 'token');
  assert.equal(mode(join(base, 'mcp.json')), 0o600);
  writeSecret(join(base, 'mcp.json'), 'novo');
  assert.equal(readFileSync(join(base, 'mcp.json'), 'utf8'), 'novo');
});

test('tokenEquals', () => {
  assert.equal(tokenEquals('abc', 'abc'), true);
  assert.equal(tokenEquals('abc', 'abd'), false);
  assert.equal(tokenEquals('abc', 'abcd'), false);
  assert.equal(tokenEquals('', 'x'), false);
});
