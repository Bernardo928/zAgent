// Alvo que escolhe Terminal ou Container a cada agente novo, pela configuração do momento (app desktop).
// Cada agente fica preso ao alvo em que começou: parar, recolher e limpar vão sempre para o mesmo.
import type { ChildProcess } from 'node:child_process';
import type { AgentRef, ExecutionTarget, Launch, Workspace } from '../backends/types';

export class SwitchTarget implements ExecutionTarget {
  private chosen = new Map<string, ExecutionTarget>();

  constructor(
    private targets: { terminal: ExecutionTarget; container: () => ExecutionTarget },
    private pick: () => 'terminal' | 'container',
  ) {}

  /** O alvo que um agente novo usaria agora. */
  get kind(): 'terminal' | 'container' {
    return this.pick();
  }

  kindOf(agent: AgentRef): 'terminal' | 'container' {
    return this.of(agent).kind;
  }

  private current(): ExecutionTarget {
    return this.pick() === 'container' ? this.targets.container() : this.targets.terminal;
  }

  private of(agent: AgentRef): ExecutionTarget {
    let t = this.chosen.get(agent.id);
    if (!t) {
      t = this.current();
      this.chosen.set(agent.id, t);
    }
    return t;
  }

  prepare(agent: AgentRef, project: string): Promise<Workspace | null> {
    // Um agente novo (ou que recomeça do zero) segue a configuração de agora.
    this.chosen.delete(agent.id);
    return this.of(agent).prepare(agent, project);
  }

  launch(launch: Launch, ws: Workspace, agent: AgentRef): ChildProcess {
    return this.of(agent).launch(launch, ws, agent);
  }

  stop(proc: ChildProcess, agent: AgentRef): void {
    (this.chosen.get(agent.id) ?? this.targets.terminal).stop(proc, agent);
  }

  collect(ws: Workspace, agent: AgentRef): Promise<boolean> {
    return (this.chosen.get(agent.id) ?? this.targets.terminal).collect(ws, agent);
  }

  dispose(agent: AgentRef): void {
    const t = this.chosen.get(agent.id);
    (t ?? this.targets.terminal).dispose(agent);
  }
}
