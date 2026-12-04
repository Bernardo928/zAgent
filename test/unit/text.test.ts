// Texto dos agentes antes de ir para a tela, e nome curto das ferramentas no monitor.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolTag } from '../../src/cli/monitor';
import { cleanForTerminal } from '../../src/core/util/text';

test('cleanForTerminal tira escapes, controles e bidi; mantém texto, acentos, \\n e tab', () => {
  assert.equal(cleanForTerminal('olá\tmundo\nção ✓'), 'olá\tmundo\nção ✓');
  assert.equal(cleanForTerminal('a\x1b[2J\x1b[31mb\x1b[0m'), 'ab'); // limpar tela e cor
  assert.equal(cleanForTerminal('a\x1b]0;título falso\x07b'), 'ab'); // título da janela
  assert.equal(cleanForTerminal('a\x1b]52;c;ZWNobyBvaQ==\x1b\\b'), 'ab'); // área de transferência (OSC 52)
  assert.equal(cleanForTerminal('a\x1bcb'), 'ab'); // reset do terminal
  assert.equal(cleanForTerminal('a\x9b2Jb\x07\x00\r'), 'a2Jb'); // CSI de 8 bits e controles
  assert.equal(cleanForTerminal('rm -rf ‮/ ⁦x'), 'rm -rf / x'); // bidi
});

test('toolTag: nome curto de cada ferramenta, sem cortar o começo', () => {
  assert.equal(toolTag('MultiEdit'), '  Edit');
  assert.equal(toolTag('Bash'), '  Bash');
  assert.equal(toolTag('mcp__zagent__board_post'), '   MCP');
  assert.equal(toolTag('FerramentaNova'), 'Ferram');
  assert.equal(toolTag(undefined), '      ');
});
