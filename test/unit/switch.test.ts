// Alvo do app desktop: cada agente novo segue a configuração do momento e fica preso ao alvo em que começou.
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { test } from 'node:test';
import type { AgentRef, ExecutionTarget, Launch, Workspace } from '../../src/core/backends/types';
import { SwitchTarget } from '../../src/core/exec/switch';

function fake(kind: 'terminal' | 'container', log: string[]): ExecutionTarget {
  return {
    kind,
    async prepare(a: AgentRef) {
      log.push(`${kind}:prepare:${a.id}`);
      return { cwd: '/w', branch: 'b', baseRef: 'x', isolated: true };
    },
    launch(_l: Launch, _w: Workspace, a: AgentRef) {
      log.push(`${kind}:launch:${a.id}`);
      return {} as ChildProcess;
    },
    stop(_p: ChildProcess, a: AgentRef) {
      log.push(`${kind}:stop:${a.id}`);
    },
    async collect(_w: Workspace, a: AgentRef) {
      log.push(`${kind}:collect:${a.id}`);
      return false;
    },
    dispose(a: AgentRef) {
      log.push(`${kind}:dispose:${a.id}`);
    },
  };
}

test('SwitchTarget: novo agente segue a configuração; o que já começou fica onde está', async () => {
  const log: string[] = [];
  let mode: 'terminal' | 'container' = 'terminal';
  let made = 0;
  const cont = fake('container', log);
  const t = new SwitchTarget({ terminal: fake('terminal', log), container: () => (made++, cont) }, () => mode);
  const a = { id: 'a', name: 'a' };
  const b = { id: 'b', name: 'b' };
  const ws = (await t.prepare(a, '/p'))!;
  assert.equal(made, 0, 'o Container só é criado quando escolhido');
  mode = 'container';
  assert.equal(t.kind, 'container');
  assert.equal(t.kindOf(a), 'terminal');
  t.launch({} as Launch, ws, a);
  await t.prepare(b, '/p');
  t.launch({} as Launch, ws, b);
  mode = 'terminal';
  t.stop({} as ChildProcess, b);
  await t.collect(ws, b);
  t.dispose(b);
  t.stop({} as ChildProcess, a);
  t.dispose(a);
  assert.deepEqual(log, [
    'terminal:prepare:a', 'terminal:launch:a',
    'container:prepare:b', 'container:launch:b',
    'container:stop:b', 'container:collect:b', 'container:dispose:b',
    'terminal:stop:a', 'terminal:dispose:a',
  ]);
  // Recomeçar do zero (prepare de novo) segue a configuração de agora.
  await t.prepare(b, '/p');
  assert.equal(t.kindOf(b), 'terminal');
});
