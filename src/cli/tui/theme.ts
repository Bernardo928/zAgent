// Temas: cada papel da interface ligado a uma cor RGB, reduzida a 256 ou 16 cores (ou a nenhuma)
// conforme o terminal. O mesmo tema pinta o portal, o monitor e as bordas do tmux.
import { hex, paint, rgbTo16, rgbTo256, type ColorLevel, type Paint, type RGB, type Style } from './color';

export const ROLES = [
  'bg', 'fg', 'muted', 'accent', 'accent2', 'border', 'selection',
  'ok', 'error', 'warn', 'danger', 'catastrophic',
  'running', 'queued', 'preparing', 'waiting', 'interrupted', 'skipped', 'stopped', 'done',
] as const;

export type Role = (typeof ROLES)[number];
export type Theme = Readonly<Record<Role, RGB>>;

/**
 * Temas disponíveis. Para acrescentar um, basta uma entrada nova com os 20 papéis: o teste
 * (test/unit/theme.test.ts) confere os papéis e o contraste mínimo com o fundo.
 */
export const THEMES = {
  // As cores de hoje. colourN são os índices 256 usados no código atual.
  portal: {
    bg: [4, 4, 10], //              intro.ts BG (fundo do portal)
    fg: [218, 218, 218], //         monitor.ts C.text, colour253
    muted: [128, 128, 128], //      monitor.ts C.muted, colour244
    accent: [138, 63, 252], //      intro.ts PURPLE
    accent2: [40, 110, 255], //     intro.ts BLUE
    border: [30, 70, 170], //       intro.ts box(), borda da opção não selecionada
    selection: [95, 95, 175], //    index.ts, aba atual do tmux (bg=colour61)
    ok: [95, 215, 135], //          monitor.ts C.done, colour78
    error: [255, 95, 95], //        monitor.ts C.failed, colour203
    warn: [255, 215, 95], //        monitor.ts C.warn, colour221
    danger: [255, 175, 95], //      monitor.ts C.accent, colour215 (o laranja de hoje)
    catastrophic: [255, 0, 95], //  novo: colour197, mais forte que error
    running: [95, 175, 255], //     monitor.ts C.running, colour75
    queued: [108, 108, 108], //     monitor.ts C.queued, colour242
    preparing: [110, 180, 255], //  novo estado: intro.ts SKY
    waiting: [108, 108, 108], //    monitor.ts STATUS.waiting usa C.queued, colour242
    interrupted: [215, 135, 255], // novo estado: monitor.ts HUES, colour177
    skipped: [148, 148, 148], //    monitor.ts C.stopped, colour246 (hoje "pulado" aparece como parado)
    stopped: [148, 148, 148], //    monitor.ts C.stopped, colour246
    done: [95, 215, 135], //        monitor.ts C.done, colour78
  },
  // Só cinzas (da rampa 232–255): os estados se distinguem pelo texto e pelos símbolos.
  mono: {
    bg: [8, 8, 8],
    fg: [218, 218, 218],
    muted: [138, 138, 138],
    accent: [238, 238, 238],
    accent2: [188, 188, 188],
    border: [88, 88, 88],
    selection: [68, 68, 68],
    ok: [218, 218, 218],
    error: [238, 238, 238],
    warn: [208, 208, 208],
    danger: [238, 238, 238],
    catastrophic: [238, 238, 238],
    running: [238, 238, 238],
    queued: [118, 118, 118],
    preparing: [178, 178, 178],
    waiting: [118, 118, 118],
    interrupted: [198, 198, 198],
    skipped: [108, 108, 108],
    stopped: [148, 148, 148],
    done: [188, 188, 188],
  },
} satisfies Record<string, Theme>;

export type ThemeName = keyof typeof THEMES;

/** Tema pelo nome; nome desconhecido cai no portal. */
export function getTheme(name?: string): Theme {
  return name && Object.hasOwn(THEMES, name) ? THEMES[name as ThemeName] : THEMES.portal;
}

/**
 * Um estilo pronto por papel. Quase todos pintam a letra; `bg` pinta o fundo e `selection`
 * pinta o fundo com a letra em `fg`. Sem cor (nível 0), a seleção vira vídeo inverso,
 * `error` e `danger` ganham negrito e `catastrophic`, negrito e inverso.
 */
export function styles(theme: Theme, level: ColorLevel): Record<Role, Paint> {
  const mono = level === 0;
  const spec = (role: Role): Style => {
    switch (role) {
      case 'bg':
        return { bg: theme.bg };
      case 'selection':
        return mono ? { inverse: true } : { fg: theme.fg, bg: theme.selection };
      case 'catastrophic':
        return { fg: theme.catastrophic, bold: true, inverse: mono };
      case 'error':
      case 'danger':
        return { fg: theme[role], bold: mono };
      default:
        return { fg: theme[role] };
    }
  };
  return Object.fromEntries(ROLES.map((r) => [r, paint(spec(r), level)])) as Record<Role, Paint>;
}

const TMUX16 = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightblack', 'brightred', 'brightgreen', 'brightyellow', 'brightblue', 'brightmagenta', 'brightcyan', 'brightwhite',
];

/** Cores para as opções do tmux: '#rrggbb' (RGB), 'colourN' (256), nome ANSI (16) ou 'default' (sem cor). */
export function tmuxColors(theme: Theme, level: ColorLevel): Record<Role, string> {
  const conv = (c: RGB) =>
    level === 3 ? hex(c) : level === 2 ? `colour${rgbTo256(c)}` : level === 1 ? TMUX16[rgbTo16(c)] : 'default';
  return Object.fromEntries(ROLES.map((r) => [r, conv(theme[r])])) as Record<Role, string>;
}
