// Pontos de entrada da TUI nova: o monitor (`runMonitor`) e a tela de configurações sozinha
// (`runSettings`, usada pelo item "Configurações" do portal). Os dois falam só com o HubApi.
import type { HubApi } from '../../core/hub/api';
import { detectColorLevel } from '../tui/color';
import { detectAscii, Screen } from '../tui/screen';
import { SettingsView } from '../settings/screen';
import { App, type MonitorOptions, type View } from './app';
import { MainView } from './main';

export type { MonitorOptions } from './app';
export { FakeHub } from './fakeHub';

export interface RunOptions extends MonitorOptions {
  /** Ao sair: o projeto em foco naquele momento (quem chamou fecha esse projeto). */
  onQuit?: (projectId: string) => void;
  env?: NodeJS.ProcessEnv;
  input?: NodeJS.ReadStream;
  output?: NodeJS.WriteStream;
}

/** Laço com o terminal: redesenha por diferença (até 10 quadros/s) e a cada segundo (relógios). */
function run(api: HubApi, root: View, opts: RunOptions): Promise<'quit'> {
  const env = opts.env ?? process.env;
  const out = opts.output ?? process.stdout;
  const app = new App(api, { colorLevel: detectColorLevel(env), ascii: detectAscii(env), ...opts });
  const screen = new Screen(out, opts.input ?? process.stdin);
  let pending: NodeJS.Timeout | undefined;
  let last = 0;
  const draw = () => {
    pending = undefined;
    last = Date.now();
    const lines = app.frame(screen.cols, screen.rows);
    if (app.bell) {
      app.bell = false;
      out.write('\x07');
    }
    screen.draw(lines, Math.min(screen.rows - 1, app.top.focus ?? 0));
  };
  // No máximo 10 quadros por segundo.
  app.changed = () => {
    if (!pending) pending = setTimeout(draw, Math.max(0, 100 - (Date.now() - last)));
  };
  return new Promise((resolve) => {
    const tick = setInterval(() => app.changed(), 1000);
    app.done = (r) => {
      opts.onQuit?.(app.pid);
      clearInterval(tick);
      clearTimeout(pending);
      app.close();
      screen.close();
      resolve(r);
    };
    screen.open((k) => void app.key(k).catch((e) => app.flash(`✗ ${App.why(e)}`)), draw);
    void app.init(root);
  });
}

/**
 * Monitor de um projeto (ou do projeto em foco, no layout estreito). Resolve com 'quit' quando a
 * pessoa sai (`q` sem nada a perder, ou `s` na confirmação): quem chamou para o hub e fecha a sessão.
 */
export function runMonitor(api: HubApi, opts: RunOptions = {}): Promise<'quit'> {
  return run(api, new MainView(), opts);
}

/** Tela de configurações em tela cheia (portal → "Configurações"). Resolve quando a pessoa volta. */
export async function runSettings(api: HubApi, opts: RunOptions = {}): Promise<void> {
  await run(api, new SettingsView(), opts);
}
