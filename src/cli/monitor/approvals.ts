// Fila global de aprovações (docs/design-tui.md, seção 5.2): comando com os invisíveis à mostra,
// motivo do revisor, prazo, aprovar (catastrófico pede `aprovar`), recusar e recusar com motivo.
import type { ApprovalView } from '../../core/hub/api';
import { sanitize } from '../../core/util/sanitize';
import { wrap } from '../../core/util/width';
import { blank, line, seg, spread, type Key, type Line, type Seg } from '../tui/screen';
import { clean, Confirm, fmtTime, kv, para, plural, TextField, keyBar, type KeyPair } from '../tui/widgets';
import { App, type View } from './app';
import { frame, ttl } from './views';
import { POLICY } from './main';
import { SettingsView } from '../settings/screen';

const MARK = /(\\u\{[0-9A-F]+\})/;

/** Comando com os marcadores `\u{…}` (sanitize com showInvisible). */
export const shownCommand = (a: ApprovalView) => sanitize(a.shown, { showInvisible: true });
export const countInvisible = (cmd: string) => cmd.split(MARK).filter((p, i) => i % 2 === 1).length;

/** Pedaços do texto com os marcadores em inverso e `warn`. */
const marked = (t: string): Seg[] => t.split(MARK).filter(Boolean).map((p) => (MARK.test(p) ? seg(p, 'warn', { inv: true }) : seg(p)));

/** Linhas do comando: ` 1│ ` numeradas quando há mais de uma linha (ou quebra), continuação sem número. */
export function commandLines(cmd: string, W: number): Line[] {
  const src = cmd.split('\n');
  const room = Math.max(8, W - 5);
  const pieces = src.map((l) => wrap(l, room));
  const numbered = src.length > 1 || pieces.some((p) => p.length > 1);
  const out: Line[] = [];
  pieces.forEach((ps, i) =>
    ps.forEach((p, j) => {
      const pre = numbered && j === 0 ? `${String(i + 1).padStart(2)}│ ` : '  │ ';
      out.push(line([seg(pre, 'muted'), ...marked(p)]));
    }),
  );
  return out;
}

export class ApprovalsView implements View {
  name = 'aprovações';
  sel = '';
  /** Pedidos vistos inteiros (enter): só esses podem ser aprovados quando o comando não cabe. */
  seen = new Set<string>();
  full = false;
  field?: TextField;
  confirm?: Confirm;
  focus = 1;

  modal() {
    return !!this.field || !!this.confirm;
  }

  private current(app: App): ApprovalView | undefined {
    const q = app.queue;
    return q.find((a) => a.id === this.sel) ?? q[0];
  }

  /** Linhas do pedido escolhido e se o comando foi cortado. */
  private openLines(app: App, a: ApprovalView, W: number, maxCmd: number): { lines: Line[]; cut: number } {
    const ag = app.agents.find((x) => x.id === a.agentId);
    const out: Line[] = [];
    out.push(...kv('motivo', a.reasons.map(clean).join('; ') || '—', W, 9));
    const rv = a.reviewer;
    const rtext = rv
      ? `${rv.verdict === 'DUVIDA' ? 'em dúvida' : rv.verdict === 'APROVA' ? 'aprovou' : 'recusou'}: "${clean(rv.motivo)}"`
      : a.level === 'catastrophic' ? 'não decide comandos catastróficos' : '';
    if (rtext) out.push(...kv('revisor', rtext, W, 9));
    // Sempre a pasta do pedido (vale para pedidos de outros projetos): relativa ao projeto na tela
    // estreita, com ~ na larga.
    const cwd = a.cwd ?? ag?.cwd;
    if (cwd) {
      const proj = app.projects.find((p) => p.id === a.projectId)?.path;
      const home = process.env.HOME;
      const isol = a.isolated ?? ag?.isolated ?? true;
      const p = W < 80 && proj && isol && cwd.startsWith(proj + '/') ? cwd.slice(proj.length + 1)
        : home && (cwd === home || cwd.startsWith(home + '/')) ? '~' + cwd.slice(home.length) : cwd;
      out.push(...kv('pasta', clean(p) + (isol ? '' : ' (sem isolamento)'), W, 9, 2, 'accent2'));
    }
    const cmd = shownCommand(a);
    const cl = commandLines(cmd, W);
    const shown = this.full ? cl : cl.slice(0, maxCmd);
    out.push(...shown);
    const inv = countInvisible(cmd);
    if (inv) out.push(...para(`O comando tem ${plural(inv, 'caractere invisível ou de controle', 'caracteres invisíveis ou de controle')}, mostrados como \\u{…}. Leia com atenção.`, W, 'warn', 2, [seg('! ', 'warn')]));
    const cut = cl.length - shown.length;
    if (cut) out.push(...para(`… mais ${plural(cut, 'linha', 'linhas')}. Tecle enter para ver o comando inteiro antes de aprovar.`, W, 'muted', 2));
    return { lines: out, cut };
  }

  private head(app: App, a: ApprovalView, W: number, on: boolean): Line {
    const proj = clean(app.projects.find((p) => p.id === a.projectId)?.name);
    const left: Seg[] = [on ? seg('❯ ', 'accent') : seg('  ')];
    if (a.level === 'catastrophic') left.push(seg('!! CATASTRÓFICO', 'catastrophic', { bold: true, inv: true }));
    else left.push(seg('! PERIGOSO', 'danger', { bold: true }));
    left.push(seg('  '), seg(clean(a.agentName), 'fg', { bold: true }), seg('  ' + proj, 'muted'));
    const left2 = a.expiresAt - app.now();
    const right = [seg(`recusa em ${fmtTime(left2)}`, left2 <= 60_000 ? 'warn' : 'muted')];
    const l = spread(left, right, W - 1, on ? 'selection' : undefined);
    return line([...l.segs, seg(' ')], on ? 'selection' : undefined);
  }

  render(app: App, W: number, H: number): Line[] {
    const q = app.queue;
    const n = q.length;
    const t = ttl('Aprovações', n ? `${n} esperando você${W >= 80 ? ', de todas as abas' : ''}` : '');
    if (app.conn === 'down')
      return frame(app, W, H, ttl('Aprovações'), [line([seg(' '), seg('✗ Sem conexão com o hub.', 'error')]), ...para('Sem o hub, comandos perigosos são recusados. Tentando reconectar…', W)], [['esc', 'voltar']]);
    if (!n) {
      const pol = app.settings?.guard.policy ?? 'review';
      const how =
        pol === 'review' ? 'O revisor de comandos decide primeiro; você só responde quando ele fica em dúvida ou quando o comando é catastrófico.'
        : pol === 'ask' ? 'Você aprova cada comando perigoso aqui.'
        : 'Comandos perigosos passam sozinhos; catastróficos sempre perguntam a você.';
      return frame(app, W, H, ttl('Aprovações'), [
        ...para('Nenhum comando esperando você.', W), blank(),
        ...para(`Política: ${POLICY[pol]}. ${how} Mude em Configurações › Comandos (tecla ,).`, W), blank(),
        ...para('Pedidos do agente principal aparecem no próprio agente, na aba do projeto.', W, 'muted'),
      ], [['esc', 'voltar'], [',', 'configurações']]);
    }
    const cur = this.current(app)!;
    this.sel = cur.id;
    // Parte de baixo: campo de motivo, confirmação de nível 3 ou barra de teclas.
    let bottom: Line[];
    if (this.field) bottom = [...para(`Motivo da recusa (o agente ${clean(cur.agentName)} recebe este texto):`, W), this.field.render(W), keyBar([['enter', 'recusar'], ['esc', 'voltar'], ['ctrl+u', 'limpar']], W)];
    else if (this.confirm) {
      const why = cur.reasons[0] ? `: ${clean(cur.reasons[0])}` : '';
      bottom = [
        ...para(W >= 80 ? `Comando catastrófico${why}. Para aprovar mesmo assim, digite aprovar e tecle enter:` : 'Comando catastrófico. Para aprovar, digite aprovar:', W),
        this.confirm.field!.render(W),
        ...(this.confirm.hint ? [line([seg(' '), seg(this.confirm.hint, 'warn')])] : []),
        keyBar([['enter', 'confirmar'], ['esc', 'cancelar']], W, { help: false }),
      ];
    } else {
      const keys: KeyPair[] = W >= 80
        ? [['1', 'aprovar'], ['2', 'recusar'], ['3', 'recusar com motivo'], ['↑↓', 'pedido'], ['enter', 'comando inteiro'], ['esc', 'voltar']]
        : [['1', 'aprovar'], ['2', 'recusar'], ['3', 'com motivo'], ['esc', 'voltar']];
      bottom = [keyBar(keys, W, { flash: app.flashNow })];
    }
    const room = H - 1 - bottom.length;
    const others = q.filter((a) => a.id !== cur.id).length * 2;
    const fixed = 1 + 5; // cabeça e as linhas de motivo, revisor e pasta (aprox.)
    const { lines: open, cut } = this.openLines(app, cur, W, Math.max(1, room - fixed - Math.min(others, 6)));
    this.cut = cut;
    const body: Line[] = [];
    for (const a of q) {
      body.push(this.head(app, a, W, a.id === cur.id));
      if (a.id === cur.id) {
        this.focus = body.length;
        body.push(...open, ...(q.length > 1 ? [blank()] : []));
      } else body.push(commandLines(shownCommand(a), W)[0]);
    }
    // O pedido escolhido fica visível: a janela começa nele quando ele não cabe.
    return frame(app, W, H, t, body, [], { bottom, top: this.focus - 1 > room - 4 ? this.focus - 1 : 0 });
  }
  private cut = 0;

  async key(app: App, k: Key): Promise<void> {
    const cur = this.current(app);
    if (this.field && cur) {
      const r = this.field.key(k);
      if (r === 'esc') this.field = undefined;
      if (r === 'enter') {
        const why = this.field!.value.trim();
        this.field = undefined;
        await this.answer(app, cur, false, why ? `Recusado. ${clean(cur.agentName)} recebeu o motivo.` : undefined, why || undefined);
      }
      return;
    }
    if (this.confirm && cur) {
      const r = this.confirm.key(k, app.now());
      if (r === 'no') this.confirm = undefined;
      if (r === 'yes') {
        this.confirm = undefined;
        await this.answer(app, cur, true);
      }
      return;
    }
    const q = app.queue;
    const i = q.findIndex((a) => a.id === cur?.id);
    switch (k) {
      case 'esc': case 'q': return app.pop();
      case 'up': case 'k': if (i > 0) this.pick(q[i - 1].id); return;
      case 'down': case 'j': if (i >= 0 && i < q.length - 1) this.pick(q[i + 1].id); return;
      case ',': return app.push(new SettingsView('Comandos'));
    }
    if (!cur) return;
    if (k === 'enter') {
      this.full = !this.full;
      this.seen.add(cur.id);
    } else if (k === '1') {
      if (this.cut && !this.seen.has(cur.id)) return app.flash('Veja o comando inteiro antes de aprovar (enter).');
      if (cur.level === 'catastrophic') this.confirm = new Confirm(3, 'aprovar', app.now());
      else await this.answer(app, cur, true);
    } else if (k === '2') await this.answer(app, cur, false);
    else if (k === '3') this.field = new TextField();
  }

  private pick(id: string) {
    this.sel = id;
    this.full = false;
  }

  private async answer(app: App, a: ApprovalView, allow: boolean, msg?: string, reason?: string) {
    const cmd = clean(a.shown.split('\n')[0]);
    let ok = false;
    try {
      ok = reason === undefined ? await app.api.answerApproval(a.id, allow) : await app.api.answerApproval(a.id, allow, reason);
    } catch (e) {
      return app.flash(`✗ ${clean(App.why(e))}`);
    }
    // A fila muda pelo evento do hub; tira já daqui para não responder duas vezes e passa ao próximo.
    const q = app.queue;
    const i = q.findIndex((x) => x.id === a.id);
    this.sel = (q[i + 1] ?? q[i - 1])?.id ?? '';
    app.approvals = app.approvals.filter((x) => x.id !== a.id);
    this.full = false;
    if (!ok) return app.flash('Esse pedido já foi respondido em outra aba.');
    app.flash(msg ?? (allow ? `✓ Aprovado: ${cmd} (${clean(a.agentName)}).` : `Recusado: ${cmd} (${clean(a.agentName)}).`));
  }
}
