// Arte do portal: a espiral, o anel e as estrelas, pintados com a paleta `art` do tema
// em cada nível de cor (docs/design-tui.md, seção 2.4).
import { rgbTo256, type ColorLevel, type RGB } from '../tui/color';
import type { Theme } from '../tui/theme';

// Blocos dão um brilho contínuo; os pontos ficam nas bordas mais fracas.
const RAMP = ' ·:░░▒▒▓▓██';
const STARS = ['·', '·', '+', '✦'];

export const mix = (a: RGB, b: RGB, k: number): RGB => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
export const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));

/** Classe da célula, para o nível de 16 cores (sem degradê). */
export type ArtClass = 'bg' | 'star' | 'main' | 'bright' | 'core';

/** Ruído determinístico por célula (posição das estrelas). */
function hash(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Caractere, cor e classe de uma célula do portal no instante t (segundos). */
export function portalCell(x: number, y: number, t: number, cx: number, cy: number, R: number, th: Theme, starK = 1): [string, RGB, ArtClass] {
  const a = th.art;
  const BG = th.rgb.bg;
  // Células do terminal são ~2x mais altas que largas: compensa no eixo x.
  const dx = (x - cx) / 2.1;
  const dy = y - cy;
  const d = Math.hypot(dx, dy);
  const rn = R > 0.01 ? d / R : 99;
  const ang = Math.atan2(dy, dx);

  // Anel brilhante na borda do portal.
  const ring = Math.exp(-((rn - 1) ** 2) / 0.008) * (0.85 + 0.15 * Math.sin(ang * 6 + t * 9));
  // Braços em espiral girando para dentro, com um núcleo de luz no centro.
  let swirl = 0;
  let core = 0;
  if (rn < 1.05) {
    const arms = 0.5 + 0.5 * Math.sin(3 * ang + 7 * Math.log(rn + 0.06) - t * 5);
    swirl = (0.18 + 0.82 * Math.pow(arms, 1.8)) * (0.35 + 0.65 * clamp(rn)) * 0.9;
    core = Math.exp(-(rn * rn) / 0.035) * (0.85 + 0.15 * Math.sin(t * 7));
  }
  // Brilho que vaza para fora do anel.
  const glow = rn > 1 ? Math.exp(-(rn - 1) * 5) * 0.4 * (0.65 + 0.35 * Math.sin(ang * 3 + t * 2.3)) : 0;
  // Estrelas piscando no fundo.
  let star = 0;
  let starCh = '·';
  if (rn > 1.2) {
    const h = hash(x, y);
    if (h < 0.016) {
      star = (0.3 + 0.7 * Math.abs(Math.sin(t * 2.4 + h * 400))) * starK;
      starCh = STARS[Math.min(STARS.length - 1, Math.floor(star * STARS.length))];
    }
  }

  const I = Math.max(ring, swirl, glow, core);
  if (star > I) return [starCh, mix(BG, mix(a.sky[0], a.core[0], star), 0.35 + 0.65 * star), 'star'];
  if (I < 0.07) return [' ', BG, 'bg'];

  // Os dois tons se alternam girando; perto do anel tende ao branco.
  const hue = 0.5 + 0.5 * Math.sin(ang * 2 - t * 1.7 + rn * 3);
  const whiten = clamp(ring * ring * 0.9 + core * 0.95);
  let col = mix(mix(a.deep[0], a.main[0], clamp(I * 1.2)), mix(a.bright[0], a.sky[0], clamp(I)), hue);
  col = mix(col, a.core[0], whiten);
  col = mix(BG, col, clamp(0.35 + I));
  const ch = RAMP[Math.min(RAMP.length - 1, Math.max(1, Math.round(I * (RAMP.length - 1))))];
  return [ch, col, whiten > 0.5 ? 'core' : hue > 0.5 ? 'bright' : 'main'];
}

/** SGR de letra de uma célula da arte no nível dado ('' = sem cor / cor padrão). */
export function artInk(col: RGB, cls: ArtClass, th: Theme, level: ColorLevel): string {
  if (level === 3) {
    // Quantiza a cor para mandar menos bytes ao terminal (importante em celular).
    const q = col.map((v) => (v | 0) & 0xf8);
    return `\x1b[38;2;${q.join(';')}m`;
  }
  if (level === 2) return `\x1b[38;5;${rgbTo256(col)}m`;
  if (level === 0 || cls === 'bg' || cls === 'star') return level === 1 ? '\x1b[39m' : '';
  const n = cls === 'core' ? 15 : cls === 'bright' ? th.c16.accent2 : th.c16.accent;
  return n < 0 ? '\x1b[39m' : `\x1b[${n < 8 ? 30 + n : 82 + n}m`;
}

/** Uma linha da arte com W colunas, já com as cores (sem o fundo, que quem chama pinta). */
export function artRow(y: number, W: number, t: number, cx: number, cy: number, R: number, th: Theme, level: ColorLevel, starK = 1): string {
  let line = '';
  let last = '';
  for (let x = 0; x < W; x++) {
    const [ch, col, cls] = portalCell(x, y, t, cx, cy, R, th, starK);
    const code = artInk(col, cls, th, level);
    if (code !== last) {
      line += code;
      last = code;
    }
    line += ch;
  }
  return line;
}
