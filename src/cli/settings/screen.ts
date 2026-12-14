// Configurações (docs/design-tui.md, seção 5.8, escopo v0.2): Agentes (só Claude Code e OpenCode),
// Comandos, Limite, Aparência e Abas. Cada mudança grava na hora pelo HubApi.
import type { ZSettings } from '../../core/settings/schema';
import { blank, line, seg, type Key, type Line, type Seg } from '../tui/screen';
import { getTheme, THEME_NAMES } from '../tui/theme';
import { clean, keyBar, para, TextField, titleBar, fill, type KeyPair } from '../tui/widgets';
import { App, type View } from '../monitor/app';

type Agent = 'claude' | 'opencode';
const AGENTS: Array<{ id: Agent; label: string; bin: string; install: string; guard: string }> = [
  { id: 'claude', label: 'Claude Code', bin: 'claude', install: 'npm install -g @anthropic-ai/claude-code', guard: 'hook do zAgent' },
  { id: 'opencode', label: 'OpenCode', bin: 'opencode', install: 'npm install -g opencode-ai', guard: 'plugin do zAgent' },
];
const label = (id: string) => AGENTS.find((a) => a.id === id)?.label ?? id;

interface Opt {
  v: unknown;
  label: string;
}
interface Field {
  kind: 'check' | 'radio' | 'select' | 'text' | 'agent';
  label: string;
  get(s: ZSettings): unknown;
  set(s: ZSettings, v: unknown): string | void;
  options?(s: ZSettings): Opt[];
  /** Linha de explicação embaixo (ou ao lado, na tela larga). */
  note?(s: ZSettings, app: App): string;
  agent?: Agent;
  /** Mostrar `(nesta sessão: …)`. */
  flag?(app: App): string | undefined;
}

const MINUTES = [1, 2, 5, 10, 15, 30, 60];

function agentFields(): Field[] {
  return [
    ...AGENTS.map((a): Field => ({
      kind: 'agent', label: a.label, agent: a.id,
      get: (s) => s.agents.enabled.includes(a.id),
      set: (s, v) => {
        const on = new Set(s.agents.enabled);
        if (v) on.add(a.id);
        else if (on.size === 1) return 'Pelo menos um agente fica no menu.';
        else on.delete(a.id);
        s.agents.enabled = AGENTS.map((x) => x.id).filter((x) => on.has(x));
        if (!s.agents.enabled.includes(s.agents.defaultMain)) s.agents.defaultMain = s.agents.enabled[0];
        if (s.agents.defaultWorker !== 'same' && !s.agents.enabled.includes(s.agents.defaultWorker)) s.agents.defaultWorker = 'same';
      },
    })),
    {
      kind: 'select', label: 'Agente principal padrão',
      get: (s) => s.agents.defaultMain,
      set: (s, v) => void (s.agents.defaultMain = v as Agent),
      options: (s) => s.agents.enabled.map((v) => ({ v, label: label(v) })),
      note: () => 'O menu do portal também muda este valor.',
    },
    {
      kind: 'select', label: 'Agente dos paralelos',
      get: (s) => s.agents.defaultWorker,
      set: (s, v) => void (s.agents.defaultWorker = v as Agent | 'same'),
      options: (s) => [...s.agents.enabled.map((v) => ({ v, label: label(v) })), { v: 'same', label: 'o mesmo do principal' }],
      note: (s) => (s.agents.defaultWorker === 'same' ? 'Ou um agente fixo para os paralelos.' : 'Outra opção: ‹ o mesmo do principal ›.'),
    },
  ];
}

function modelFields(a: Agent): Field[] {
  const m = (role: 'main' | 'worker', lbl: string): Field => ({
    kind: 'text', label: lbl,
    get: (s) => s.agents.models[a]?.[role] ?? '',
    set: (s, v) => {
      const t = String(v).trim();
      if (t && !/^[A-Za-z0-9._:/@[\]-]{1,120}$/.test(t)) return 'Nome de modelo com caracteres que a CLI não aceita.';
      s.agents.models[a] = { ...s.agents.models[a], [role]: t || undefined };
    },
    note: () => 'Nome do modelo como a CLI aceita. Vazio = padrão da CLI.',
  });
  return [
    { kind: 'check', label: 'Mostrar no menu do portal', get: (s) => s.agents.enabled.includes(a), set: agentFields().find((f) => f.agent === a)!.set },
    m('main', 'Modelo do principal'),
    m('worker', 'Modelo dos paralelos'),
  ];
}

const SECTIONS: Array<{ name: string; desc: string; fields: () => Field[]; foot?: (app: App) => string[] }> = [
  { name: 'Agentes', desc: 'menu do portal, padrão e modelos', fields: agentFields },
  {
    name: 'Comandos', desc: 'aprovação de comandos perigosos',
    fields: () => [
      ...([['review', 'Revisão por agente', 'Um revisor de comandos aprova ou recusa. Na dúvida, pergunta a você.'], ['ask', 'Perguntar', 'Você aprova cada um na tela de aprovações (a).'], ['auto', 'Sim automático', 'Libera tudo, menos catastrófico: esse sempre pergunta a você.']] as const).map(
        ([v, l, d]): Field => ({ kind: 'radio', label: l, get: (s) => s.guard.policy === v, set: (s) => void (s.guard.policy = v), note: () => d, flag: (app) => app.opts.sessionFlags?.policy }),
      ),
      {
        kind: 'select', label: 'Prazo para você aprovar',
        get: (s) => s.guard.approvalTimeoutSec,
        set: (s, v) => void (s.guard.approvalTimeoutSec = v as number),
        options: () => MINUTES.map((m) => ({ v: m * 60, label: `${m} min` })),
        note: () => 'Sem resposta no prazo, o comando é recusado.',
      },
      {
        kind: 'select', label: 'Comandos dos paralelos',
        get: (s) => s.workers.commands,
        set: (s, v) => void (s.workers.commands = v as 'guarded' | 'none'),
        options: () => [{ v: 'guarded', label: 'com guarda' }, { v: 'none', label: 'nenhum' }],
        note: (s) => (s.workers.commands === 'none' ? 'Os paralelos não rodam comandos.' : 'Ou ‹ nenhum ›: os paralelos não rodam comandos.'),
      },
      {
        kind: 'select', label: 'Onde os paralelos rodam',
        get: (s) => s.workers.target,
        set: (s, v) => void (s.workers.target = v as 'terminal' | 'container'),
        options: () => [{ v: 'terminal', label: 'terminal' }, { v: 'container', label: 'container' }],
        note: (s) => (s.workers.target === 'container'
          ? 'Docker/Podman e a imagem do sandbox/ são obrigatórios. Vale ao reabrir o zAgent.'
          : 'Ou ‹ container ›: isolado do que é seu (precisa de Docker; não roda no Termux).'),
      },
      {
        kind: 'select', label: 'Rede do container',
        get: (s) => s.workers.network,
        set: (s, v) => void (s.workers.network = v as 'open' | 'api'),
        options: () => [{ v: 'open', label: 'aberta' }, { v: 'api', label: 'só a API' }],
        note: (s) => (s.workers.network === 'api'
          ? 'Sem internet: só api.anthropic.com e workers.allowHosts, pelo zAgent. Só Docker Engine no Linux.'
          : 'Ou ‹ só a API ›: o agente não consegue mandar o código para outro lugar.'),
      },
    ],
    foot: (app) => (app.settings?.workers.target === 'container'
      ? ['A guarda evita acidentes. O container é a barreira contra um agente mal-intencionado.']
      : ['A guarda evita acidentes. Não protege contra um agente mal-intencionado.']),
  },
  {
    name: 'Limite', desc: 'agentes ao mesmo tempo',
    fields: () => [{
      kind: 'select', label: 'Agentes ao mesmo tempo',
      get: (s) => s.workers.maxConcurrent,
      set: (s, v) => void (s.workers.maxConcurrent = v as number),
      options: () => Array.from({ length: 12 }, (_, i) => ({ v: i + 1, label: String(i + 1) })),
      note: (_, app) => (app.opts.sessionFlags?.maxConcurrent ? 'A flag vale até fechar o zAgent.' : 'Somando todas as abas (1 a 12). Vale já: quem está na fila começa quando abrir vaga.'),
      flag: (app) => app.opts.sessionFlags?.maxConcurrent,
    }],
  },
  {
    name: 'Aparência', desc: 'cor do portal',
    fields: () => [{
      kind: 'select', label: 'Cor do portal',
      get: (s) => getTheme(s.ui.theme) === getTheme('portal') ? 'portal' : s.ui.theme,
      set: (s, v) => void (s.ui.theme = v as string),
      options: () => THEME_NAMES.map((v) => ({ v, label: getTheme(v).label })),
      note: () => 'Vale para o portal, o monitor e as abas do tmux. Muda na hora.',
    }],
    foot: (app) => [`Cores deste terminal: ${app.opts.colorInfo ?? ['sem cor', '16', '256', '24 bits'][app.opts.colorLevel ?? 3]}.`, 'Sem cor: abra o zAgent com NO_COLOR=1.'],
  },
  {
    name: 'Abas', desc: 'layout das abas do tmux',
    fields: () => [{
      kind: 'select', label: 'Layout',
      get: (s) => s.ui.layout,
      set: (s, v) => void (s.ui.layout = v as 'auto' | 'wide' | 'narrow'),
      options: () => [{ v: 'auto', label: 'automático' }, { v: 'wide', label: 'largo' }, { v: 'narrow', label: 'estreito' }],
      note: () => 'Automático: largo a partir de 110 colunas.',
    }],
    foot: () => ['Vale na próxima vez que você abrir o zAgent.'],
  },
];

export class SettingsView implements View {
  name = 'configurações';
  /** Seção aberta (-1 = lista de seções, só na tela estreita). */
  sec = -1;
  /** Agente com os modelos abertos. */
  models?: Agent;
  row = 0;
  secRow = 0;
  /** Tela larga: foco na coluna das seções. */
  left = false;
  edit?: TextField;
  savedAt = 0;
  info?: Partial<Record<Agent, { version?: string; installed: boolean }>>;
  focus = 1;
  private asked = false;
  private W = 80;
  private noInfo = false;

  constructor(open?: string) {
    const i = SECTIONS.findIndex((s) => s.name === open);
    if (i >= 0) this.sec = this.secRow = i;
  }

  modal() {
    return !!this.edit;
  }

  private fields(): Field[] {
    return this.models ? modelFields(this.models) : this.sec >= 0 ? SECTIONS[this.sec].fields() : [];
  }

  private value(f: Field, s: ZSettings): string {
    const v = f.get(s);
    return f.options?.(s).find((o) => o.v === v)?.label ?? String(v);
  }

  private agentInfo(a: Agent, wide: boolean): Seg[] {
    if (!this.info) return [seg('procurando…', 'muted')];
    if (this.noInfo) return [];
    const i = this.info[a];
    if (!i?.installed) return [seg('não instalado', 'warn')];
    const def = AGENTS.find((x) => x.id === a)!;
    return [seg(((i.version ?? '') + ' '.repeat(10)).slice(0, 10), 'muted'), ...(wide ? [seg(`guarda: ${def.guard}`, 'muted')] : [])];
  }

  /** Linhas dos campos da seção (com o escolhido em `selection`). */
  private fieldLines(app: App, s: ZSettings, W: number, ind: number): Line[] {
    const out: Line[] = [];
    const wide = W >= 70;
    const fs = this.fields();
    if (this.sec === 0 && !this.models) out.push(line([seg(' '.repeat(ind)), seg('Mostrar no menu do portal (espaço liga e desliga)')]));
    if (this.models) {
      const a = AGENTS.find((x) => x.id === this.models)!;
      const i = this.info?.[a.id];
      out.push(line([seg(' '.repeat(ind)), seg(`${a.label}${i?.version ? ' ' + i.version : ''} (comando ${a.bin})`)]), line([seg(' '.repeat(ind)), seg(`Guarda de comandos: ${a.guard}.`, 'muted')]), blank());
    }
    if (this.sec === 1 && !this.models) out.push(line([seg(' '.repeat(ind)), seg('Comandos perigosos dos agentes')]));
    fs.forEach((f, n) => {
      const on = n === this.row && !this.left;
      const head: Seg[] = [seg(' '.repeat(Math.max(0, ind - 2))), on ? seg('❯ ', 'accent') : seg('  ')];
      const back = on ? 'selection' : undefined;
      const lw = 26;
      if (n > 0 && f.kind !== fs[n - 1].kind && f.kind !== 'agent') out.push(blank());
      if (f.kind === 'agent') {
        const def = f.agent === s.agents.defaultMain ? [seg('  padrão', 'muted')] : [];
        out.push(line([...head, seg(f.get(s) ? '[x] ' : '[ ] '), seg((f.label + ' '.repeat(14)).slice(0, 14), 'fg', { bold: on }), ...this.agentInfo(f.agent!, wide), ...def], back));
        if (this.info && !this.noInfo && !this.info[f.agent!]?.installed) out.push(line([seg(' '.repeat(ind + 6)), seg('Instale com: ' + AGENTS.find((a) => a.id === f.agent)!.install, 'muted')]));
      } else if (f.kind === 'check') out.push(line([...head, seg((f.label + ' '.repeat(lw + 8)).slice(0, lw + 8)), seg(f.get(s) ? '[x]' : '[ ]')], back));
      else if (f.kind === 'radio') {
        out.push(line([...head, seg(f.get(s) ? '(*) ' : '( ) '), seg(f.label, on ? 'accent' : 'fg', { bold: on })], back));
        out.push(...para(f.note!(s, app), W, 'muted', ind + 4));
      } else if (f.kind === 'select') {
        const flag = f.flag?.(app);
        out.push(line([...head, seg((f.label + ' '.repeat(lw)).slice(0, lw)), seg(`‹ ${this.value(f, s)} ›`, on ? 'accent' : 'fg', { bold: on }), ...(flag ? [seg(`  (nesta sessão: ${clean(flag)})`, 'warn')] : [])], back));
        out.push(...para(f.note!(s, app), W, 'muted', ind + 2));
      } else {
        const lbl = seg((f.label + ' '.repeat(lw + 8)).slice(0, lw + 8));
        if (on && this.edit) out.push(line([...head, lbl, ...this.edit.render(W - ind - lw - 8).segs.slice(1)], back));
        else out.push(line([...head, lbl, seg(String(f.get(s)) || 'padrão da CLI', String(f.get(s)) ? 'fg' : 'muted')], back));
      }
      if (on) this.focus = out.length;
    });
    if (this.models) out.push(blank(), ...para(fs[this.row]?.note?.(s, app) ?? '', W, 'muted', ind));
    else for (const t of SECTIONS[this.sec]?.foot?.(app) ?? []) out.push(blank(), ...para(t, W, 'muted', ind));
    return out;
  }

  private sectionList(W: number, cols: number, focusOn: boolean): Line[] {
    return SECTIONS.map((sec, i) => {
      const on = i === this.secRow;
      const mark = on && (focusOn || cols === 0) ? seg('❯ ', 'accent') : on ? seg('❯ ', 'muted') : seg('  ');
      if (cols) return line([mark, seg((sec.name + ' '.repeat(cols)).slice(0, cols), 'fg', { bold: on })]);
      return line([mark, seg((sec.name + ' '.repeat(12)).slice(0, 12), 'fg', { bold: on }), seg(sec.desc, 'muted')], on ? 'selection' : undefined);
    });
  }

  render(app: App, W: number, H: number): Line[] {
    if (!this.asked) {
      this.asked = true;
      app.api.agentsInfo().then(
        (i) => ((this.info = i), app.changed()),
        () => ((this.info = {}), (this.noInfo = true), app.changed()),
      );
    }
    this.W = W;
    const s = app.settings;
    const saved = app.now() - this.savedAt < 2000 ? [seg('salvo', 'ok')] : [];
    const wide = W >= 90;
    if (wide && this.sec < 0) this.sec = this.secRow;
    const path = ['Configurações', ...(this.sec >= 0 ? [SECTIONS[this.sec].name] : []), ...(this.models ? [label(this.models)] : [])].join(' › ');
    const title = titleBar([seg(path, 'accent', { bold: true })], saved, W);
    const keys: KeyPair[] = this.edit ? [['enter', 'salvar'], ['esc', 'desfazer']]
      : wide ? [['↑↓', 'campo'], ['espaço', 'marcar'], ['←→', 'mudar'], ['enter', 'editar'], ['tab', 'seções'], ['esc', 'voltar']]
      : this.sec < 0 ? [['enter', 'abrir'], ['↑↓', 'escolher'], ['esc', 'voltar']]
      : this.sec === 0 && !this.models ? [['espaço', 'mostrar'], ['enter', 'modelos'], ['←→', 'mudar'], ['esc', 'voltar']]
      : this.models ? [['enter', 'editar'], ['espaço', 'marcar'], ['esc', 'voltar']]
      : this.sec === 1 ? [['espaço', 'escolher'], ['←→', 'mudar'], ['esc', 'voltar']]
      : [['←→', 'mudar'], ['esc', 'voltar']];
    const bar = keyBar(keys, W, { flash: app.flashNow });
    if (!s) return [title, line([seg(' Carregando as configurações…', 'muted')]), ...fill([], H - 3), bar];
    let body: Line[];
    const warn = app.settingsWarnings.length
      ? [...para(`! ${app.settingsWarnings.length} campo(s) inválido(s) voltaram ao padrão: ${app.settingsWarnings.map(clean).join('; ')}.`, W, 'warn'), ...para('O aviso some quando você salvar qualquer mudança.', W, 'muted', 3)]
      : [];
    if (!wide && this.sec < 0) {
      body = [...warn, ...this.sectionList(W, 0, true), blank(), ...para(`Arquivo: ${app.opts.settingsPath ?? '~/.zagent/settings.json'}`, W, 'muted')];
      this.focus = 1 + warn.length + this.secRow;
    } else if (!wide) body = this.fieldLines(app, s, W, 2);
    else {
      const left = this.sectionList(W, 12, this.left);
      const right = this.fieldLines(app, s, W - 16, 2);
      body = [...warn];
      for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const l = left[i] ?? line([seg(' '.repeat(14))]);
        const r = right[i];
        body.push(line([...l.segs, seg(' │', 'border'), ...(r ? r.segs : [])], r?.back));
      }
    }
    return [title, ...fill(body, H - 2), bar];
  }

  async key(app: App, k: Key): Promise<void> {
    const s = app.settings;
    if (!s) return k === 'esc' || k === 'q' ? this.back(app) : undefined;
    const fs = this.fields();
    const f = fs[this.row];
    if (this.edit) {
      const r = this.edit.key(k);
      if (r === 'esc') this.edit = undefined;
      if (r === 'enter' && f) {
        const v = this.edit!.value;
        this.edit = undefined;
        await this.save(app, f, v);
      }
      return;
    }
    const wide = this.W >= 90 && this.sec >= 0 && !this.models;
    if (k === 'tab' && wide) return void (this.left = !this.left);
    if (k === 'esc' || k === 'q') return this.back(app);
    if (this.sec < 0 || this.left) {
      if (k === 'up' || k === 'k') this.secRow = Math.max(0, this.secRow - 1);
      if (k === 'down' || k === 'j') this.secRow = Math.min(SECTIONS.length - 1, this.secRow + 1);
      if (this.left) {
        this.sec = this.secRow;
        this.row = 0;
      }
      if (k === 'enter' && !this.left) {
        this.sec = this.secRow;
        this.row = 0;
      }
      if (k === 'enter' && this.left) this.left = false;
      return;
    }
    if (k === 'up' || k === 'k') this.row = Math.max(0, this.row - 1);
    else if (k === 'down' || k === 'j') this.row = Math.min(fs.length - 1, this.row + 1);
    else if (!f) return;
    else if ((k === 'space' || k === ' ') && (f.kind === 'check' || f.kind === 'agent')) await this.save(app, f, !f.get(s));
    else if ((k === 'space' || k === ' ') && f.kind === 'radio') await this.save(app, f, true);
    else if ((k === 'left' || k === 'right') && f.kind === 'select') {
      const opts = f.options!(s);
      const i = opts.findIndex((o) => o.v === f.get(s));
      const n = Math.max(0, Math.min(opts.length - 1, i + (k === 'right' ? 1 : -1)));
      if (n !== i) await this.save(app, f, opts[n].v);
    } else if (k === 'enter' && f.kind === 'agent') {
      this.models = f.agent;
      this.row = 1;
    } else if (k === 'enter' && f.kind === 'text') this.edit = new TextField(String(f.get(s)));
  }

  private back(app: App) {
    if (this.models) {
      this.row = AGENTS.findIndex((a) => a.id === this.models);
      this.models = undefined;
    } else if (this.sec >= 0 && this.W < 90) this.sec = -1;
    else if (app.views.length > 1) app.pop();
    else app.done?.('quit');
  }

  /** Grava na hora. Falhou: o valor volta e a barra diz por quê. */
  private async save(app: App, f: Field, v: unknown) {
    const old = app.settings!;
    const next = structuredClone(old);
    const before = this.value(f, old);
    const refused = f.set(next, v);
    if (refused) return app.flash(refused);
    try {
      const r = await app.api.saveSettings(next);
      app.settings = r.settings;
      app.settingsWarnings = r.warnings;
      this.savedAt = app.now();
    } catch (e) {
      const code = (e as { code?: string }).code ?? clean(App.why(e));
      app.settings = old;
      app.flash(`✗ Não consegui salvar (${code}). Voltou para ${before || 'padrão da CLI'}.`, 5000);
    }
  }
}
