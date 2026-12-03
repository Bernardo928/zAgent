// Execução no terminal: cada agente paralelo é um processo filho desta máquina, no próprio git worktree.
import { execFile, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { spawnBin } from '../backends/resolveBin';
import type { AgentRef, ExecutionTarget, Launch, Workspace } from '../backends/types';
import { commitLeftovers, createWorktree, repoRoot, slug } from '../orchestrator/git';

export class TerminalTarget implements ExecutionTarget {
  readonly kind = 'terminal' as const;

  async prepare(agent: AgentRef, project: string): Promise<Workspace | null> {
    const top = await repoRoot(project);
    if (!top) return null;
    return createWorktree(top, `${slug(agent.name)}-${agent.id}`);
  }

  launch(launch: Launch, ws: Workspace, agent: AgentRef): ChildProcess {
    for (const f of launch.files) writeFileSync(f.path, f.content, { mode: f.mode ?? 0o600 });
    const proc = spawnBin(launch.bin, launch.args, {
      cwd: ws.cwd,
      env: { ...process.env, ...launch.env, PWD: ws.cwd, ZAGENT_AGENT: agent.name },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // O processo pode sair antes de ler o prompt (EPIPE): não derruba o zAgent.
    proc.stdin?.on('error', () => {});
    proc.stdin?.end(launch.stdin ?? '');
    return proc;
  }

  stop(proc: ChildProcess): void {
    if (proc.pid == null) return;
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], () => {});
    } else {
      proc.kill('SIGTERM');
      setTimeout(() => proc.exitCode === null && proc.kill('SIGKILL'), 3000).unref();
    }
  }

  collect(ws: Workspace, agent: AgentRef): Promise<boolean> {
    return commitLeftovers(ws.cwd, agent.name);
  }

  dispose(): void {}
}
