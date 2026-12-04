// Exibição segura de comandos para aprovação humana.
// Caracteres de controle, bidi e de largura zero viram marcas visíveis (⟨U+202E⟩),
// para que um comando disfarçado não pareça inofensivo na tela.

function invisivel(cp: number): boolean {
  return (
    cp <= 0x1f || // C0 (inclui \t, \n, \r, ESC)
    (cp >= 0x7f && cp <= 0x9f) || // DEL + C1
    cp === 0x061c || // marca de letra árabe (bidi)
    (cp >= 0x200b && cp <= 0x200f) || // largura zero + LRM/RLM
    (cp >= 0x2028 && cp <= 0x2029) || // separadores de linha/parágrafo
    (cp >= 0x202a && cp <= 0x202e) || // embeddings/overrides bidi
    (cp >= 0x2060 && cp <= 0x2064) || // word joiner e operadores invisíveis
    (cp >= 0x2066 && cp <= 0x2069) || // isolates bidi
    cp === 0xfeff || // BOM / largura zero
    (cp >= 0xd800 && cp <= 0xdfff) || // substituto solto (par quebrado)
    (cp >= 0xe0000 && cp <= 0xe007f) // tags Unicode ("texto escondido")
  );
}

function marca(cp: number): string {
  return `⟨U+${cp.toString(16).toUpperCase().padStart(4, '0')}⟩`;
}

/**
 * Devolve o comando com os caracteres invisíveis expostos e no máximo `maxLen`
 * unidades UTF-16. Corta sempre entre pontos de código inteiros (nunca no meio
 * de um par substituto nem de uma marca) e termina com "…" quando corta.
 */
export function showCommand(cmd: string, maxLen = 2000): string {
  const pecas: string[] = [];
  for (const ch of cmd) {
    const cp = ch.codePointAt(0)!;
    pecas.push(invisivel(cp) ? marca(cp) : ch);
  }
  const tudo = pecas.join('');
  if (tudo.length <= maxLen) return tudo;
  let out = '';
  for (const p of pecas) {
    if (out.length + p.length > maxLen - 1) break;
    out += p;
  }
  return out + '…';
}
