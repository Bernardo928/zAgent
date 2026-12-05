// Temas: cada papel da interface ligado a uma cor em cada nível (24 bits, índice 256 da tabela,
// cor ANSI de 16 e atributo sem cor). O mesmo tema pinta o portal, o monitor e as bordas do tmux.
// Valores: docs/design-tui.md, seções 2.3 e 2.4.
import { hex, paint, type ColorLevel, type Paint, type RGB, type Style } from './color';

export const ROLES = [
  'bg', 'surface', 'fg', 'muted', 'accent', 'accent2', 'border', 'selection',
  'ok', 'error', 'warn', 'danger', 'catastrophic',
  'running', 'queued', 'preparing', 'waiting', 'interrupted', 'skipped', 'stopped', 'done',
] as const;

export type Role = (typeof ROLES)[number];
export const ART_KEYS = ['deep', 'main', 'bright', 'sky', 'core'] as const;
export type ArtKey = (typeof ART_KEYS)[number];

export interface Theme {
  /** Nome de exibição no menu "Cor do portal". */
  readonly label: string;
  readonly desc: string;
  readonly rgb: Readonly<Record<Role, RGB>>;
  /** Índice 256 de cada papel (nível 2): tabela explícita, não conversão automática. */
  readonly c256: Readonly<Record<Role, number>>;
  /** Cor ANSI 0–15 de cada papel no nível 1; -1 = padrão do terminal (39) ou não pinta. */
  readonly c16: Readonly<Record<Role, number>>;
  /** Paleta da arte do portal: RGB e índice 256 mais próximo. */
  readonly art: Readonly<Record<ArtKey, readonly [RGB, number]>>;
}

const rgb = (h: string): RGB => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as unknown as RGB;

// Cores ANSI: índices 0–15.
const A = { yellow: 3, cyan: 6, brightblack: 8, brightred: 9, brightgreen: 10, brightyellow: 11, brightmagenta: 13, brightcyan: 14, brightwhite: 15 };

/** Coluna 16 cores comum a todos os temas (seção 2.8, item 5). -1 = padrão do terminal. */
const C16: Record<Role, number> = {
  bg: -1, surface: -1, selection: -1, fg: -1, muted: -1, accent: -1, accent2: -1,
  ok: A.brightgreen, error: A.brightred, warn: A.brightyellow, danger: A.yellow, catastrophic: A.brightred,
  running: A.brightcyan, queued: -1, preparing: A.cyan, waiting: -1, interrupted: A.brightmagenta,
  skipped: -1, stopped: -1, done: A.brightgreen, border: A.brightblack,
};

/**
 * Tema a partir de "papel HEX índice256" (um papel por par) e da arte "chave HEX índice".
 * `c16` sobrescreve a coluna 16 cores comum.
 */
function theme(label: string, desc: string, table: string, art: string, c16: Partial<Record<Role, number>>): Theme {
  const parse = (s: string) => {
    const out: Record<string, [RGB, number]> = {};
    const t = s.trim().split(/\s+/);
    for (let i = 0; i < t.length; i += 3) out[t[i]] = [rgb(t[i + 1]), Number(t[i + 2])];
    return out;
  };
  const p = parse(table);
  const pick = (k: 0 | 1) => Object.fromEntries(ROLES.map((r) => [r, p[r][k]]));
  return {
    label, desc,
    rgb: pick(0) as Record<Role, RGB>,
    c256: pick(1) as Record<Role, number>,
    c16: { ...C16, ...c16 },
    art: parse(art) as Record<ArtKey, [RGB, number]>,
  };
}

export const THEMES = {
  portal: theme('Portal', 'roxo e azul (padrão)', `
    bg 04040A 232  surface 14142A 233  selection 262648 235  fg DADADA 253  muted 949494 246
    accent B08CFF 141  accent2 6EB4FF 75  ok 5FD787 78  error FF5F5F 203  warn FFD75F 221
    danger FFAF5F 215  catastrophic FF5F87 204  running 5FAFFF 75  queued 949494 246
    preparing 87D7FF 117  waiting 949494 246  interrupted D787FF 177  skipped 949494 246
    stopped 949494 246  done 5FD787 78  border 6A6A90 60`,
  'deep 461896 54  main 8A3FFC 92  bright 286EFF 27  sky 6EB4FF 75  core FFFFFF 231',
  { accent: A.brightmagenta, accent2: A.brightcyan }),
  aurora: theme('Aurora', 'verde-água e violeta', `
    bg 030A0A 232  surface 0F2020 234  selection 1C3636 236  fg DCEBE6 254  muted 93B0A8 109
    accent 5EE6C8 79  accent2 C79BFF 183  ok 8BE07A 113  error FF7373 210  warn FFD75F 221
    danger FF9F5A 215  catastrophic FF7096 204  running 5FD7FF 81  queued 93B0A8 109
    preparing AFD7FF 153  waiting 93B0A8 109  interrupted FFAFFF 219  skipped 93B0A8 109
    stopped 93B0A8 109  done 8BE07A 113  border 4F7A72 66`,
  'deep 0B4A44 23  main 14B8A6 37  bright 7C3AED 92  sky 5EE6C8 79  core F0FFF8 231',
  { accent: A.brightcyan, accent2: A.brightmagenta }),
  nebulosa: theme('Nebulosa', 'rosa e lilás', `
    bg 0A0408 232  surface 22121D 233  selection 3A2033 235  fg F0DCE8 254  muted BC9AAF 139
    accent FF7AC6 212  accent2 C3A6FF 183  ok 5FD787 78  error FF6B6B 203  warn FFD75F 221
    danger FF9F5A 215  catastrophic FF5C8A 204  running 7FB8FF 75  queued BC9AAF 139
    preparing 9FD0FF 153  waiting BC9AAF 139  interrupted 5FD7D7 80  skipped BC9AAF 139
    stopped BC9AAF 139  done 5FD787 78  border 80607A 96`,
  'deep 5A0F45 53  main D9348F 162  bright 8A3FFC 92  sky FF9AD5 212  core FFF0FA 255',
  { accent: A.brightmagenta, accent2: A.brightwhite, interrupted: A.brightcyan }),
  grafite: theme('Grafite', 'cinza e ciano, discreto', `
    bg 121212 233  surface 1E1E1E 234  selection 303030 236  fg E4E4E4 254  muted ABABAB 248
    accent 7DD3FC 117  accent2 E4E4E4 254  ok 7FD88F 114  error FF7B72 210  warn F2CC60 221
    danger FFA657 215  catastrophic FF6E96 204  running 7DD3FC 117  queued ABABAB 248
    preparing B4E4FC 153  waiting ABABAB 248  interrupted D7AFFF 183  skipped ABABAB 248
    stopped ABABAB 248  done 7FD88F 114  border 6C6C6C 242`,
  'deep 2A2A2A 235  main 6B7280 243  bright 7DD3FC 117  sky CBD5E1 188  core FFFFFF 231',
  { accent: A.brightcyan, accent2: A.brightwhite }),
  'alto-contraste': theme('Alto contraste', 'preto, branco e amarelo', `
    bg 000000 16  surface 000000 16  selection 1F1F1F 234  fg FFFFFF 231  muted D0D0D0 252
    accent 00FFFF 51  accent2 FFFFFF 231  ok 5CFF5C 83  error FF8080 210  warn FFFF00 226
    danger FFB000 214  catastrophic FF80A0 211  running 00FFFF 51  queued D0D0D0 252
    preparing A0FFFF 159  waiting D0D0D0 252  interrupted FFAFFF 219  skipped D0D0D0 252
    stopped D0D0D0 252  done 5CFF5C 83  border FFFFFF 231`,
  'deep 303030 236  main A0A0A0 247  bright FFFF00 226  sky 00FFFF 51  core FFFFFF 231',
  { accent: A.brightcyan, accent2: A.brightwhite, border: A.brightwhite }),
} satisfies Record<string, Theme>;

export type ThemeName = keyof typeof THEMES;
export const THEME_NAMES = Object.keys(THEMES) as ThemeName[];

/** Nome válido do tema; desconhecido (inclusive o antigo `mono`) cai no portal. */
export function themeName(name?: string): ThemeName {
  return name && Object.hasOwn(THEMES, name) ? (name as ThemeName) : 'portal';
}

/** Tema pelo nome; nome desconhecido cai no portal. */
export function getTheme(name?: string): Theme {
  return THEMES[themeName(name)];
}

/** Papéis que ganham negrito sem cor (nível 0, coluna "Sem cor"). */
const BOLD0: ReadonlySet<Role> = new Set(['accent', 'warn', 'interrupted', 'error', 'danger', 'catastrophic', 'selection']);

/**
 * Estilo de um papel em cada nível (seção 2.5):
 *  - 3: RGB; 2: índice 256 da tabela; `bg`, `surface` e `selection` pintam fundo
 *    (`selection` também põe a letra em `fg`);
 *  - 1: cor ANSI da coluna 16; fundo não pinta, `surface` vira inverso e `selection` negrito;
 *  - 0: só atributos; `catastrophic` é negrito e inverso.
 * `catastrophic` é sempre negrito.
 */
export function roleStyle(theme: Theme, level: ColorLevel, r: Role): Style {
  const ink = (x: Role) => (level === 3 ? theme.rgb[x] : level === 2 ? theme.c256[x] : theme.c16[x] < 0 ? undefined : theme.c16[x]);
  const back = r === 'bg' || r === 'surface' || r === 'selection';
  if (level >= 2) {
    if (back) return r === 'selection' ? { fg: ink('fg'), bg: ink(r) } : { bg: ink(r) };
    return { fg: ink(r), bold: r === 'catastrophic' };
  }
  if (r === 'surface') return { inverse: true };
  if (r === 'bg') return {};
  if (r === 'selection') return { bold: true };
  if (level === 1) return { fg: ink(r), bold: r === 'catastrophic' };
  return { bold: BOLD0.has(r), inverse: r === 'catastrophic' };
}

/** Um estilo pronto por papel (veja `roleStyle`). */
export function styles(theme: Theme, level: ColorLevel): Record<Role, Paint> {
  return Object.fromEntries(ROLES.map((r) => [r, paint(roleStyle(theme, level, r), level)])) as Record<Role, Paint>;
}

const TMUX16 = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightblack', 'brightred', 'brightgreen', 'brightyellow', 'brightblue', 'brightmagenta', 'brightcyan', 'brightwhite',
];

/** Cores para as opções do tmux: '#rrggbb' (3), 'colourN' da tabela (2), nome ANSI (1) ou 'default'. */
export function tmuxColors(theme: Theme, level: ColorLevel): Record<Role, string> {
  const conv = (r: Role) =>
    level === 3 ? hex(theme.rgb[r])
    : level === 2 ? `colour${theme.c256[r]}`
    : level === 1 && theme.c16[r] >= 0 ? TMUX16[theme.c16[r]]
    : 'default';
  return Object.fromEntries(ROLES.map((r) => [r, conv(r)])) as Record<Role, string>;
}
