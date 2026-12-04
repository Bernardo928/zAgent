// Temas: papéis completos, contraste, cores de hoje, estilos e cores do tmux.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rgbTo256, type ColorLevel, type RGB } from '../../src/cli/tui/color';
import { getTheme, ROLES, styles, THEMES, tmuxColors, type Role } from '../../src/cli/tui/theme';

const themes = Object.entries(THEMES);

test('todo tema tem os 20 papéis, cada um com RGB válido', () => {
  assert.equal(ROLES.length, 20);
  for (const [name, theme] of themes) {
    assert.deepEqual(Object.keys(theme).sort(), [...ROLES].sort(), name);
    for (const r of ROLES) {
      assert.equal(theme[r].length, 3, `${name}.${r}`);
      for (const v of theme[r]) assert.ok(Number.isInteger(v) && v >= 0 && v <= 255, `${name}.${r}`);
    }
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

test('contraste: texto legível sobre o fundo e sobre a seleção', () => {
  const text = ROLES.filter((r) => !['bg', 'border', 'selection'].includes(r));
  for (const [name, t] of themes) {
    assert.ok(contrast(t.fg, t.bg) >= 4.5, `${name}: fg sobre bg`);
    assert.ok(contrast(t.fg, t.selection) >= 3, `${name}: fg sobre selection`);
    for (const r of text) assert.ok(contrast(t[r], t.bg) >= 3, `${name}.${r} sobre bg: ${contrast(t[r], t.bg).toFixed(2)}`);
  }
});

test('portal reproduz as cores de hoje (índices 256 do monitor e do tmux)', () => {
  const p = THEMES.portal;
  const today: Partial<Record<Role, number>> = {
    fg: 253, muted: 244, ok: 78, done: 78, error: 203, warn: 221, danger: 215, running: 75,
    queued: 242, waiting: 242, stopped: 246, skipped: 246, selection: 61, interrupted: 177, catastrophic: 197,
  };
  for (const [r, n] of Object.entries(today)) assert.equal(rgbTo256(p[r as Role]), n, r);
  assert.deepEqual(p.bg, [4, 4, 10]); // intro.ts BG
  assert.deepEqual(p.accent, [138, 63, 252]); // intro.ts PURPLE
  assert.deepEqual(p.accent2, [40, 110, 255]); // intro.ts BLUE
  assert.deepEqual(p.preparing, [110, 180, 255]); // intro.ts SKY
});

test('styles: um estilo por papel em cada nível', () => {
  for (const level of [0, 1, 2, 3] as ColorLevel[]) {
    for (const [, t] of themes) {
      const st = styles(t, level);
      for (const r of ROLES) assert.ok(st[r]('x').includes('x'), `${r}@${level}`);
    }
  }
  const s3 = styles(THEMES.portal, 3);
  assert.equal(s3.accent('x'), '\x1b[38;2;138;63;252mx\x1b[39m');
  assert.equal(s3.bg('x'), '\x1b[48;2;4;4;10mx\x1b[49m');
  assert.equal(s3.selection('x'), '\x1b[38;2;218;218;218;48;2;95;95;175mx\x1b[39;49m');
  assert.equal(s3.catastrophic('x'), '\x1b[1;38;2;255;0;95mx\x1b[22;39m');
  assert.equal(styles(THEMES.portal, 2).running('x'), '\x1b[38;5;75mx\x1b[39m');
  assert.equal(styles(THEMES.portal, 1).error('x'), '\x1b[91mx\x1b[39m');
});

test('styles sem cor: só atributos, e os papéis de alerta continuam distintos', () => {
  const s0 = styles(THEMES.portal, 0);
  assert.equal(s0.accent('x'), 'x');
  assert.equal(s0.bg('x'), 'x');
  assert.equal(s0.muted('x'), 'x');
  assert.equal(s0.selection('x'), '\x1b[7mx\x1b[27m');
  assert.equal(s0.error('x'), '\x1b[1mx\x1b[22m');
  assert.equal(s0.danger('x'), '\x1b[1mx\x1b[22m');
  assert.equal(s0.catastrophic('x'), '\x1b[1;7mx\x1b[22;27m');
  for (const r of ROLES) assert.doesNotMatch(s0[r]('x'), /\x1b\[[\d;]*(?:3\d|4\d|9\d|10\d)[;m]/, r);
});

test('tmuxColors: #rrggbb, colourN, nome ANSI ou default', () => {
  const t3 = tmuxColors(THEMES.portal, 3);
  const t2 = tmuxColors(THEMES.portal, 2);
  const t1 = tmuxColors(THEMES.portal, 1);
  const t0 = tmuxColors(THEMES.portal, 0);
  for (const r of ROLES) {
    assert.match(t3[r], /^#[0-9a-f]{6}$/);
    assert.match(t2[r], /^colour(1[6-9]|[2-9]\d|1\d\d|2[0-4]\d|25[0-5])$/);
    assert.match(t1[r], /^(bright)?(black|red|green|yellow|blue|magenta|cyan|white)$/);
    assert.equal(t0[r], 'default');
  }
  assert.equal(t3.accent, '#8a3ffc');
  assert.equal(t2.running, 'colour75');
  assert.equal(t2.danger, 'colour215'); // a borda ativa de hoje
  assert.equal(t1.error, 'brightred');
});

test('getTheme: nome desconhecido cai no portal', () => {
  assert.equal(getTheme('mono'), THEMES.mono);
  assert.equal(getTheme('portal'), THEMES.portal);
  assert.equal(getTheme(), THEMES.portal);
  assert.equal(getTheme('nao-existe'), THEMES.portal);
  assert.equal(getTheme('toString'), THEMES.portal);
  assert.equal(getTheme('__proto__'), THEMES.portal);
});
