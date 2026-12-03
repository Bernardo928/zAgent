// Testes da guarda de comandos: exibição, tokenizador, desembrulho e classificação.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { showCommand } from '../../src/core/guard/display';

describe('display: showCommand', () => {
  it('deixa texto comum intacto', () => {
    assert.equal(showCommand('git status && ls -la'), 'git status && ls -la');
  });

  it('expõe override bidi (U+202E)', () => {
    assert.equal(showCommand('echo ‮abc'), 'echo ⟨U+202E⟩abc');
  });

  it('expõe largura zero, isolates, BOM e marca árabe', () => {
    assert.equal(
      showCommand('a​b⁦c⁩d﻿e؜f'),
      'a⟨U+200B⟩b⟨U+2066⟩c⟨U+2069⟩d⟨U+FEFF⟩e⟨U+061C⟩f',
    );
  });

  it('expõe C0, DEL e C1 (inclusive ESC e quebra de linha)', () => {
    assert.equal(showCommand('a\x1b[2Jb\nc\x7fd\x9be'), 'a⟨U+001B⟩[2Jb⟨U+000A⟩c⟨U+007F⟩d⟨U+009B⟩e');
  });

  it('expõe tags Unicode e substituto solto', () => {
    assert.equal(showCommand('x\u{E0041}y'), 'x⟨U+E0041⟩y');
    assert.equal(showCommand('x\uD800y'), 'x⟨U+D800⟩y');
  });

  it('trunca com reticências sem passar de maxLen', () => {
    const r = showCommand('a'.repeat(50), 10);
    assert.equal(r, 'aaaaaaaaa…');
    assert.equal(r.length, 10);
  });

  it('não corta par substituto ao meio', () => {
    // 'a' + emoji (2 unidades UTF-16) repetidos; corte cairia no meio do par
    const r = showCommand('a😀😀😀😀', 4);
    assert.equal(r, 'a😀…');
    for (let i = 0; i < r.length; i++) {
      const c = r.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) assert.ok(r.charCodeAt(i + 1) >= 0xdc00, 'par quebrado');
    }
  });

  it('não corta uma marca ao meio', () => {
    const r = showCommand('ab‮cdef', 6);
    assert.equal(r, 'ab…');
  });

  it('não trunca quando cabe exatamente', () => {
    assert.equal(showCommand('abcde', 5), 'abcde');
  });
});
