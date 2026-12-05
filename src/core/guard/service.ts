// Serviço da guarda no hub: decide os comandos dos agentes paralelos (política, revisor, fila de
// aprovações com prazo) e grava cada decisão na auditoria.
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { classify } from './classify';
import { showCommand } from './display';
import { decide } from './policy';
import type { Reviewer } from './reviewer';
import type { ApprovalSource, ApprovalView, AuditEntry, Level, Policy, ReviewingView, ReviewResult } from './types';

const PESO: Record<Level, number> = { safe: 0, dangerous: 1, catastrophic: 2 };

export interface GuardCheck {
  projectId: string;
  agentId: string;
  agentName: string;
  command: string;
  /** Pasta do agente: serve de cwd e de raiz (agentRoot) na classificação. */
  cwd: string;
  isolated: boolean;
  /** Pasta atual de verdade, se quem chamou souber (o plugin do OpenCode manda). Só pode piorar o nível. */
  realCwd?: string;
  /**
   * Veio de um pedido de aprovação do hook ou do plugin, que já classificaram com o cwd real.
   * Aqui o cwd pode ser outro (o agente fez `cd`), então o nível nunca cai abaixo do que fez o hook pedir;
   * se cair, quem decide é você (o revisor veria a pasta errada).
   */
  asked?: boolean;
}

export interface GuardDecision {
  allow: boolean;
  /** Motivo que volta ao agente quando recusado. */
  message: string;
}

export interface GuardServiceOptions {
  /** Política fixa ou por projeto. */
  policy: Policy | ((projectId: string) => Policy);
  /** Prazo da fila; sem resposta = recusa. Padrão 600 s. */
  approvalTimeoutSec?: number;
  /** Sem revisor, a política `review` cai para a fila. */
  reviewer?: Reviewer | null;
  /** Onde vai cada decisão (o hub grava em `<projeto>/.zagent/state/guard.jsonl`). */
  audit?: (e: AuditEntry) => void;
  home?: string;
}

interface Pending {
  view: ApprovalView;
  resolve: (allow: boolean, by: 'usuario' | 'prazo', reason?: string) => void;
}

/** Escritor de auditoria em JSONL (uma decisão por linha, arquivo 0600). */
export function auditFile(path: string): (e: AuditEntry) => void {
  return (e) => {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, JSON.stringify(e) + '\n', { mode: 0o600 });
  };
}

export class GuardService implements ApprovalSource {
  private queue = new Map<string, Pending>();
  private listeners = new Set<() => void>();
  private inReview = new Map<string, ReviewingView>();

  constructor(private o: GuardServiceOptions) {}

  async check(c: GuardCheck): Promise<GuardDecision> {
    const policy = typeof this.o.policy === 'function' ? this.o.policy(c.projectId) : this.o.policy;
    const at = (cwd: string) => classify(c.command, { cwd, agentRoot: c.cwd, isolated: c.isolated, home: this.o.home ?? homedir(), platform: process.platform === 'win32' ? 'win32' : 'posix' });
    const own = at(c.cwd);
    let v = own;
    if (c.realCwd && c.realCwd !== c.cwd) {
      const r = at(c.realCwd);
      if (PESO[r.level] > PESO[v.level]) v = { level: r.level, reasons: [`na pasta atual (${c.realCwd})`, ...r.reasons] };
    }
    // O hook (e o plugin) pedem a partir de `dangerous`, em qualquer política: pedido = pelo menos isso.
    if (c.asked && PESO[v.level] < PESO.dangerous) v = { level: 'dangerous', reasons: ['a guarda pediu aprovação numa pasta diferente da do agente', ...v.reasons] };
    // Outra pasta conhecida deu nível maior que a do agente: o revisor veria a pasta errada; decide você.
    const raised = PESO[v.level] > PESO[own.level];
    const shown = showCommand(c.command, 500);
    const done = (allow: boolean, by: AuditEntry['by'], message = '') => {
      try {
        this.o.audit?.({ at: new Date().toISOString(), projectId: c.projectId, agent: c.agentName, shown, level: v.level, reason: v.reasons[0], decision: allow ? 'allow' : 'deny', by });
      } catch { /* auditoria não decide nada */ }
      return { allow, message };
    };

    const action = raised ? 'queue' : decide(v.level, policy, 'worker');
    if (action === 'pass') return done(true, 'politica');
    let review: ReviewResult | undefined;
    if (action === 'review' && this.o.reviewer) {
      const level = v.level as 'dangerous';
      const rid = randomBytes(8).toString('hex');
      this.inReview.set(rid, { id: rid, projectId: c.projectId, agentId: c.agentId, agentName: c.agentName, shown, startedAt: Date.now() });
      this.emit();
      try {
        review = await this.o.reviewer.review({ agentId: c.agentId, command: c.command, cwd: c.cwd, isolated: c.isolated, level, reasons: v.reasons });
      } finally {
        this.inReview.delete(rid);
        this.emit();
      }
      if (review.verdict === 'APROVA') return done(true, 'revisor');
      if (review.verdict === 'RECUSA') return done(false, 'revisor', `zAgent: o revisor recusou o comando: ${review.motivo}`);
    }

    const sec = this.o.approvalTimeoutSec ?? 600;
    const now = Date.now();
    const view: ApprovalView = {
      id: randomBytes(8).toString('hex'),
      projectId: c.projectId,
      agentId: c.agentId,
      agentName: c.agentName,
      shown,
      level: v.level as ApprovalView['level'],
      reasons: v.reasons,
      cwd: c.cwd,
      isolated: c.isolated,
      ...(review ? { reviewer: { verdict: review.verdict, motivo: review.motivo } } : {}),
      createdAt: now,
      expiresAt: now + sec * 1000,
    };
    const [allow, by, why] = await new Promise<[boolean, 'usuario' | 'prazo', string | undefined]>((resolve) => {
      const timer = setTimeout(() => this.settle(view.id, false, 'prazo'), sec * 1000);
      this.queue.set(view.id, {
        view,
        resolve: (a, b, r) => {
          clearTimeout(timer);
          resolve([a, b, r]);
        },
      });
      this.emit();
    });
    if (allow) return done(true, by);
    const motivo = why?.trim() ? `: ${why.trim().slice(0, 500)}` : '.';
    return done(false, by, by === 'prazo' ? `zAgent: ninguém aprovou o comando em ${sec} s; recusado.` : `zAgent: o usuário recusou o comando${motivo}`);
  }

  pending(): ApprovalView[] {
    return [...this.queue.values()].map((p) => p.view);
  }

  answer(id: string, allow: boolean, reason?: string): boolean {
    return this.settle(id, allow, 'usuario', reason);
  }

  reviewing(): ReviewingView[] {
    return [...this.inReview.values()];
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private settle(id: string, allow: boolean, by: 'usuario' | 'prazo', reason?: string): boolean {
    const p = this.queue.get(id);
    if (!p) return false;
    this.queue.delete(id);
    p.resolve(allow, by, reason);
    this.emit();
    return true;
  }

  private emit() {
    for (const cb of this.listeners) {
      try {
        cb();
      } catch { /* um ouvinte com erro não trava a fila */ }
    }
  }
}
