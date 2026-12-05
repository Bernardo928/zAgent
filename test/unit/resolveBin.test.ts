// Descoberta dos executáveis das CLIs.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveBin } from '../../src/core/backends/resolveBin';

test('o override vence a busca', () => {
  assert.equal(resolveBin('claude', '/opt/x/claude'), '/opt/x/claude');
});

test('nomes que não são de executável nunca chegam ao shell', () => {
  const marker = join(mkdtempSync(join(tmpdir(), 'zagent-bin-')), 'injetado');
  const evil = `nao-existe-zagent; touch ${marker}`;
  assert.equal(resolveBin(evil), evil);
  assert.equal(existsSync(marker), false, 'o shell rodou o comando embutido no nome');
});

test('acha um executável do PATH', () => {
  assert.match(resolveBin('node'), /node(\.exe)?$/);
});
