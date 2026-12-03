// Detecção de cor, redução de RGB para 256 e 16 cores e geração de SGR.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectColorLevel, hex, paint, rgbTo16, rgbTo256, sgr, type RGB } from '../../src/cli/tui/color';

test('detectColorLevel: truecolor, 256 e 16', () => {
  assert.equal(detectColorLevel({}), 1);
  assert.equal(detectColorLevel({ TERM: 'xterm' }), 1);
  assert.equal(detectColorLevel({ TERM: 'screen' }), 1);
  assert.equal(detectColorLevel({ TERM: 'xterm-256color' }), 2);
  assert.equal(detectColorLevel({ TERM: 'tmux-256color' }), 2);
  assert.equal(detectColorLevel({ TERM: 'xterm-256color', COLORTERM: 'truecolor' }), 3);
  assert.equal(detectColorLevel({ TERM: 'xterm', COLORTERM: '24bit' }), 3);
  assert.equal(detectColorLevel({ TERM: 'xterm-direct' }), 3);
  assert.equal(detectColorLevel({ TERM: 'xterm-256color', COLORTERM: 'yes' }), 2);
});

test('detectColorLevel: NO_COLOR, TERM=dumb e FORCE_COLOR', () => {
  assert.equal(detectColorLevel({ TERM: 'dumb', COLORTERM: 'truecolor' }), 0);
  assert.equal(detectColorLevel({ NO_COLOR: '1', TERM: 'xterm-256color', COLORTERM: 'truecolor' }), 0);
  assert.equal(detectColorLevel({ NO_COLOR: '', TERM: 'xterm-256color' }), 2); // vazio não desliga
  assert.equal(detectColorLevel({ FORCE_COLOR: '0', TERM: 'xterm-256color' }), 0);
  assert.equal(detectColorLevel({ FORCE_COLOR: '3', TERM: 'dumb' }), 3);
  assert.equal(detectColorLevel({ FORCE_COLOR: '2', NO_COLOR: '1' }), 2);
  assert.equal(detectColorLevel({ FORCE_COLOR: '1', TERM: 'xterm-direct' }), 1);
  assert.equal(detectColorLevel({ FORCE_COLOR: 'talvez', TERM: 'xterm-256color' }), 2); // valor desconhecido: ignora
});

// Paleta 256 do xterm, calculada à parte para conferir a conversão.
const CUBE = [0, 95, 135, 175, 215, 255];
const xterm = (n: number): RGB =>
  n >= 232 ? [8 + 10 * (n - 232), 8 + 10 * (n - 232), 8 + 10 * (n - 232)] : [CUBE[Math.floor((n - 16) / 36)], CUBE[Math.floor((n - 16) / 6) % 6], CUBE[(n - 16) % 6]];
const dist = (a: RGB, b: RGB) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

test('rgbTo256: cada cor do cubo e da rampa volta para o próprio índice', () => {
  for (let n = 16; n < 256; n++) assert.equal(rgbTo256(xterm(n)), n, String(n));
  assert.equal(rgbTo256([0, 0, 0]), 16);
  assert.equal(rgbTo256([255, 255, 255]), 231);
  assert.equal(rgbTo256([128, 128, 128]), 244); // muted do monitor
});

test('rgbTo256: igual à busca exaustiva (mais próximo por distância)', () => {
  let seed = 1;
  const next = () => (seed = (seed * 48271) % 2147483647) % 256;
  for (let i = 0; i < 5000; i++) {
    const c: RGB = [next(), next(), next()];
    let best = 16;
    for (let n = 17; n < 256; n++) if (dist(c, xterm(n)) < dist(c, xterm(best))) best = n;
    assert.equal(dist(c, xterm(rgbTo256(c))), dist(c, xterm(best)), JSON.stringify(c));
  }
});

test('rgbTo16: a cor ANSI básica mais próxima', () => {
  assert.equal(rgbTo16([0, 0, 0]), 0);
  assert.equal(rgbTo16([4, 4, 10]), 0);
  assert.equal(rgbTo16([205, 0, 0]), 1);
  assert.equal(rgbTo16([255, 0, 0]), 9);
  assert.equal(rgbTo16([255, 95, 95]), 9);
  assert.equal(rgbTo16([128, 128, 128]), 8);
  assert.equal(rgbTo16([229, 229, 229]), 7);
  assert.equal(rgbTo16([255, 255, 255]), 15);
  assert.equal(rgbTo16([138, 63, 252]), 12);
});

test('sgr e paint em cada nível', () => {
  assert.equal(paint({ fg: [1, 2, 3] }, 3)('x'), '\x1b[38;2;1;2;3mx\x1b[39m');
  assert.equal(paint({ fg: [0, 0, 0] }, 2)('x'), '\x1b[38;5;16mx\x1b[39m');
  assert.equal(paint({ fg: [255, 0, 0] }, 1)('x'), '\x1b[91mx\x1b[39m');
  assert.equal(paint({ bg: [205, 0, 0] }, 1)('x'), '\x1b[41mx\x1b[49m');
  assert.equal(paint({ bg: [255, 255, 255] }, 1)('x'), '\x1b[107mx\x1b[49m');
  assert.equal(paint({ fg: [1, 2, 3], bold: true, underline: true }, 3)('x'), '\x1b[1;4;38;2;1;2;3mx\x1b[22;24;39m');
  assert.equal(paint({ dim: true }, 2)('x'), '\x1b[2mx\x1b[22m');
  assert.equal(sgr({ fg: [300, -5, 127.6] }, 3), '\x1b[38;2;255;0;128m');
  assert.equal(sgr({}, 3), '');
  assert.equal(hex([255, 0, 127.6]), '#ff0080');
});

test('nível 0: sem cor e sem fraco; negrito, sublinhado e inverso ficam', () => {
  assert.equal(paint({ fg: [1, 2, 3], bg: [4, 5, 6] }, 0)('x'), 'x');
  assert.equal(paint({ dim: true }, 0)('x'), 'x');
  assert.equal(paint({ fg: [1, 2, 3], bold: true, dim: true, underline: true, inverse: true }, 0)('x'), '\x1b[1;4;7mx\x1b[22;24;27m');
});
