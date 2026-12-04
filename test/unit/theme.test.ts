// Temas: papéis completos, contraste (24 bits e 256), tabela explícita, estilos e cores do tmux.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rgbOf256, type ColorLevel, type RGB } from '../../src/cli/tui/color';
import { ART_KEYS, getTheme, ROLES, styles, THEMES, themeName, tmuxColors, type Role } from '../../src/cli/tui/theme';

const themes = Object.entries(THEMES);

test('cinco temas, cada um com os 21 papéis e a arte completa', () => {
  assert.deepEqual(Object.keys(THEMES), ['portal', 'aurora', 'nebulosa', 'grafite', 'alto-contraste']);
  assert.equal(ROLES.length, 21);
  assert.equal(ROLES[1], 'surface');
  for (const [name, t] of themes) {
    for (const r of ROLES) {
      assert.equal(t.rgb[r].length, 3, `${name}.${r}`);
      for (const v of t.rgb[r]) assert.ok(Number.isInteger(v) && v >= 0 && v <= 255, `${name}.${r}`);
      assert.ok(Number.isInteger(t.c256[r]) && t.c256[r] >= 16 && t.c256[r] <= 255, `${name}.${r} 256`);
      assert.ok(t.c16[r] >= -1 && t.c16[r] <= 15, `${name}.${r} 16`);
    }
    for (const k of ART_KEYS) assert.ok(t.art[k][0].length === 3 && t.art[k][1] >= 16, `${name}.art.${k}`);
    assert.ok(t.label && t.desc);
  }
});

// Contraste WCAG 2.x.
const lin = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const lum = (c: RGB) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const contrast = (a: RGB, b: RGB) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const TEXT = ROLES.filter((r) => !['bg', 'surface', 'selection', 'border'].includes(r));
const BACKS = ['bg', 'surface', 'selection'] as const;

test('contraste: todo papel de texto com 4,5:1 sobre bg, surface e selection (24 bits e 256)', () => {
  for (const [name, t] of themes) {
    for (const r of TEXT) {
      for (const b of BACKS) {
        const c3 = contrast(t.rgb[r], t.rgb[b]);
        const c2 = contrast(rgbOf256(t.c256[r]), rgbOf256(t.c256[b]));
        assert.ok(c3 >= 4.5, `${name}.${r} sobre ${b}: ${c3.toFixed(2)}`);
        assert.ok(c2 >= 4.5, `${name}.${r} sobre ${b} em 256: ${c2.toFixed(2)}`);
      }
    }
  }
});

test('contraste: borda com 3:1 sobre bg; selo invertido com 4,5:1', () => {
  for (const [name, t] of themes) {
    assert.ok(contrast(t.rgb.border, t.rgb.bg) >= 3, `${name} border`);
    assert.ok(contrast(rgbOf256(t.c256.border), rgbOf256(t.c256.bg)) >= 3, `${name} border 256`);
    for (const r of ['accent', 'warn', 'danger', 'catastrophic', 'ok', 'error'] as Role[])
      assert.ok(contrast(t.rgb.bg, t.rgb[r]) >= 4.5, `${name} selo ${r}`);
  }
});

test('estados distintos em 256 (exceto o grupo cinza e ok/done)', () => {
  const states: Role[] = ['running', 'queued', 'preparing', 'waiting', 'interrupted', 'skipped', 'stopped', 'done', 'error'];
  const group = (r: Role) => (['queued', 'waiting', 'skipped', 'stopped'].includes(r) ? 'cinza' : r);
  for (const [name, t] of themes) {
    for (const a of states)
      for (const b of states)
        if (a < b && group(a) !== group(b)) assert.notEqual(t.c256[a], t.c256[b], `${name}: ${a} e ${b}`);
  }
});

test('portal: índices 256 da seção 2.8', () => {
  const c = THEMES.portal.c256;
  const want: Partial<Record<Role, number>> = {
    bg: 232, surface: 233, selection: 235, fg: 253, muted: 246, accent: 141, accent2: 75, border: 60,
    catastrophic: 204, queued: 246, waiting: 246, preparing: 117, ok: 78, done: 78, error: 203, warn: 221,
    danger: 215, running: 75, stopped: 246, skipped: 246, interrupted: 177,
  };
  for (const [r, n] of Object.entries(want)) assert.equal(c[r as Role], n, r);
  assert.deepEqual(THEMES.portal.rgb.bg, [4, 4, 10]);
  assert.deepEqual(THEMES.portal.art.main[0], [138, 63, 252]); // o roxo de hoje
  assert.deepEqual(THEMES.portal.art.bright[0], [40, 110, 255]); // o azul de hoje
});

test('styles: um estilo por papel em cada nível', () => {
  for (const level of [0, 1, 2, 3] as ColorLevel[])
    for (const [, t] of themes) {
      const st = styles(t, level);
      for (const r of ROLES) assert.ok(st[r]('x').includes('x'), `${r}@${level}`);
    }
  const s3 = styles(THEMES.portal, 3);
  assert.equal(s3.accent('x'), '\x1b[38;2;176;140;255mx\x1b[39m');
  assert.equal(s3.bg('x'), '\x1b[48;2;4;4;10mx\x1b[49m');
  assert.equal(s3.selection('x'), '\x1b[38;2;218;218;218;48;2;38;38;72mx\x1b[39;49m');
  assert.equal(s3.catastrophic('x'), '\x1b[1;38;2;255;95;135mx\x1b[22;39m');
  const s2 = styles(THEMES.aurora, 2);
  assert.equal(s2.error('x'), '\x1b[38;5;210mx\x1b[39m'); // tabela, não rgbTo256 (203)
  assert.equal(s2.surface('x'), '\x1b[48;5;234mx\x1b[49m');
  const s1 = styles(THEMES.portal, 1);
  assert.equal(s1.error('x'), '\x1b[91mx\x1b[39m');
  assert.equal(s1.danger('x'), '\x1b[33mx\x1b[39m');
  assert.equal(s1.fg('x'), 'x');
  assert.equal(s1.bg('x'), 'x');
  assert.equal(s1.surface('x'), '\x1b[7mx\x1b[27m');
  assert.equal(s1.selection('x'), '\x1b[1mx\x1b[22m');
  assert.equal(styles(THEMES.nebulosa, 1).interrupted('x'), '\x1b[96mx\x1b[39m');
});

test('styles sem cor: só atributos (seção 2.8, item 6)', () => {
  const s0 = styles(THEMES.portal, 0);
  for (const r of ['bg', 'fg', 'muted', 'ok', 'running'] as Role[]) assert.equal(s0[r]('x'), 'x', r);
  for (const r of ['accent', 'warn', 'interrupted', 'error', 'danger', 'selection'] as Role[]) assert.equal(s0[r]('x'), '\x1b[1mx\x1b[22m', r);
  assert.equal(s0.surface('x'), '\x1b[7mx\x1b[27m');
  assert.equal(s0.catastrophic('x'), '\x1b[1;7mx\x1b[22;27m');
  for (const r of ROLES) assert.doesNotMatch(s0[r]('x'), /\x1b\[[\d;]*(?:3\d|4\d|9\d|10\d)[;m]/, r);
});

test('tmuxColors: #rrggbb, colourN da tabela, nome ANSI ou default', () => {
  const t3 = tmuxColors(THEMES.portal, 3);
  const t2 = tmuxColors(THEMES.portal, 2);
  const t1 = tmuxColors(THEMES.portal, 1);
  for (const r of ROLES) {
    assert.match(t3[r], /^#[0-9a-f]{6}$/);
    assert.match(t2[r], /^colour\d+$/);
    assert.equal(tmuxColors(THEMES.portal, 0)[r], 'default');
  }
  assert.equal(t3.accent, '#b08cff');
  assert.equal(t2.surface, 'colour233');
  assert.equal(t1.error, 'brightred');
  assert.equal(t1.accent, 'brightmagenta');
  assert.equal(t1.surface, 'default');
  assert.equal(tmuxColors(THEMES['alto-contraste'], 1).border, 'brightwhite');
});

test('getTheme: nome desconhecido (inclusive mono) cai no portal', () => {
  assert.equal(getTheme('aurora'), THEMES.aurora);
  for (const n of [undefined, 'mono', 'nao-existe', 'toString', '__proto__']) assert.equal(getTheme(n), THEMES.portal);
  assert.equal(themeName('mono'), 'portal');
  assert.equal(themeName('alto-contraste'), 'alto-contraste');
});
