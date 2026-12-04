// Capacidade de cor do terminal e geração de SGR em cada nível.

export type RGB = readonly [number, number, number];

/** 0 = sem cor, 1 = 16 cores, 2 = 256 cores, 3 = truecolor (24 bits). */
export type ColorLevel = 0 | 1 | 2 | 3;

/**
 * Nível de cor pelo ambiente:
 *  - FORCE_COLOR=0 desliga; FORCE_COLOR=1/2/3 força o nível, acima de tudo (como no Node);
 *  - NO_COLOR definido e não vazio (https://no-color.org) ou TERM=dumb: sem cor;
 *  - COLORTERM=truecolor ou 24bit, ou TERM terminando em -direct: truecolor;
 *  - TERM terminando em -256color: 256;
 *  - o resto: 16.
 */
export function detectColorLevel(env: NodeJS.ProcessEnv = process.env): ColorLevel {
  const force = env.FORCE_COLOR;
  if (force === '0' || force === '1' || force === '2' || force === '3') return Number(force) as ColorLevel;
  const term = env.TERM ?? '';
  if (env.NO_COLOR || term === 'dumb') return 0;
  if (env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit' || term.endsWith('-direct')) return 3;
  if (term.endsWith('-256color')) return 2;
  return 1;
}

const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

/** '#rrggbb'. */
export const hex = (c: RGB) => '#' + c.map((v) => byte(v).toString(16).padStart(2, '0')).join('');

const dist = (a: RGB, b: RGB) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const nearest = (c: RGB, list: readonly RGB[]) => list.reduce((best, x, i) => (dist(c, x) < dist(c, list[best]) ? i : best), 0);

const CUBE = [0, 95, 135, 175, 215, 255];
const level6 = (v: number) => CUBE.reduce((best, l, i) => (Math.abs(l - v) < Math.abs(CUBE[best] - v) ? i : best), 0);

/** Índice 16–255 mais próximo (distância euclidiana): cubo 6×6×6 ou rampa de cinza. Ignora 0–15, que cada terminal pinta de um jeito. */
export function rgbTo256(c: RGB): number {
  // No cubo, o ponto mais próximo sai canal a canal; na rampa, do cinza mais perto da média.
  const [r, g, b] = c.map(level6);
  const cube: RGB = [CUBE[r], CUBE[g], CUBE[b]];
  const k = Math.max(0, Math.min(23, Math.round(((c[0] + c[1] + c[2]) / 3 - 8) / 10)));
  const v = 8 + 10 * k;
  return dist(c, [v, v, v]) < dist(c, cube) ? 232 + k : 16 + 36 * r + 6 * g + b;
}

// Paleta padrão do xterm para as 16 cores básicas.
const ANSI16: readonly RGB[] = [
  [0, 0, 0], [205, 0, 0], [0, 205, 0], [205, 205, 0], [0, 0, 238], [205, 0, 205], [0, 205, 205], [229, 229, 229],
  [127, 127, 127], [255, 0, 0], [0, 255, 0], [255, 255, 0], [92, 92, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
];

/** Índice 0–15 da cor ANSI básica mais próxima (paleta padrão do xterm). */
export function rgbTo16(c: RGB): number {
  return nearest(c, ANSI16);
}

/** Cor RGB, ou índice de paleta (0–255) usado como está: tabela explícita do tema (seção 2.8 do design). */
export type Color = RGB | number;

/** RGB de um índice 16–255 da paleta do xterm (cubo 6×6×6 e rampa de cinza). */
export function rgbOf256(n: number): RGB {
  if (n >= 232) {
    const v = 8 + 10 * (n - 232);
    return [v, v, v];
  }
  const i = n - 16;
  return [CUBE[Math.floor(i / 36)], CUBE[Math.floor(i / 6) % 6], CUBE[i % 6]];
}

export interface Style {
  fg?: Color;
  bg?: Color;
  bold?: boolean;
  /** Fraco. Some no nível 0. */
  dim?: boolean;
  underline?: boolean;
  inverse?: boolean;
}

function colorParam(c: Color, level: ColorLevel, bg: boolean): string {
  if (typeof c === 'number') {
    if (c > 15) return `${bg ? 48 : 38};5;${c}`;
    return String((c < 8 ? 30 : 82) + c + (bg ? 10 : 0));
  }
  if (level === 3) return `${bg ? 48 : 38};2;${c.map(byte).join(';')}`;
  if (level === 2) return `${bg ? 48 : 38};5;${rgbTo256(c)}`;
  const i = rgbTo16(c);
  return String((i < 8 ? 30 : 82) + i + (bg ? 10 : 0)); // 30–37 e 90–97; fundo soma 10
}

/** SGR de abertura do estilo. No nível 0 só saem negrito, sublinhado e inverso. */
export function sgr(st: Style, level: ColorLevel): string {
  const p: string[] = [];
  if (st.bold) p.push('1');
  if (st.dim && level) p.push('2');
  if (st.underline) p.push('4');
  if (st.inverse) p.push('7');
  if (st.fg && level) p.push(colorParam(st.fg, level, false));
  if (st.bg && level) p.push(colorParam(st.bg, level, true));
  return p.length ? `\x1b[${p.join(';')}m` : '';
}

export type Paint = (s: string) => string;

/** Função que aplica o estilo e depois desfaz só o que abriu (dá para aninhar com cores). */
export function paint(st: Style, level: ColorLevel): Paint {
  const open = sgr(st, level);
  if (!open) return (s) => s;
  const close: string[] = [];
  if (st.bold || (st.dim && level)) close.push('22');
  if (st.underline) close.push('24');
  if (st.inverse) close.push('27');
  if (st.fg && level) close.push('39');
  if (st.bg && level) close.push('49');
  const end = `\x1b[${close.join(';')}m`;
  return (s) => open + s + end;
}
