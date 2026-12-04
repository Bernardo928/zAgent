// Largura de exibição no terminal, medida por grapheme (Intl.Segmenter), sem dependências.
//  - ASCII visível = 1; controles = 0;
//  - East Asian Wide e Fullwidth (CJK, Hangul, kana, formas fullwidth) = 2;
//  - marcas combinantes e zero-width (Mn, Me, Cf, jamo medial e final do Hangul) = 0;
//  - emoji = 2: apresentação emoji, VS16, sequência ZWJ, bandeira (par de RI), tom de pele.
// O resto do grapheme soma por code point, como o tmux (wcwidth): "e" + acento = 1.
// Sequências CSI (\x1b[…m) contam 0 e são preservadas, então dá para medir e cortar texto colorido.
// Quando os terminais discordam, fica a largura maior: sobra uma coluna em vez de a linha quebrar.

const segmenter = new Intl.Segmenter();
const CSI = /(\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e])/;
const PLAIN = /^[\x20-\x7e]*$/;
const FLAG = /^\p{Regional_Indicator}{2}/u;
// Um RI solto é East Asian Neutral (1), por isso fica fora das regras de emoji.
const EMOJI =
  /^(?!\p{Regional_Indicator})(?:\p{Emoji_Presentation}|\p{Emoji}\u{FE0F}|\p{Emoji_Modifier_Base}\p{Emoji_Modifier})|\u{200D}\p{Extended_Pictographic}/u;
const EMOJI_CP = /^(?!\p{Regional_Indicator})\p{Emoji_Presentation}/u;
const ZERO = /^[\p{Mn}\p{Me}\p{Cf}\u{1160}-\u{11FF}\u{D7B0}-\u{D7FF}]/u;

// East Asian Width W e F do EastAsianWidth.txt mais recente (Unicode 18, gerado com os dados do
// pacote get-east-asian-width 1.7.0), sem os pontos que \p{Emoji_Presentation} já cobre.
// Pares [início, fim]. Inclui os pontos não atribuídos dos blocos CJK e dos planos 2 e 3.
const WIDE = [
  0x1100, 0x115f, 0x2329, 0x232a, 0x2630, 0x2637, 0x268a, 0x268f, 0x2e80, 0x2e99, 0x2e9b, 0x2ef3,
  0x2f00, 0x2fd5, 0x2ff0, 0x303e, 0x3041, 0x3096, 0x3099, 0x30ff, 0x3105, 0x312f, 0x3131, 0x318e,
  0x3190, 0x31e5, 0x31ef, 0x321e, 0x3220, 0x3247, 0x3250, 0xa48c, 0xa490, 0xa4c6, 0xa960, 0xa97c,
  0xac00, 0xd7a3, 0xf900, 0xfaff, 0xfe10, 0xfe19, 0xfe30, 0xfe52, 0xfe54, 0xfe66, 0xfe68, 0xfe6b,
  0xff01, 0xff60, 0xffe0, 0xffe6, 0x16fe0, 0x16fe4, 0x16ff0, 0x16ff6, 0x17000, 0x18cda, 0x18cff, 0x18d20,
  0x18d80, 0x18df2, 0x18e00, 0x19191, 0x191a0, 0x191d2, 0x1aff0, 0x1aff3, 0x1aff5, 0x1affb, 0x1affd, 0x1affe,
  0x1b000, 0x1b128, 0x1b132, 0x1b132, 0x1b150, 0x1b152, 0x1b155, 0x1b155, 0x1b164, 0x1b168, 0x1b170, 0x1b2fb,
  0x1d300, 0x1d356, 0x1d360, 0x1d376, 0x1f1ae, 0x1f1ae, 0x1f200, 0x1f202, 0x1f210, 0x1f23b, 0x1f240, 0x1f248,
  0x1f260, 0x1f265, 0x1f6d9, 0x1f6d9, 0x1f7da, 0x1f7da, 0x1fa8b, 0x1fa8d, 0x1facc, 0x1fadd, 0x1faeb, 0x1faeb,
  0x1faf9, 0x1fafa, 0x20000, 0x2fffd, 0x30000, 0x3fffd,
];

function inWide(cp: number): boolean {
  let lo = 0;
  let hi = WIDE.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cp < WIDE[mid * 2]) hi = mid - 1;
    else if (cp > WIDE[mid * 2 + 1]) lo = mid + 1;
    else return true;
  }
  return false;
}

function cpWidth(cp: number): number {
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 0; // C0, DEL, C1
  if (cp < 0x300) return 1; // inclui o hífen suave (U+00AD), que os terminais mostram
  const ch = String.fromCodePoint(cp);
  if (ZERO.test(ch)) return 0;
  return inWide(cp) || EMOJI_CP.test(ch) ? 2 : 1;
}

function graphemeWidth(g: string): number {
  if (FLAG.test(g) || EMOJI.test(g)) return 2;
  let w = 0;
  for (const ch of g) w += cpWidth(ch.codePointAt(0)!);
  return w;
}

/** Pedaços do texto com a largura de cada um: graphemes e sequências CSI (largura 0). */
function* parts(s: string): Generator<[string, number]> {
  const chunks = s.split(CSI); // índices ímpares são as sequências
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (i % 2) yield [c, 0];
    else if (PLAIN.test(c)) for (const ch of c) yield [ch, 1];
    else for (const { segment } of segmenter.segment(c)) yield [segment, graphemeWidth(segment)];
  }
}

/** Colunas que o texto ocupa no terminal. */
export function width(s: string): number {
  if (PLAIN.test(s)) return s.length;
  let w = 0;
  for (const [, n] of parts(s)) w += n;
  return w;
}

/**
 * Corta para caber em `cols` colunas, com reticências no fim. Nunca parte um grapheme.
 * As sequências CSI depois do corte ficam, para fechar os estilos abertos.
 */
export function truncate(s: string, cols: number, ellipsis = '…'): string {
  if (width(s) <= cols) return s;
  if (cols <= 0) return '';
  if (width(ellipsis) > cols) ellipsis = '';
  const room = cols - width(ellipsis);
  let out = '';
  let w = 0;
  let cut = false;
  for (const [t, n] of parts(s)) {
    if (!cut && w + n > room) {
      out += ellipsis;
      cut = true;
    }
    if (!cut) {
      out += t;
      w += n;
    } else if (t.startsWith('\x1b[')) out += t;
  }
  return out;
}

/** Completa com espaços até `cols` colunas. Não corta. */
export function padEnd(s: string, cols: number): string {
  return s + ' '.repeat(Math.max(0, cols - width(s)));
}

/**
 * Quebra em linhas de até `cols` colunas, nas palavras (espaços) e nos \n.
 * Palavra maior que a linha é cortada entre graphemes. Um grapheme mais largo que `cols`
 * (emoji ou CJK com cols = 1) fica sozinho na linha. Os espaços da quebra somem, e o recuo
 * também quando não cabe com a primeira palavra: nunca sai linha em branco no meio.
 */
export function wrap(s: string, cols: number): string[] {
  cols = Math.max(1, Math.floor(cols));
  const out: string[] = [];
  for (const raw of s.split('\n')) {
    const start = out.length;
    let line = '';
    let w = 0; // colunas usadas, espaços inclusive
    let text = false; // a linha já tem algo visível além de espaços
    const push = () => {
      out.push(line.replace(/ +$/, ''));
      line = '';
      w = 0;
      text = false;
    };
    for (const word of raw.split(/( +)/)) {
      if (!word || (word[0] === ' ' && !text && out.length > start)) continue; // continuação não começa com espaço
      const n = width(word);
      if (w + n <= cols) {
        line += word;
        w += n;
        text ||= n > 0 && word[0] !== ' ';
        continue;
      }
      if (word[0] === ' ') {
        if (text) push();
        continue;
      }
      if (text) push();
      else if (w) {
        line = line.replace(/ +/g, ''); // só recuo (e talvez CSI): o recuo sai, o CSI fica
        w = 0;
      }
      if (n <= cols) {
        line += word;
        w = n;
        text = true;
        continue;
      }
      for (const [t, k] of parts(word)) {
        if (w + k > cols && w) push();
        line += t;
        w += k;
        text ||= k > 0;
      }
    }
    const last = line.replace(/ +$/, '');
    if (text || out.length === start) out.push(last);
    else if (last) out[out.length - 1] += last; // só CSI ou zero-width: vai para a linha de cima
  }
  return out;
}
