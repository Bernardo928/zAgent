// Resumo de uma linha para cada chamada de ferramenta (mostrado nos cards).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeTool } from '../../src/core/orchestrator/orchestrator';

test('Bash mostra o comando numa linha só', () => {
  assert.equal(summarizeTool('Bash', { command: 'npm   test\n  -- --watch' }), 'npm test -- --watch');
});

test('arquivos mostram só as duas últimas partes do caminho', () => {
  assert.equal(summarizeTool('Edit', { file_path: '/home/u/proj/src/app.ts' }), 'src/app.ts');
  assert.equal(summarizeTool('Read', { filePath: 'C:\\proj\\src\\main.ts' }), 'src/main.ts');
  assert.equal(summarizeTool('NotebookEdit', { notebook_path: '/a/b/c.ipynb' }), 'b/c.ipynb');
});

test('texto longo é cortado com reticências', () => {
  const s = summarizeTool('Grep', { pattern: 'x'.repeat(300) });
  assert.equal(s.length, 100);
  assert.ok(s.endsWith('…'));
});

test('ferramentas sem resumo próprio mostram a entrada em JSON', () => {
  assert.equal(summarizeTool('TodoWrite', { todos: [] }), 'atualizou a lista de tarefas');
  assert.equal(summarizeTool('mcp__zagent__board_post', { to: 'todos' }), '{"to":"todos"}');
});
