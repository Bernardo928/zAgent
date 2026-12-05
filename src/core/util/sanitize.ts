// Filtro do texto que vem de agentes ou do git antes de ir ao terminal.
// Sem ele, um agente (ou um arquivo num diff) manda sequências de escape que limpam a tela,
// trocam o título, gravam na área de transferência (OSC 52), criam links enganosos (OSC 8)
// ou usam \r para sobrescrever a linha e esconder o que veio antes.

export interface SanitizeOptions {
  /**
   * Mantém SGR simples como sequência viva: cores (16, 256 e 24 bits), negrito, fraco, itálico,
   * sublinhado, inverso e riscado. Qualquer outro parâmetro (texto oculto, piscar…) derruba a
   * sequência inteira. Padrão: não mantém.
   */
  keepSgr?: boolean;
  /** Mantém \t. Padrão: vira espaço (com showInvisible, vira marcador). */
  keepTab?: boolean;
  /**
   * Mostra em vez de apagar: controles, sequências de escape, \r, bidi, zero-width, seletores de
   * variação, tags e espaços que não são ASCII viram marcadores visíveis, como \u{1B} e \u{202E}.
   * Nada some, nem \r\n é normalizado. Serve para comandos em aprovação: um comando disfarçado
   * não pode parecer inofensivo.
   */
  showInvisible?: boolean;
}

// Sequências de escape (ECMA-48), em 7 e em 8 bits:
//  - CSI: ESC [ ou 0x9B, parâmetros, intermediários e um byte final;
//  - strings OSC, DCS, SOS, PM e APC, até BEL ou ST (ESC \ ou 0x9C). O corpo para em qualquer ESC
//    ou C1, como no terminal: sem terminador, só o introdutor sai e o resto fica visível. Isso
//    também mantém a busca linear (sem retrocesso quadrático);
//  - ESC + intermediários + final: RIS (ESC c), DECSC, troca de charset, DECALN…
const SEQ =
  /(?:\x1b\[|\x9b)[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|(?:\x1b[\]PX^_]|[\x90\x98\x9d-\x9f])[^\x07\x1b\x80-\x9f]*(?:\x07|\x1b\\|\x9c)|\x1b[\x20-\x2f]*[\x30-\x7e]/;

// Tratados um a um: \r (com o \n seguinte), C0 menos \n, DEL, C1, invisíveis (Default_Ignorable:
// bidi, zero-width, seletores de variação, tags, fillers do Hangul), separadores de linha e de
// parágrafo e espaços que não são ASCII.
const CHAR =
  /\r\n?|[\x00-\x09\x0b-\x1f\x7f-\x9f\p{Default_Ignorable_Code_Point}\u{2028}\u{2029}\u{a0}\u{1680}\u{2000}-\u{200a}\u{202f}\u{205f}\u{3000}]/u;

const ALL = new RegExp(`(${SEQ.source})|${CHAR.source}`, 'gu');
const CHARS = new RegExp(CHAR.source, 'gu');

// Controles bidi que reordenam o texto na tela (embedding, override e isolate): sempre saem.
const BIDI = /[\u{202a}-\u{202e}\u{2066}-\u{2069}]/u;

// Parâmetros SGR aceitos com keepSgr. O 8 (texto oculto) fica de fora de propósito.
const SGR_OK = new Set([0, 1, 2, 3, 4, 7, 9, 22, 23, 24, 27, 29, 39, 49]);
for (const base of [30, 40, 90, 100]) for (let i = 0; i < 8; i++) SGR_OK.add(base + i);

/** \u{1B}, \u{202E}…: um marcador por code point, menos \n. */
const mark = (s: string) => s.replace(/[^\n]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase().padStart(2, '0')}}`);

/** Só ESC [ números m, com parâmetros da lista. 38/48 aceitam ;5;n e ;2;r;g;b, com valores até 255. */
function simpleSgr(seq: string): boolean {
  const m = /^\x1b\[([\d;]*)m$/.exec(seq);
  if (!m) return false;
  const p = m[1].split(';').map(Number); // parâmetro vazio vale 0
  for (let i = 0; i < p.length; i++) {
    if (p[i] === 38 || p[i] === 48) {
      const n = p[i + 1] === 5 ? 1 : p[i + 1] === 2 ? 3 : 0;
      const args = p.slice(i + 2, i + 2 + n);
      if (!n || args.length < n || args.some((v) => v > 255)) return false;
      i += 1 + n;
    } else if (!SGR_OK.has(p[i])) return false;
  }
  return true;
}

/** Limpa texto de agentes ou do git para mostrar no terminal. */
export function sanitize(text: string, opts: SanitizeOptions = {}): string {
  const { keepSgr = false, keepTab = false, showInvisible = false } = opts;

  const char = (c: string): string => {
    if (c === '\t' && keepTab) return c;
    if (showInvisible) return mark(c);
    // \r solto vira quebra de linha: o texto que ele tentava sobrescrever continua visível.
    if (c[0] === '\r' || c === '\u{2028}' || c === '\u{2029}') return '\n';
    if (c === '\t') return ' ';
    if (c <= '\x1f' || (c >= '\x7f' && c <= '\x9f') || BIDI.test(c)) return '';
    return c; // zero-width (o ZWJ dos emoji), marcas bidi e espaços não ASCII ficam
  };

  return text.replace(ALL, (m: string, seq?: string) => {
    if (seq === undefined) return char(m);
    if (keepSgr && simpleSgr(seq)) return seq;
    return showInvisible ? seq.replace(CHARS, char) : '';
  });
}
