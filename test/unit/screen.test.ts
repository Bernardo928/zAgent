// Base de tela e peças: largura exata, corte com reticências, modo ASCII, campo e confirmações.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { width } from '../../src/core/util/width';
import { ctxOf, detectAscii, keyOf, line, renderLine, seg, spread, stripAnsi } from '../../src/cli/tui/screen';
import { Confirm, fmtCost, fmtInt, fmtTime, fmtTok, keyBar, TextField, titleBar } from '../../src/cli/tui/widgets';

test('renderLine: largura exata em todos os níveis, com corte e emoji/CJK', () => {
  for (const level of [0, 1, 2, 3] as const) {
    const ctx = ctxOf('aurora', level);
    for (const W of [10, 46, 60, 110]) {
      const l = line([seg('❯ ', 'accent'), seg('漢字テスト e 👍 um texto bem comprido que não cabe '.repeat(3)), seg('fim', 'muted')], 'selection');
      const out = stripAnsi(renderLine(ctx, l, W));
      assert.equal(width(out), W);
      assert.ok(out.trimEnd().endsWith('…'));
    }
  }
});

test('spread e barras: direita alinhada, margem de 1 coluna', () => {
  const ctx = ctxOf('portal', 0);
  assert.equal(stripAnsi(renderLine(ctx, spread([seg('a')], [seg('b')], 5), 5)), 'a   b');
  assert.equal(stripAnsi(renderLine(ctx, titleBar([seg('Quadro')], [seg('! 2')], 20), 20)), ' Quadro         ! 2 ');
  const kb = keyBar([['a', 'aprovar (2)'], ['s', 'parar'], ['d', 'diff'], ['enter', 'abrir'], ['n', 'novo']], 46);
  assert.equal(stripAnsi(renderLine(ctx, kb, 46)), ' a aprovar (2)  s parar  d diff       ? ajuda ');
  assert.equal(stripAnsi(renderLine(ctx, keyBar([], 20, { flash: '✓ feito.' }), 20)), ' ✓ feito.           ');
});

test('modo ASCII: mesma largura, símbolos trocados', () => {
  const ctx = ctxOf('portal', 0, true);
  assert.equal(stripAnsi(renderLine(ctx, line([seg('❯ ▸ api │ ✓ …')]), 13)), '> * api | v ~');
  assert.equal(detectAscii({ TERM: 'dumb' }), true);
  assert.equal(detectAscii({ LANG: 'C' }), true);
  assert.equal(detectAscii({ LANG: 'pt_BR.UTF-8' }), false);
  assert.equal(detectAscii({}), false);
});

test('formatos brasileiros', () => {
  assert.equal(fmtCost(0.371), 'US$ 0,37');
  assert.equal(fmtTok(1234), '1,2k tok');
  assert.equal(fmtTok(12), '12 tok');
  assert.equal(fmtInt(31204), '31.204');
  assert.equal(fmtTime(134_000), '2:14');
});

test('TextField: escreve, move, apaga, cola com quebra de linha', () => {
  const f = new TextField();
  for (const k of ['a', 'b', 'c', 'left', 'X', 'home', '>', 'end', 'backspace']) f.key(k);
  assert.equal(f.value, '>abX');
  f.key('linha1\nlinha2');
  assert.equal(f.value, '>abXlinha1 linha2');
  f.key('ctrl-u');
  assert.equal(f.value, '');
  assert.equal(f.key('enter'), 'enter');
  assert.equal(f.key('ctrl-c'), 'esc');
  const long = new TextField('x'.repeat(100));
  assert.equal(width(stripAnsi(renderLine(ctxOf('portal', 0), long.render(30), 30))), 30);
});

test('Confirm: níveis 1, 2 e 3, com 300 ms de trava', () => {
  const t0 = 1000;
  assert.equal(new Confirm(1, '', t0).key('enter', t0), 'yes');
  const c2 = new Confirm(2, '', t0);
  assert.equal(c2.key('s', t0 + 100), null);
  assert.equal(c2.key('enter', t0 + 400), null);
  assert.equal(c2.hint, 'Tecle s para confirmar ou n para cancelar.');
  assert.equal(c2.key('y', t0 + 400), 'yes');
  assert.equal(new Confirm(2, '', t0).key('n', t0 + 400), 'no');
  assert.equal(new Confirm(2, '', t0).key('esc', t0), 'no');
  const c3 = new Confirm(3, 'aprovar', t0);
  for (const k of ['a', 'p', 'r']) c3.key(k, t0 + 400);
  assert.equal(c3.key('enter', t0 + 400), null);
  assert.equal(c3.hint, 'Digite aprovar para confirmar.');
  for (const k of ['o', 'V', 'A', 'R', ' ']) c3.key(k, t0 + 400);
  assert.equal(c3.key('enter', t0 + 400), 'yes');
});

test('keyOf normaliza as teclas do readline', () => {
  assert.equal(keyOf('\r', { name: 'return' }), 'enter');
  assert.equal(keyOf(undefined, { name: 'escape' }), 'esc');
  assert.equal(keyOf('\x03', { name: 'c', ctrl: true }), 'ctrl-c');
  assert.equal(keyOf(undefined, { name: 'tab', shift: true }), 'shift-tab');
  assert.equal(keyOf('M', { name: 'm', shift: true }), 'M');
  assert.equal(keyOf(' ', { name: 'space' }), 'space');
  assert.equal(keyOf('[', {}), '[');
});
