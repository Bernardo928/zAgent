// Execução no terminal: cada agente paralelo é um processo filho desta máquina, no próprio git worktree.
import { execFile, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { spawnBin } from '../backends/resolveBin';
import type { AgentRef, ExecutionTarget, Launch, Workspace } from '../backends/types';
import { commitLeftovers, createWorktree, repoRoot, slug } from '../orchestrator/git';
import { writeSecret } from '../util/secret';

export class TerminalTarget implements ExecutionTarget {
  readonly kind = 'terminal' as const;
  /** Arquivos gravados para cada agente (levam token): apagados quando ele termina. */
  private files = new Map<string, string[]>();

  async prepare(agent: AgentRef, project: string): Promise<Workspace | null> {
    const top = await repoRoot(project);
    if (!top) return null;
    return createWorktree(top, `${slug(agent.name)}-${agent.id}`);
  }

  launch(launch: Launch, ws: Workspace, agent: AgentRef): ChildProcess {
    for (const f of launch.files) writeSecret(f.path, f.content, f.mode);
    this.files.set(agent.id, launch.files.map((f) => f.path));
    const proc = spawnBin(launch.bin, launch.args, {
      cwd: ws.cwd,
      env: { ...process.env, ...launch.env, PWD: ws.cwd, ZAGENT_AGENT: agent.name },
      stdio: ['pipe', 'pipe', 'pipe'],
      // Grupo de processos próprio: parar o agente para também o que ele abriu (testes, servidores…).
      detached: process.platform !== 'win32',
    });
    // O processo pode sair antes de ler o prompt (EPIPE): não derruba o zAgent.
    proc.stdin?.on('error', () => {});
    proc.stdin?.end(launch.stdin ?? '');
    return proc;
  }

  stop(proc: ChildProcess): void {
    const pid = proc.pid;
    if (pid == null) return;
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => {});
      return;
    }
    // O grupo inteiro (-pid); se ele já não existe, só o processo.
    const kill = (sig: NodeJS.Signals) => {
      try {
        process.kill(-pid, sig);
      } catch {
        proc.kill(sig);
      }
    };
    kill('SIGTERM');
    setTimeout(() => kill('SIGKILL'), 3000).unref();
  }

  collect(ws: Workspace, agent: AgentRef): Promise<boolean> {
    return commitLeftovers(ws.cwd, agent.name);
  }

  dispose(agent: AgentRef): void {
    for (const f of this.files.get(agent.id) ?? []) rmSync(f, { force: true });
    this.files.delete(agent.id);
  }
}
