// Texto dos agentes antes de ir para a tela, e nome curto das ferramentas no monitor.
// O filtro em si (sanitize) tem os testes dele em sanitize.test.ts; aqui só o ponto único do zAgent.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolTag } from '../../src/cli/monitor';
import { cleanForTerminal } from '../../src/core/util/text';

test('cleanForTerminal tira escapes, controles e bidi; mantém texto, acentos e quebras de linha', () => {
  assert.equal(cleanForTerminal('olá mundo\nção ✓ 漢字'), 'olá mundo\nção ✓ 漢字');
  assert.equal(cleanForTerminal('a\tb'), 'a b'); // tab tem largura incerta no terminal
  assert.equal(cleanForTerminal('a\x1b[2J\x1b[31mb\x1b[0m'), 'ab'); // limpar tela e cor
  assert.equal(cleanForTerminal('a\x1b]0;título falso\x07b'), 'ab'); // título da janela
  assert.equal(cleanForTerminal('a\x1b]52;c;ZWNobyBvaQ==\x1b\\b'), 'ab'); // área de transferência (OSC 52)
  assert.equal(cleanForTerminal('a\x1bcb'), 'ab'); // reset do terminal
  assert.equal(cleanForTerminal('a\x9b2Jb\x07\x00'), 'ab'); // CSI de 8 bits e controles
  assert.equal(cleanForTerminal('seguro\rrm -rf ~'), 'seguro\nrm -rf ~'); // \r não esconde o começo da linha
  assert.equal(cleanForTerminal('rm -rf ‮/ ⁦x'), 'rm -rf / x'); // bidi
});

test('toolTag: nome curto de cada ferramenta, sem cortar o começo', () => {
  assert.equal(toolTag('MultiEdit'), '  Edit');
  assert.equal(toolTag('Bash'), '  Bash');
  assert.equal(toolTag('mcp__zagent__board_post'), '   MCP');
  assert.equal(toolTag('FerramentaNova'), 'Ferram');
  assert.equal(toolTag('ツール'), 'ツール'); // 3 caracteres largos = 6 colunas
  assert.equal(toolTag(undefined), '      ');
});
