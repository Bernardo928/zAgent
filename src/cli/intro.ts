// Abertura da CLI: o portal animado com as cores do tema e o menu "Qual agente abrir?".
// Estado, teclas e desenho ficam em ./intro/portal.ts; aqui só o laço com o terminal.
// docs/design-tui.md, seção 3.
import { createInterface, emitKeypressEvents } from 'node:readline';
import { detectColorLevel, type RGB } from './tui/color';
import { Screen } from './tui/screen';
import { getTheme } from './tui/theme';
import { artInk, clamp, mix, portalCell } from './intro/art';
import { lineModeAgents, lineModeText, newPortal, portalKey, renderPortal, type MainAgent } from './intro/portal';

export type { MainAgent } from './intro/portal';

export interface IntroOptions {
  /** Pula a animação e vai direto para o menu (`--no-intro` ou `ui.intro` desligado). */
  skipAnimation?: boolean;
  /** `agents.defaultMain`: item escolhido ao abrir, com a etiqueta `padrão`. */
  initial?: MainAgent;
  /** Diz se o executável de cada agente existe; os que faltam mostram como instalar. */
  available: Record<MainAgent, boolean>;
  /** `agents.enabled`; vazio ou ausente = os dois. */
  enabled?: MainAgent[];
  /** `ui.theme`. */
  theme?: string;
  /** Tema escolhido em "Cor do portal": grava `ui.theme` (e o hub repinta o tmux). */
  onTheme?: (theme: string) => void | Promise<void>;
  /** "Configurações": abre a tela de configurações e volta ao menu quando ela fecha. */
  onSettings?: () => Promise<void>;
  env?: NodeJS.ProcessEnv;
  input?: NodeJS.ReadStream;
  output?: NodeJS.WriteStream;
}

/**
 * Mostra o portal e devolve o agente escolhido, ou null se a pessoa saiu (`q`, `esc`, `Ctrl+C`).
 * Com `TERM=dumb`, vira o modo linha: lista numerada e um número lido da entrada.
 */
export function runIntro(opts: IntroOptions): Promise<MainAgent | null> {
  const env = opts.env ?? process.env;
  if (env.TERM === 'dumb') return runLineMode(opts);
  const out = opts.output ?? process.stdout;
  const input = opts.input ?? process.stdin;
  const level = detectColorLevel(env);
  const m = newPortal({ enabled: opts.enabled, defaultAgent: opts.initial, available: opts.available, theme: opts.theme, skipAnimation: opts.skipAnimation });
  const screen = new Screen(out, input);
  let timer: NodeJS.Timeout | undefined;
  let busy = false;

  return new Promise((resolve) => {
    const draw = () => {
      if (!busy) screen.draw(renderPortal(m, { theme: getTheme(m.theme), level }, screen.cols, screen.rows));
    };
    const finish = (v: MainAgent | null) => {
      clearInterval(timer);
      screen.close();
      resolve(v);
    };
    const onKey = async (k: string) => {
      if (busy) return;
      const act = portalKey(m, k);
      if (act.type === 'quit') return finish(null);
      if (act.type === 'open') return finish(act.agent);
      if (act.type === 'theme') await opts.onTheme?.(act.theme);
      if (act.type === 'settings' && opts.onSettings) {
        // A tela de configurações usa o terminal; o portal pausa e volta depois.
        busy = true;
        clearInterval(timer);
        screen.close();
        await opts.onSettings();
        busy = false;
        return resolve(runIntro({ ...opts, skipAnimation: true, theme: m.theme }));
      }
      draw();
    };
    screen.open((k) => void onKey(k), draw);
    timer = setInterval(draw, 40);
    draw();
  });
}

/** Modo linha (seção 3.6): sem arte, sem animação e sem cor. */
async function runLineMode(opts: IntroOptions): Promise<MainAgent | null> {
  const out = opts.output ?? process.stdout;
  const m = newPortal({ enabled: opts.enabled, defaultAgent: opts.initial, available: opts.available, skipAnimation: true });
  const agents = lineModeAgents(m);
  const rl = createInterface({ input: opts.input ?? process.stdin, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  try {
    for (;;) {
      out.write(lineModeText(m) + 'Número e enter (enter sozinho = 1, q sai): ');
      const r = await lines.next();
      if (r.done) return null;
      const a = r.value.trim().toLowerCase();
      if (a === 'q') return null;
      const n = a === '' ? 1 : Number(a);
      if (n >= 1 && n <= agents.length) return agents[n - 1];
      if (n === agents.length + 1) out.write('As configurações precisam de um terminal completo. Edite ~/.zagent/settings.json.\n');
    }
  } finally {
    rl.close();
  }
}

/**
 * Saída: o portal se fecha. A espiral acelera, o anel encolhe até um ponto,
 * solta um clarão e some; depois "até a próxima". Qualquer tecla pula.
 */
export function runOutro(opts: { theme?: string; animate?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<void> {
  const out = process.stdout;
  const env = opts.env ?? process.env;
  if (opts.animate === false || env.TERM === 'dumb') {
    out.write('zAgent fechado.\n');
    return Promise.resolve();
  }
  if (!out.isTTY) return Promise.resolve();
  const th = getTheme(opts.theme);
  const level = detectColorLevel(env);
  const BG = th.rgb.bg;
  const bgOpen = level === 3 ? `\x1b[48;2;${BG.join(';')}m` : level === 2 ? `\x1b[48;5;${th.c256.bg}m` : '';
  const ink = (c: RGB) => artInk(c, 'core', th, level);
  const COLLAPSE = 1.1; // segundos até virar um ponto
  const FLASH = 0.35;
  const BYE = 0.9;
  const TOTAL = COLLAPSE + FLASH + BYE;
  const start = Date.now();

  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const finish = () => {
      clearInterval(timer);
      process.stdin.off('keypress', finish);
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      process.stdin.pause();
      out.write('\x1b[0m\x1b[2J\x1b[H\x1b[?25h\x1b[?1049l');
      resolve();
    };

    const draw = () => {
      const W = Math.max(20, out.columns || 80);
      const H = Math.max(8, out.rows || 24);
      const t = (Date.now() - start) / 1000;
      if (t >= TOTAL) return finish();
      const cx = W / 2;
      const cy = H / 2 - 1;
      const R0 = Math.min(H * 0.36, (W / 2.1) * 0.4);

      // Encolhe acelerando (ease-in) e gira cada vez mais rápido.
      const k = clamp(t / COLLAPSE);
      const R = R0 * (1 - k * k * k);
      const spin = t + 4 * k * k * k;
      const starK = 1 - k;

      const rows: string[] = [];
      for (let y = 0; y < H; y++) {
        let line = bgOpen;
        let last = '';
        for (let x = 0; x < W; x++) {
          let ch = ' ';
          let col: RGB = BG;
          if (t < COLLAPSE) {
            let cls;
            [ch, col, cls] = portalCell(x, y, spin, cx, cy, R, th, starK);
            void cls;
          } else if (t < COLLAPSE + FLASH) {
            // Clarão: um risco branco horizontal que abre e apaga.
            const f = (t - COLLAPSE) / FLASH;
            const half = (W * 0.45) * Math.sin(f * Math.PI);
            const dy = Math.abs(y - cy);
            const dx = Math.abs(x - cx);
            if (dy < 0.6 && dx < half) {
              const I = (1 - dx / Math.max(1, half)) * (1 - f * 0.6);
              col = mix(BG, mix(th.art.main[0], th.art.core[0], I), clamp(0.3 + I));
              ch = I > 0.6 ? '━' : I > 0.25 ? '─' : '·';
            } else if (dy < 1.6 && dx < half * 0.4) {
              const I = (1 - dx / Math.max(1, half * 0.4)) * (1 - f) * 0.6;
              if (I > 0.08) {
                col = mix(BG, th.art.bright[0], clamp(0.3 + I));
                ch = '·';
              }
            }
          }
          const q = col;
          const code = ink(q);
          if (code !== last) {
            line += code;
            last = code;
          }
          line += ch;
        }
        rows.push(line);
      }

      // "até a próxima" aparece e some depois do clarão.
      const tb = t - COLLAPSE - FLASH;
      if (tb > 0) {
        const msg = 'até a próxima';
        const a = Math.sin(clamp(tb / BYE) * Math.PI);
        const tx = Math.max(0, Math.round(W / 2 - msg.length / 2));
        const ty = Math.round(cy);
        rows[ty] = bgOpen + ' '.repeat(tx) + ink(mix(BG, mix(th.art.main[0], th.art.core[0], 0.55), a)) + msg + ' '.repeat(Math.max(0, W - tx - msg.length));
      }
      out.write('\x1b[H' + rows.map((r) => r + '\x1b[0m').join('\r\n'));
    };

    out.write('\x1b[?1049h\x1b[?25l\x1b[2J');
    emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.once('keypress', finish);
    timer = setInterval(draw, 40);
    draw();
  });
}

