// Nome de pasta (vem do projeto, não confiável) antes de ir para o tmux.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tabLabel, tmuxText } from '../../src/cli/tmux';

test('tmuxText tira escapes e quebras e escapa #', () => {
  assert.equal(tmuxText('proj#{pane_pid}'), 'proj##{pane_pid}');
  assert.equal(tmuxText('a\x1b]0;título\x07b\nc'), 'ab c');
  assert.equal(tmuxText('#(rm -rf ~)'), '##(rm -rf ~)');
  assert.equal(tmuxText('\x1b[2J'), '?');
});

test('tabLabel corta em 8 colunas e numera repetidos', () => {
  const taken = new Set<string>();
  assert.equal(tabLabel('api-pagamentos', taken), 'api-pag…');
  assert.equal(tabLabel('app', taken), 'app');
  assert.equal(tabLabel('app', taken), 'app·2');
});
