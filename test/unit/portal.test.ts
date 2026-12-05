// Portal: teclas com entrada simulada, desenho em 60 e 110 colunas e modo linha.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { width } from '../../src/core/util/width';
import { runIntro } from '../../src/cli/intro';
import { ENTER_GUARD_MS, INTRO_MS, MOVE_MS, newPortal, portalKey, renderPortal } from '../../src/cli/intro/portal';
import { stripAnsi } from '../../src/cli/tui/screen';
import { getTheme } from '../../src/cli/tui/theme';

const both = { claude: true, opencode: true };
const T0 = 1_000_000;

test('qualquer tecla na abertura mostra o menu na hora; enter fica ignorado por 150 ms', () => {
  const m = newPortal({ available: both, defaultAgent: 'claude' }, T0);
  assert.equal(m.view, 'anim');
  assert.deepEqual(portalKey(m, 'enter', T0 + 100), { type: 'none' });
  assert.equal(m.view, 'menu');
  assert.equal(m.slide, false);
  assert.deepEqual(portalKey(m, 'enter', T0 + 100 + ENTER_GUARD_MS - 1), { type: 'none' });
  // setas já funcionam
  portalKey(m, 'down', T0 + 120);
  portalKey(m, 'up', T0 + 130);
  assert.deepEqual(portalKey(m, 'enter', T0 + 100 + ENTER_GUARD_MS), { type: 'open', agent: 'claude' });
});

test('esc na abertura só mostra o menu; q e Ctrl+C saem', () => {
  const m = newPortal({ available: both }, T0);
  assert.deepEqual(portalKey(m, 'esc', T0 + 10), { type: 'none' });
  assert.equal(m.view, 'menu');
  assert.deepEqual(portalKey(newPortal({ available: both }, T0), 'q', T0 + 10), { type: 'quit' });
  assert.deepEqual(portalKey(newPortal({ available: both }, T0), 'ctrl-c', T0 + 10), { type: 'quit' });
  assert.deepEqual(portalKey(m, 'esc', T0 + 500), { type: 'quit' });
});

test('animação que termina sozinha: menu com deslize, enter quando para', () => {
  const m = newPortal({ available: both, defaultAgent: 'opencode' }, T0);
  const end = T0 + INTRO_MS;
  assert.deepEqual(portalKey(m, 'enter', end + MOVE_MS - 1), { type: 'none' });
  assert.equal(m.slide, true);
  assert.deepEqual(portalKey(m, 'enter', end + MOVE_MS), { type: 'open', agent: 'opencode' });
});

test('setas pulam a linha vazia; Configurações devolve settings', () => {
  const m = newPortal({ available: both, skipAnimation: true }, T0);
  portalKey(m, 'down', T0);
  portalKey(m, 'down', T0); // pula a linha vazia
  assert.equal(m.items[m.sel].kind, 'theme');
  portalKey(m, 'j', T0);
  assert.deepEqual(portalKey(m, 'enter', T0), { type: 'settings' });
  portalKey(m, 'down', T0); // dá a volta
  assert.equal(m.sel, 0);
});

test('agente não instalado: primeiro enter avisa, o segundo abre; mover apaga o aviso', () => {
  const m = newPortal({ available: { claude: true, opencode: false }, defaultAgent: 'claude', skipAnimation: true }, T0);
  portalKey(m, 'down', T0);
  assert.deepEqual(portalKey(m, 'enter', T0), { type: 'none' });
  assert.equal(m.warned, 'opencode');
  const txt = renderPortal(m, { theme: getTheme(), level: 3 }, 60, 26, T0).map(stripAnsi).join('\n');
  assert.match(txt, /Não achei o OpenCode\. Instale com:/);
  assert.match(txt, /npm install -g opencode-ai/);
  assert.match(txt, /Enter de novo tenta abrir mesmo assim\./);
  assert.match(txt, /❯ OpenCode {21}não instalado/);
  assert.deepEqual(portalKey(m, 'enter', T0), { type: 'open', agent: 'opencode' });
  portalKey(m, 'up', T0);
  assert.equal(m.warned, null);
});

test('Cor do portal: prévia ao vivo, enter grava, esc restaura', () => {
  const m = newPortal({ available: both, skipAnimation: true, theme: 'portal' }, T0);
  m.sel = m.items.findIndex((i) => i.kind === 'theme');
  portalKey(m, 'enter', T0);
  assert.equal(m.view, 'themes');
  portalKey(m, 'down', T0);
  const shot = renderPortal(m, { theme: getTheme(), level: 3 }, 60, 30, T0).join('');
  assert.match(shot, /38;2;94;230;200/); // accent do Aurora na prévia
  portalKey(m, 'esc', T0);
  assert.equal(m.theme, 'portal');
  m.sel = m.items.findIndex((i) => i.kind === 'theme');
  portalKey(m, 'enter', T0);
  portalKey(m, 'down', T0);
  portalKey(m, 'down', T0);
  assert.deepEqual(portalKey(m, 'enter', T0), { type: 'theme', theme: 'nebulosa' });
  const txt = renderPortal(m, { theme: getTheme(), level: 3 }, 60, 24, T0).map(stripAnsi).join('\n');
  assert.match(txt, /❯ Cor do portal +Nebulosa {8}$/m);
});

test('desenho: largura exata em 40, 46, 60, 110 e 200 colunas, em todos os níveis', () => {
  for (const level of [0, 1, 2, 3] as const)
    for (const [W, H] of [[40, 12], [46, 18], [60, 24], [110, 25], [200, 40]]) {
      const m = newPortal({ available: { claude: true, opencode: false }, defaultAgent: 'claude' }, T0);
      for (const now of [T0 + 500, T0 + INTRO_MS + 100, T0 + 5000]) {
        const rows = renderPortal(m, { theme: getTheme(), level }, W, H, now);
        assert.equal(rows.length, H);
        for (const r of rows) assert.equal(width(stripAnsi(r)), W, `${W}x${H}@${level}`);
      }
      m.view = 'themes';
      for (const r of renderPortal(m, { theme: getTheme(), level }, W, H, T0 + 5000)) assert.equal(width(stripAnsi(r)), W);
    }
});

test('menu em 60 colunas igual ao desenho da seção 3.2', () => {
  const m = newPortal({ available: both, defaultAgent: 'claude', skipAnimation: true }, T0);
  const rows = renderPortal(m, { theme: getTheme(), level: 0 }, 60, 23, T0).map(stripAnsi);
  const menu = rows.slice(-10);
  assert.deepEqual(menu, [
    ' '.repeat(60),
    '                     Qual agente abrir?                     ',
    ' '.repeat(60),
    '        ❯ Claude Code                         padrão        ',
    '          OpenCode                                          ',
    ' '.repeat(60),
    '          Cor do portal                       Portal        ',
    '          Configurações                                     ',
    ' '.repeat(60),
    '             ↑↓ escolher   enter abrir   q sair             ',
  ]);
});

test('Cor do portal em 110 colunas: lista e prévia lado a lado', () => {
  const m = newPortal({ available: both, skipAnimation: true }, T0);
  m.view = 'themes';
  m.themeSel = 1;
  const txt = renderPortal(m, { theme: getTheme(), level: 0 }, 110, 25, T0).map(stripAnsi);
  assert.ok(txt.some((l) => l.includes('    ❯ Aurora          verde-água e violeta        │ z  Agentes  zagent ▸1 !1  site')), txt.join('\n'));
  assert.ok(txt.some((l) => l.includes('┌ Prévia ─')));
});

test('modo linha (TERM=dumb): lista numerada, enter sozinho abre o 1, Configurações avisa', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let printed = '';
  output.on('data', (d) => (printed += d));
  const p = runIntro({ available: { claude: true, opencode: false }, initial: 'claude', env: { TERM: 'dumb' }, input: input as never, output: output as never });
  input.write('3\n');
  input.write('\n');
  assert.equal(await p, 'claude');
  assert.match(printed, /zAgent\nQual agente abrir\?\n  1\. Claude Code \(padrão\)\n  2\. OpenCode \(não instalado\)\n  3\. Configurações \(precisa de um terminal completo\)\nNúmero e enter \(enter sozinho = 1, q sai\): /);
  assert.match(printed, /As configurações precisam de um terminal completo\. Edite ~\/\.zagent\/settings\.json\./);
  const in2 = new PassThrough();
  const p2 = runIntro({ available: both, initial: 'opencode', env: { TERM: 'dumb' }, input: in2 as never, output: new PassThrough() as never });
  in2.write('q\n');
  assert.equal(await p2, null);
});
