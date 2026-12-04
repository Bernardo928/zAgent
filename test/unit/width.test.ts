// Largura por grapheme: CJK, emoji (ZWJ, bandeiras, VS16), combinantes e controles.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { padEnd, truncate, width, wrap } from '../../src/core/util/width';

const FAMILY = '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}'; // família (ZWJ)
const RAINBOW = '\u{1F3F3}\u{FE0F}\u{200D}\u{1F308}'; // bandeira arco-íris (VS16 + ZWJ)
const BR = '\u{1F1E7}\u{1F1F7}';
const PT = '\u{1F1F5}\u{1F1F9}';
const SCOTLAND = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';
const LONE = /\p{Cs}/u; // surrogate solto

test('ASCII e vazio', () => {
  assert.equal(width(''), 0);
  assert.equal(width('abc'), 3);
  assert.equal(width('MultiEdit'), 9);
});

test('CJK, Hangul, kana e fullwidth valem 2; halfwidth vale 1', () => {
  assert.equal(width('漢字'), 4);
  assert.equal(width('한국어'), 6);
  assert.equal(width('こんにちは'), 10);
  assert.equal(width('ＡＢ'), 4);
  assert.equal(width('ｱｲ'), 2);
  assert.equal(width('\u{3000}'), 2); // espaço ideográfico
  assert.equal(width('a漢b'), 4);
  assert.equal(width('\u{20B9F}'), 2); // CJK no plano 2 (par substituto)
});

test('combinantes e zero-width valem 0', () => {
  assert.equal(width('e\u{301}'), 1);
  assert.equal(width('a\u{300}\u{301}\u{302}'), 1);
  assert.equal(width('\u{1112}\u{1161}\u{11AB}'), 2); // jamo L+V+T = um bloco 한
  assert.equal(width('\u{200B}'), 0);
  assert.equal(width('a\u{200B}b'), 2);
  assert.equal(width('\u{FEFF}\u{200D}\u{200E}'), 0);
  assert.equal(width('\u{AD}'), 1); // hífen suave: os terminais desenham
});

test('emoji valem 2: ZWJ, bandeiras, VS16, tom de pele, tags', () => {
  assert.equal(width('😀'), 2);
  assert.equal(width('👍🏽'), 2);
  assert.equal(width(FAMILY), 2);
  assert.equal(width(RAINBOW), 2);
  assert.equal(width('\u{2764}\u{FE0F}'), 2); // coração com VS16
  assert.equal(width('\u{2764}\u{200D}\u{1F525}'), 2); // coração em chamas, ZWJ sem VS16
  assert.equal(width('\u{A9}\u{FE0F}'), 2); // copyright com VS16
  assert.equal(width('1\u{FE0F}\u{20E3}'), 2); // keycap
  assert.equal(width('\u{270C}\u{1F3FD}'), 2); // ✌🏽: base de texto + tom de pele
  assert.equal(width(BR), 2);
  assert.equal(width(BR + PT), 4);
  assert.equal(width(SCOTLAND), 2);
  assert.equal(width(`${FAMILY} ${BR}!`), 6);
});

test('símbolos de texto continuam 1', () => {
  assert.equal(width('\u{2764}'), 1); // ❤ sem VS16
  assert.equal(width('\u{A9}'), 1); // ©
  assert.equal(width('\u{1F1E7}'), 1); // indicador regional solto
  for (const s of ['✦', '●', '…', '─', '│', '▌', '⎇', '→', 'ç', 'ã']) assert.equal(width(s), 1, s);
});

test('controles valem 0 e CSI não conta', () => {
  assert.equal(width('\x07'), 0);
  assert.equal(width('\t'), 0);
  assert.equal(width('a\x00b\x7f\x85'), 2);
  assert.equal(width('\x1b[31mabc\x1b[0m'), 3);
  assert.equal(width('\x1b[1;38;2;1;2;3m漢\x1b[22;39m'), 2);
});

test('truncate corta por grapheme e põe reticências', () => {
  assert.equal(truncate('abcdef', 4), 'abc…');
  assert.equal(truncate('abc', 3), 'abc');
  assert.equal(truncate('abcdef', 4, '...'), 'a...');
  assert.equal(truncate('abcdef', 2, '...'), 'ab'); // reticências não cabem: corte seco
  assert.equal(truncate('abcdef', 0), '');
  assert.equal(truncate('漢字漢字', 5), '漢字…');
  assert.equal(truncate('漢字漢字', 4), '漢…');
  assert.equal(truncate('a漢b', 3), 'a…');
  assert.equal(truncate('😀😀😀', 3), '😀…');
  assert.equal(truncate(FAMILY + FAMILY, 3), FAMILY + '…');
  assert.equal(truncate(BR + PT, 3), BR + '…');
  assert.equal(truncate('e\u{301}e\u{301}e\u{301}', 2), 'e\u{301}…');
  assert.equal(truncate('MultiEdit', 6), 'Multi…');
});

test('truncate preserva as sequências CSI, inclusive as que fecham o estilo', () => {
  assert.equal(truncate('\x1b[1mabcdef\x1b[22m', 4), '\x1b[1mabc…\x1b[22m');
  assert.equal(truncate('\x1b[31mab\x1b[0m\x1b[32mcd\x1b[0m', 3), '\x1b[31mab\x1b[0m\x1b[32m…\x1b[0m');
});

test('padEnd completa pela largura real', () => {
  assert.equal(padEnd('漢', 4), '漢  ');
  assert.equal(padEnd('😀', 3), '😀 ');
  assert.equal(padEnd('abc', 2), 'abc');
  assert.equal(padEnd('\x1b[31mab\x1b[0m', 4), '\x1b[31mab\x1b[0m  ');
});

test('wrap quebra nas palavras, nos \\n e entre graphemes', () => {
  assert.deepEqual(wrap('um dois tres quatro', 9), ['um dois', 'tres', 'quatro']);
  assert.deepEqual(wrap('a\nb', 5), ['a', 'b']);
  assert.deepEqual(wrap('', 5), ['']);
  assert.deepEqual(wrap('ab cd', 2), ['ab', 'cd']);
  assert.deepEqual(wrap('  ab', 10), ['  ab']);
  assert.deepEqual(wrap('      ab', 3), ['ab']); // recuo maior que a linha não vira linha vazia
  assert.deepEqual(wrap('  abcdef', 4), ['abcd', 'ef']);
  assert.deepEqual(wrap('ab      cd', 3), ['ab', 'cd']);
  assert.deepEqual(wrap('abc   ', 3), ['abc']);
  assert.deepEqual(wrap('abc \x1b[0m', 3), ['abc\x1b[0m']); // CSI sozinho no fim fecha a linha de cima
  assert.deepEqual(wrap('abc \x1b[0m de', 3), ['abc', '\x1b[0mde']);
  assert.deepEqual(wrap('abcdefghij', 4), ['abcd', 'efgh', 'ij']);
  assert.deepEqual(wrap('漢字漢字漢字', 5), ['漢字', '漢字', '漢字']);
  assert.deepEqual(wrap('😀😀😀', 3), ['😀', '😀', '😀']);
  assert.deepEqual(wrap(`${FAMILY}${FAMILY}`, 3), [FAMILY, FAMILY]);
  assert.deepEqual(wrap('漢', 1), ['漢']); // mais largo que a linha: fica sozinho
  assert.deepEqual(wrap('\x1b[1mab cd\x1b[22m', 2), ['\x1b[1mab', 'cd\x1b[22m']);
});

// Gerador determinístico (mulberry32) para os testes de propriedade.
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const PIECES = ['a', 'b', ' ', ' ', '漢', '字', 'ｱ', 'e\u{301}', '😀', '👍🏽', FAMILY, RAINBOW, BR, '\u{2764}\u{FE0F}', '\u{200B}', '\u{20B9F}', '…', '\x1b[31m', '\x1b[0m'];
const randomText = (next: () => number, n: number) => Array.from({ length: n }, () => PIECES[Math.floor(next() * PIECES.length)]).join('');

test('propriedade: truncate cabe, não deixa surrogate solto e mantém o começo', () => {
  const next = rng(7);
  for (let i = 0; i < 2000; i++) {
    const s = randomText(next, Math.floor(next() * 20));
    const cols = Math.floor(next() * 14);
    const t = truncate(s, cols);
    assert.ok(width(t) <= cols, JSON.stringify({ s, cols, t }));
    assert.doesNotMatch(t, LONE);
    const plain = (x: string) => x.replace(/\x1b\[[\d;]*m/g, '');
    if (t !== s) assert.ok(plain(s).startsWith(plain(t).replace(/…$/, '')), JSON.stringify({ s, t }));
  }
});

test('propriedade: wrap respeita a largura, não perde conteúdo e não cria linha em branco', () => {
  const next = rng(11);
  for (let i = 0; i < 2000; i++) {
    const s = randomText(next, Math.floor(next() * 30));
    const cols = 2 + Math.floor(next() * 12); // o maior grapheme tem 2 colunas
    const lines = wrap(s, cols);
    const ctx = JSON.stringify({ s, cols, lines });
    for (const l of lines) {
      assert.ok(width(l) <= cols, ctx);
      assert.doesNotMatch(l, LONE);
      if (lines.length > 1) assert.ok(width(l) > 0, ctx);
    }
    for (const l of lines.slice(1)) assert.doesNotMatch(l.replace(/\x1b\[[\d;]*m/g, ''), /^ /, ctx);
    assert.equal(lines.join('').replace(/ /g, ''), s.replace(/ /g, ''));
  }
});
