// Telas do git (docs/design-tui.md, seções 5.3 a 5.6): diff, juntar com prévia, apagar e limpeza.
import type { CleanItem, CleanPlan, DiffResult, MergePreview } from '../../core/hub/api';
import type { AgentSnapshot } from '../../core/types';
import { sanitize } from '../../core/util/sanitize';
import { wrap } from '../../core/util/width';
import { blank, line, seg, spread, type Key, type Line, type Seg } from '../tui/screen';
import { clean, Confirm, fmtInt, keyBar, para, plural, windowed, type KeyPair } from '../tui/widgets';
import { App, type View } from './app';
import { MainView } from './main';
import { frame, scrollKey, ttl } from './views';

const why = (e: unknown) => clean(App.why(e));

// ---------- diff ----------

interface DiffFile {
  path: string;
  add: number;
  del: number;
  note: string;
  lines: string[];
}

/** Separa o texto do `git diff` em arquivos, com contagem e nota (novo, apagado, renomeado, binário). */
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let f: DiffFile | undefined;
  for (const l of text.split('\n')) {
    const m = /^diff --git a\/(.*) b\/(.*)$/.exec(l);
    if (m) {
      f = { path: m[2], add: 0, del: 0, note: '', lines: [] };
      files.push(f);
      continue;
    }
    if (!f) continue;
    if (l.startsWith('new file mode')) f.note = 'novo';
    else if (l.startsWith('deleted file mode')) f.note = 'apagado';
    else if (l.startsWith('rename from ')) f.note = `renomeado de ${l.slice(12)}`;
    else if (l.startsWith('Binary files')) f.note = 'binário, não mostrado';
    else if (/^(index |--- |\+\+\+ |similarity |rename to |old mode|new mode)/.test(l)) continue;
    else if (l.startsWith('@@') || l.startsWith(' ') || l === '') f.lines.push(l);
    else if (l.startsWith('+')) (f.add++, f.lines.push(l));
    else if (l.startsWith('-')) (f.del++, f.lines.push(l));
  }
  return files;
}

/** Tab vira espaços até a próxima coluna múltipla de 4 (seção 5.3). */
const expandTabs = (s: string) => {
  let out = '';
  for (const ch of s) out += ch === '\t' ? ' '.repeat(4 - (out.length % 4)) : ch;
  return out;
};

export class DiffView implements View {
  name = 'diff';
  top = 0;
  state: 'loading' | 'ok' | 'error' = 'loading';
  err = '';
  res?: DiffResult;
  files: DiffFile[] = [];
  private starts: number[] = [];
  private started = false;
  constructor(private agent: AgentSnapshot) {}

  private async load(app: App) {
    try {
      this.res = await app.api.diff(app.pid, this.agent.id);
      this.files = parseDiff(sanitize(this.res.text, { keepTab: true }));
      this.state = 'ok';
    } catch (e) {
      this.state = 'error';
      this.err = why(e);
    }
    app.changed();
  }

  private body(W: number): Line[] {
    const out: Line[] = [];
    this.starts = [];
    for (const f of this.files) {
      this.starts.push(out.length);
      const stat = [f.add ? `+${f.add}` : '', f.del ? `-${f.del}` : ''].filter(Boolean).join(' ');
      out.push(line([seg(' '), seg(clean(f.path), 'fg', { bold: true }), seg((stat ? '  ' + stat : '') + (f.note ? '  ' + f.note : ''), 'muted')]));
      if (f.note.startsWith('binário')) continue;
      for (const raw of f.lines) {
        const l = expandTabs(raw);
        const role = l.startsWith('@@') ? 'muted' : l[0] === '+' ? 'ok' : l[0] === '-' ? 'error' : 'fg';
        // O sinal fica na coluna 1, sem depender de cor.
        wrap(l || ' ', W - 3).forEach((p, i) => out.push(line(i ? [seg(' '), seg('↳ ', 'muted'), seg(p, role)] : [seg(' '), seg(p, role)])));
      }
    }
    return out;
  }

  render(app: App, W: number, H: number): Line[] {
    if (!this.started) {
      this.started = true;
      if (!this.agent.branch || ['queued', 'waiting', 'preparing'].includes(this.agent.status) && !this.agent.startedAt) this.state = 'ok';
      else void this.load(app);
    }
    const nm = clean(this.agent.name);
    const back: KeyPair[] = [['esc', 'voltar']];
    if (!this.res && this.state === 'ok') return frame(app, W, H, ttl('Diff', nm), para(`${nm} ainda não começou: não há o que comparar.`, W), back);
    if (this.state === 'loading') return frame(app, W, H, ttl('Diff', nm), [line([seg(' Gerando o diff…', 'muted')])], back);
    if (this.state === 'error') return frame(app, W, H, ttl('Diff', nm), [line([seg(' '), seg('✗ Não consegui gerar o diff. O git respondeu:', 'error')]), ...para(this.err, W, 'fg', 3)], back);
    const r = this.res!;
    if (!this.files.length) return frame(app, W, H, ttl('Diff', nm), para(`Sem mudanças: ${clean(r.branch)} é igual a ${clean(r.base)}.`, W), back);
    // Totais do hub (contam também o que o corte de linhas deixou de fora); sem eles, os do texto.
    const stats = r.files?.length ? r.files : this.files;
    const add = stats.reduce((n, f) => n + Math.max(0, f.add), 0);
    const del = stats.reduce((n, f) => n + Math.max(0, f.del), 0);
    const nFiles = stats.length;
    const nUnc = r.uncommitted?.length ?? 0;
    const warn = nUnc ? para(`! ${plural(nUnc, 'arquivo com mudanças sem commit não aparece', 'arquivos com mudanças sem commit não aparecem')} aqui.`, W, 'warn') : [];
    const body = [...warn, ...this.body(W)];
    this.starts = this.starts.map((s) => s + warn.length);
    if (r.truncated) body.push(...para(`! Diff cortado em ${fmtInt(r.lines)} linhas. Veja tudo com:`, W, 'warn'), ...para(`git diff ${clean(r.base)}...${clean(r.branch)}`, W, 'fg', 3));
    const room = H - 2;
    const win = windowed(body, this.top, room);
    this.top = win.top;
    const fi = this.starts.filter((s) => s <= this.top).length || 1;
    const t = ttl('Diff', nm, plural(nFiles, 'arquivo', 'arquivos'), `+${fmtInt(add)} -${fmtInt(del)}`, `desde ${clean(r.base)}`, W >= 80 ? `arquivo ${fi} de ${this.files.length}` : '');
    const keys: KeyPair[] = [['↑↓', 'rolar'], ...(W >= 80 ? [['PgUp PgDn', 'página'], ['g G', 'início e fim']] as KeyPair[] : []), ['tab', 'arquivo'], ['M', 'juntar'], ['esc', 'voltar']];
    return frame(app, W, H, t, win.lines, keys);
  }

  key(app: App, k: Key) {
    if (k === 'esc' || k === 'q') return app.pop();
    if (k === 'M') return void app.views[0].key(app, 'M');
    if (k === 'tab') this.top = this.starts.find((s) => s > this.top) ?? this.top;
    else if (k === 'shift-tab') this.top = [...this.starts].reverse().find((s) => s < this.top) ?? 0;
    else {
      const t = scrollKey(k, this.top, 10);
      if (t !== undefined) this.top = t;
    }
  }
}

// ---------- juntar ----------

export class MergeView implements View {
  name = 'juntar';
  state: 'loading' | 'blocked' | 'preview' | 'merging' | 'done' | 'conflict' | 'error' = 'loading';
  pv?: MergePreview;
  msg = '';
  hash = '';
  conflicts: string[] = [];
  c?: Confirm;
  private started = false;
  constructor(private agent: AgentSnapshot) {}

  modal() {
    return this.state === 'preview';
  }

  private async load(app: App) {
    try {
      this.pv = await app.api.mergePreview(app.pid, this.agent.id);
      this.state = this.pv.blocked ? 'blocked' : 'preview';
      this.c = new Confirm(2, '', app.now());
    } catch (e) {
      this.state = 'error';
      this.msg = why(e);
    }
    app.changed();
  }

  render(app: App, W: number, H: number): Line[] {
    if (!this.started) {
      this.started = true;
      void this.load(app);
    }
    const nm = clean(this.agent.name);
    const target = clean(this.pv?.target);
    const branch = clean(this.pv?.branch ?? this.agent.branch);
    const t = ttl(`Juntar ${nm}${target ? ` em ${target}` : ''}`);
    const back: KeyPair[] = [['esc', 'voltar']];
    const err = (first: string, rest: string[] = []): Line[] => [...para(first.replace(/^✗ /, ''), W, 'error', 1, [seg('✗ ', 'error')]), ...rest.flatMap((r) => para(r, W, 'fg', 3))];
    switch (this.state) {
      case 'loading':
        return frame(app, W, H, t, [line([seg(' Preparando a prévia…', 'muted')])], back);
      case 'merging':
        return frame(app, W, H, t, [line([seg(` Juntando ${branch} em ${target}…`, 'muted')])], back);
      case 'error':
        return frame(app, W, H, t, err(`✗ O git falhou ao juntar: ${this.msg}. Confira com git status.`), back);
      case 'blocked':
        return frame(app, W, H, t, err(`✗ Não dá para juntar: ${clean(this.pv!.blocked)}`), back);
      case 'done':
        return frame(app, W, H, t, [
          line([seg(' '), seg(`✓ ${nm} juntado em ${target} (merge ${this.hash}).`, 'ok')]),
          ...para('Nada foi enviado (sem push).', W, 'fg', 3), blank(),
          ...para(`A branch ${branch} e o worktree não são mais necessários. D apaga os dois.`, W),
        ], [['D', 'apagar'], ['esc', 'voltar']]);
      case 'conflict':
        return frame(app, W, H, ttl(`Conflito ao juntar ${nm}`), [
          ...err(`✗ Juntar ${branch} em ${target} deu conflito em ${plural(this.conflicts.length, 'arquivo', 'arquivos')}. O zAgent desfez tudo (git merge --abort).`, [`${target} está como antes.`]),
          ...this.conflicts.map((f) => line([seg('     ' + clean(f))])), blank(),
          line([seg(' '), seg('O que fazer', 'fg', { bold: true })]),
          line([seg('   '), seg('m    ', 'accent2'), seg(`pedir ao ${nm} para resolver (mensagem pronta)`)]),
          line([seg('   '), seg('D    ', 'accent2'), seg(`apagar a branch e o worktree de ${nm}`)]),
          line([seg('   '), seg('esc  ', 'accent2'), seg('voltar sem mudar nada')]),
        ], [['m', 'pedir ao agente'], ['D', 'apagar'], ['esc', 'voltar']]);
    }
    const pv = this.pv!;
    const stats = pv.fileStats ?? [];
    const sum = (k: 'add' | 'del') => stats.reduce((n, f) => n + Math.max(0, f[k]), 0);
    const body: Line[] = [
      line([seg(' '), seg('De       ', 'muted'), seg(branch, 'accent2'), seg(`  (${plural(pv.commits.length, 'commit', 'commits')}${stats.length ? `, +${fmtInt(sum('add'))} -${fmtInt(sum('del'))}` : ''})`, 'muted')]),
      line([seg(' '), seg('Para     ', 'muted'), seg(target, 'accent2'), seg(', a branch atual do projeto')]),
      line([seg(' '), seg('Comando  ', 'muted'), seg(`git merge --no-ff ${branch}`)]),
      blank(),
      line([seg(' '), seg('Commits', 'fg', { bold: true })]),
      ...pv.commits.map((c) => line([seg('   '), seg(clean(c.hash).slice(0, 7), 'accent2'), seg('  ' + clean(c.subject))])),
      line([seg(' '), seg('Arquivos', 'fg', { bold: true })]),
      ...pv.files.map((f, i) => {
        const st = stats[i];
        const num = !st ? '' : st.add < 0 ? 'binário' : [st.add ? `+${st.add}` : '', st.del ? `-${st.del}` : ''].filter(Boolean).join(' ');
        return spread([seg('   ' + clean(f))], num ? [seg(num, 'muted')] : [], W - 1);
      }),
      ...(pv.uncommitted?.length ? [blank(), ...para(`! ${plural(pv.uncommitted.length, 'arquivo sem commit', 'arquivos sem commit')} no worktree de ${nm} não ${pv.uncommitted.length === 1 ? 'entra' : 'entram'} no juntar.`, W, 'warn')] : []),
      blank(),
      line([seg(' Não faz push: tudo fica só na sua máquina.')]),
    ];
    const bottom = [...(this.c?.hint ? [line([seg(' '), seg(this.c.hint, 'warn')])] : []), keyBar([['s', 'juntar'], ['d', 'ver diff'], ['n', 'cancelar']], W, { flash: app.flashNow })];
    return frame(app, W, H, t, body, [], { bottom });
  }

  async key(app: App, k: Key): Promise<void> {
    if (this.state === 'conflict') {
      if (k === 'm') {
        const main = app.views[0] as MainView;
        app.views = [main];
        const txt = `Juntar em ${clean(this.pv?.target)} deu conflito em ${this.conflicts.map(clean).join(' e ')}. Traga ${clean(this.pv?.target)} para a sua branch (git merge ${clean(this.pv?.target)}), resolva os conflitos e faça commit.`;
        return main.openMsg(app, this.agent, txt);
      }
      if (k === 'D') return this.toRemove(app);
      if (k === 'esc' || k === 'q') return app.pop();
      return;
    }
    if (this.state === 'done' && k === 'D') return this.toRemove(app);
    if (this.state !== 'preview') {
      if (k === 'esc' || k === 'q') app.pop();
      return;
    }
    if (k === 'q') return app.pop();
    if (k === 'd') return app.push(new DiffView(this.agent));
    if (k === 'ctrl-c') return app.pop();
    const r = this.c!.key(k, app.now());
    if (r === 'no') return app.pop();
    if (r !== 'yes') return;
    this.state = 'merging';
    app.changed();
    try {
      const res = await app.api.merge(app.pid, this.agent.id);
      if (res.ok) {
        this.state = 'done';
        this.hash = clean(res.commit).slice(0, 7);
        app.merged.set(this.agent.id, { base: clean(res.target), hash: this.hash });
      } else if (res.conflicts?.length) {
        this.state = 'conflict';
        this.conflicts = res.conflicts;
      } else {
        this.state = 'error';
        this.msg = clean(res.reason);
      }
    } catch (e) {
      this.state = 'error';
      this.msg = why(e);
    }
  }

  private toRemove(app: App) {
    app.pop();
    app.push(new RemoveView(this.agent));
  }
}

// ---------- apagar ----------

export class RemoveView implements View {
  name = 'apagar';
  state: 'loading' | 'ask' | 'error' = 'loading';
  item?: CleanItem;
  commits: string[] = [];
  c?: Confirm;
  msg = '';
  private started = false;
  constructor(private agent: AgentSnapshot) {}

  modal() {
    return this.state === 'ask';
  }
  /** Juntada e sem mudanças: nível 2. O resto: nível 3, digitando o nome. */
  get safe() {
    return this.shared || (!!this.item && this.item.merged && !this.item.dirty);
  }
  /** Sem isolamento (pasta sem git ou --no-isolate): não há worktree nem branch; só o card sai. */
  get shared() {
    return !this.agent.isolated || !this.agent.branch;
  }

  private async load(app: App) {
    if (this.shared) {
      this.state = 'ask';
      this.c = new Confirm(2, '', app.now());
      return app.changed();
    }
    try {
      const plan = await app.api.cleanPlan(app.pid);
      this.item = plan.items.find((i) => i.agentId === this.agent.id || (!!this.agent.branch && i.branch === this.agent.branch));
      if (!this.safe && this.agent.branch) {
        try {
          this.commits = (await app.api.mergePreview(app.pid, this.agent.id)).commits.map((c) => clean(c.hash).slice(0, 7));
        } catch {
          /* sem a lista, a tela diz só que a branch não foi juntada */
        }
      }
      this.state = 'ask';
      this.c = this.safe ? new Confirm(2, '', app.now()) : new Confirm(3, clean(this.agent.name), app.now());
    } catch (e) {
      this.state = 'error';
      this.msg = why(e);
    }
    app.changed();
  }

  render(app: App, W: number, H: number): Line[] {
    if (!this.started) {
      this.started = true;
      void this.load(app);
    }
    const nm = clean(this.agent.name);
    const t = ttl(`Apagar ${nm}`);
    if (this.state === 'loading') return frame(app, W, H, t, [line([seg(' Conferindo a branch…', 'muted')])], [['esc', 'voltar']]);
    if (this.state === 'error') return frame(app, W, H, t, para(`✗ Não consegui apagar ${nm}: ${this.msg}.`, W, 'error'), [['esc', 'voltar']]);
    const it = this.item;
    const dir = shortDir(it?.worktree ?? `.zagent/worktrees/${nm}`);
    const branch = clean(it?.branch ?? this.agent.branch ?? '');
    const c = this.c!;
    if (this.shared) {
      const body = [
        line([seg(' '), seg(`Tirar ${nm} do monitor?`, 'fg', { bold: true })]),
        ...para('Os arquivos na pasta do projeto ficam como estão.', W),
        blank(),
        ...para(c.hint || 's apaga, n cancela.', W, c.hint ? 'warn' : 'fg'),
      ];
      return frame(app, W, H, t, body, [['s', 'apagar'], ['n', 'cancelar']], { help: false, right: [] });
    }
    if (this.safe) {
      const body = [
        line([seg(' '), seg(`Apagar o trabalho de ${nm}?`, 'fg', { bold: true })]),
        line([seg('   '), seg('pasta   ', 'muted'), seg(dir, 'accent2')]),
        line([seg('   '), seg('branch  ', 'muted'), seg(branch, 'accent2'), seg(' (já juntada)', 'muted')]),
        ...para('O card sai do monitor. Nada fora de .zagent/ muda.', W),
        blank(),
        ...para(c.hint || 's apaga, n cancela.', W, c.hint ? 'warn' : 'fg'),
      ];
      return frame(app, W, H, t, body, [['s', 'apagar'], ['n', 'cancelar']], { help: false, right: [] });
    }
    const lose: Line[] = [];
    if (!it || !it.merged)
      lose.push(...para(this.commits.length ? `${plural(this.commits.length, 'commit', 'commits')}: ${this.commits.join(', ')}` : it?.commits ? `${plural(it.commits, 'commit', 'commits')} só nessa branch` : 'os commits que só existem nessa branch', W, 'fg', 3));
    if (it?.dirty) lose.push(...para(`${plural(it.uncommittedFiles, 'arquivo mudado e não salvo', 'arquivos mudados e não salvos')} no worktree`, W, 'fg', 3));
    const body = [
      ...para(`! ${branch || nm} NÃO foi juntada. Você vai perder:`, W, 'danger'),
      ...lose,
      ...para(`Apaga a pasta ${dir}${branch ? ` e a branch ${branch}` : ''}.`, W),
      ...para('Não dá para desfazer.', W),
      blank(),
      ...para(`Para confirmar, digite o nome do agente (${nm}):`, W),
      c.field!.render(W),
      ...(c.hint ? [line([seg(' '), seg(c.hint, 'warn')])] : []),
    ];
    return frame(app, W, H, t, body, [['enter', 'apagar'], ['esc', 'cancelar']], { help: false, right: [] });
  }

  async key(app: App, k: Key): Promise<void> {
    if (this.state !== 'ask') {
      if (k === 'esc' || k === 'q') app.pop();
      return;
    }
    const r = this.c!.key(k, app.now());
    if (r === 'no') return app.pop();
    if (r !== 'yes') return;
    const nm = clean(this.agent.name);
    app.pop();
    try {
      await app.api.remove(app.pid, this.agent.id, { force: !this.safe });
      app.agents = app.agents.filter((a) => a.id !== this.agent.id);
      app.flash(this.shared ? `✓ ${nm} apagado.` : `✓ ${nm} apagado: pasta e branch ${clean(this.item?.branch ?? this.agent.branch ?? '')}.`);
    } catch (e) {
      app.flash(`✗ Não consegui apagar ${nm}: ${why(e)}.`, 6000);
    }
  }
}

/** Caminho a partir de `.zagent/`. */
const shortDir = (p: string) => clean(p).replace(/^.*?(\.zagent\/)/, '$1');

