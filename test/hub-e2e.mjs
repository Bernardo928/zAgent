// Hub ponta a ponta (tmux): dois projetos em abas, agentes nos dois com limite global de 1, histórico depois de
// matar o hub (agente "interrompido"), merge e `zagent clean`. Usa o claude falso (sem tokens).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const v = /(\d+)\.(\d+)/.exec(spawnSync('tmux', ['-V'], { encoding: 'utf8' }).stdout ?? '');
if (!v || Number(v[1]) + Number(v[2]) / 10 < 3.2) {
  console.log('PULADO: tmux 3.2+ não instalado.');
  process.exit(77);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FALHOU'} ${msg}`);
  if (!ok) failures++;
};
const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
function repo(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  g(dir, 'init', '-q', '-b', 'main');
  g(dir, 'config', 'user.email', 't@t');
  g(dir, 'config', 'user.name', 't');
  g(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
async function until(cond, ms) {
  for (let t = 0; t < ms; t += 150) {
    if (await cond()) return true;
    await sleep(150);
  }
  return !!(await cond());
}

const cli = resolve('dist/cli.js');
const home = mkdtempSync(join(tmpdir(), 'zagent-hubhome-'));
const env = { ...process.env, ZAGENT_HOME: home, ZAGENT_CLAUDE_BIN: resolve('scripts/fake-claude.mjs') };
delete env.TMUX;
delete env.ZAGENT_HUB_SOCK;
delete env.FAKE_CLAUDE_FAST;
const sessions = [];
const alive = (s) => spawnSync('tmux', ['has-session', '-t', s], { stdio: 'ignore' }).status === 0;

/** Sobe um hub (o mesmo comando que o `zagent` usa) e espera ele ficar pronto. */
async function startHub(name, project, extra = []) {
  const ready = join(home, `ready-${name}.json`);
  const child = spawn(process.execPath, [cli, 'hub', '--session', name, '--open', project, '--ready-file', ready, '--agent', 'claude', '--layout', 'wide', ...extra], {
    env: { ...env, ZAGENT_COLS: '160', ZAGENT_ROWS: '45', ZAGENT_E2E_TOKEN: '1' },
    stdio: 'ignore',
  });
  sessions.push(name);
  if (!(await until(() => existsSync(ready), 10000))) throw new Error('hub não ficou pronto');
  return { child, info: JSON.parse(readFileSync(ready, 'utf8')) };
}

/** Cliente mínimo do socket de controle (JSON por linha). */
async function control({ sock, token }) {
  const s = connect(sock);
  await new Promise((r, j) => (s.once('connect', r), s.once('error', j)));
  let buf = '';
  let seq = 0;
  const waiting = new Map();
  const events = [];
  s.setEncoding('utf8');
  s.on('data', (c) => {
    buf += c;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      if (m.ev) events.push(m.ev);
      else if (waiting.has(m.id)) {
        waiting.get(m.id)(m);
        waiting.delete(m.id);
      }
    }
  });
  const call0 = (m, ...a) =>
    new Promise((res, rej) => {
      const id = ++seq;
      waiting.set(id, (r) => (r.ok ? res(r.r) : rej(new Error(r.e))));
      s.write(JSON.stringify({ id, m, a }) + '\n');
    });
  await call0('auth', token);
  return { call: call0, events, close: () => s.end() };
}

async function mcp(ep) {
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(ep.url), { requestInit: { headers: ep.headers } }));
  return c;
}

try {
  // ---------------------------------------------------------------- 2 projetos, limite global 1
  const a = repo('zagent-hub-a-');
  const b = repo('zagent-hub-b-');
  const S = 'zagent-hube2e-' + process.pid;
  const { info } = await startHub(S, a, ['--max', '1']);
  const ctl = await control(info);
  await ctl.call('subscribe');
  const pa = (await ctl.call('projects'))[0];
  const pb = await ctl.call('openProject', b);
  check(pa && pb && pa.id !== pb.id, 'dois projetos abertos no mesmo hub');
  const wins = execFileSync('tmux', ['list-windows', '-t', S, '-F', '#{@zproj} #{@ztab}'], { encoding: 'utf8' });
  check(wins.includes(pa.id) && wins.includes(pb.id), `uma janela por projeto: ${wins.trim().replace(/\n/g, ' | ')}`);

  // `zagent claude` anexado a um hub com tmux: é um principal a mais; sair dele não fecha o projeto.
  execFileSync(process.execPath, [cli, 'claude', '--no-intro', '--cwd', a], {
    env: { ...env, FAKE_CLAUDE_FAST: '1' },
    input: '',
    stdio: ['pipe', 'ignore', 'inherit'],
    timeout: 30000,
  });
  await sleep(500);
  const still = (await ctl.call('projects')).map((p) => p.id);
  check(still.includes(pa.id) && alive(S), `sair do \`zagent claude\` anexado não fecha o projeto: ${still.join(' ')}`);

  // `zagent` fora da sessão (depois de Ctrl+b d) com o hub rodando: abre o projeto lá, sem subir outro hub.
  const dsess = repo('zagent-hub-c-');
  const before = spawnSync('tmux', ['list-sessions', '-F', '#{session_name}'], { encoding: 'utf8' }).stdout.trim().split('\n');
  spawnSync(process.execPath, [cli, '--no-intro', '--cwd', dsess], { env, stdio: 'ignore', timeout: 30000 });
  const after = spawnSync('tmux', ['list-sessions', '-F', '#{session_name}'], { encoding: 'utf8' }).stdout.trim().split('\n');
  const psess = (await ctl.call('projects')).find((p) => p.path === dsess);
  const extra = after.filter((x) => !before.includes(x));
  for (const x of extra) spawnSync('tmux', ['kill-session', '-t', x]);
  check(!!psess && !extra.length, `\`zagent\` com a sessão desanexada abre o projeto no hub dela (sessões novas: ${extra.join(' ') || 'nenhuma'})`);
  if (psess) await ctl.call('closeProject', psess.id).catch(() => {});

  const ca = await mcp(await ctl.call('mainEndpoint', pa.id));
  const cb = await mcp(await ctl.call('mainEndpoint', pb.id));
  await ca.callTool({ name: 'spawn_agents', arguments: { agents: [{ name: 'api', task: 'WRITE:api.txt=ok faz a api' }] } });
  await cb.callTool({ name: 'spawn_agents', arguments: { agents: [{ name: 'web', task: 'faz o site' }] } });
  const running = new Map();
  let peak = 0;
  const watch = setInterval(() => {
    for (const ev of ctl.events.splice(0)) {
      if (ev.t !== 'agent') continue;
      if (ev.agent.status === 'running') running.set(ev.agent.id, ev.projectId);
      else running.delete(ev.agent.id);
      peak = Math.max(peak, running.size);
    }
  }, 50);
  const done = async (p) => (await ctl.call('agents', p)).every((x) => x.status === 'done');
  check(await until(async () => (await done(pa.id)) && (await done(pb.id)), 60000), 'agentes dos dois projetos concluíram');
  clearInterval(watch);
  check(peak === 1, `limite global respeitado (máximo ao mesmo tempo: ${peak})`);
  const status = execFileSync('tmux', ['show-options', '-t', S, '-v', 'status-right'], { encoding: 'utf8' });
  check(/troca de painel/.test(status), 'status-right sem aprovações pendentes');

  // ---------------------------------------------------------------- merge e limpeza
  const [api] = await ctl.call('agents', pa.id);
  const prev = await ctl.call('mergePreview', pa.id, api.id);
  check(prev.target === 'main' && prev.files.includes('api.txt') && !prev.blocked, `prévia do merge: ${prev.files.join(',')}`);
  const diff = await ctl.call('diff', pa.id, api.id);
  check(/\+ok/.test(diff.text), 'diff mostra o arquivo do agente');
  const m = await ctl.call('merge', pa.id, api.id);
  check(m.ok && existsSync(join(a, 'api.txt')), 'merge na branch atual do projeto');
  const plan = await ctl.call('cleanPlan', pa.id);
  check(plan.items.length === 1 && plan.items[0].merged, 'limpeza vê a branch juntada');
  const dry = execFileSync(process.execPath, [cli, 'clean'], { cwd: a, env, encoding: 'utf8' });
  check(/Nada foi apagado/.test(dry), 'zagent clean sem --yes só mostra');
  const wet = execFileSync(process.execPath, [cli, 'clean', '--yes'], { cwd: a, env, encoding: 'utf8' });
  check(/Apagadas: zagent\//.test(wet) && !g(a, 'branch', '--list', 'zagent/*'), 'zagent clean --yes apaga a juntada');
  check(g(b, 'branch', '--list', 'zagent/*') !== '', 'projeto b manteve a branch não juntada');

  // ---------------------------------------------------------------- /exit fecha só a aba do projeto
  await ctl.call('mainExited', pb.id);
  check(await until(async () => (await ctl.call('projects')).length === 1, 5000), '/exit de b fecha só o projeto b');
  check(alive(S), 'sessão continua com o projeto a');
  await ca.close().catch(() => {});
  await cb.close().catch(() => {});
  ctl.close();

  // ---------------------------------------------------------------- histórico: matar o hub e reabrir
  const c = repo('zagent-hub-c-');
  const S2 = 'zagent-hube2e2-' + process.pid;
  const h2 = await startHub(S2, c);
  const ctl2 = await control(h2.info);
  const pc = (await ctl2.call('projects'))[0];
  const cc = await mcp(await ctl2.call('mainEndpoint', pc.id));
  await cc.callTool({ name: 'spawn_agents', arguments: { agents: [{ name: 'longo', task: 'tarefa lento demorada' }] } });
  check(await until(async () => (await ctl2.call('agents', pc.id))[0]?.status === 'running', 10000), 'agente rodando antes da queda');
  await sleep(700); // deixa o histórico gravar (agrupado a cada 500 ms)
  await cc.close().catch(() => {});
  ctl2.close();
  h2.child.kill('SIGKILL');
  spawnSync('tmux', ['kill-session', '-t', S2]);
  // O worker ficou órfão (grupo próprio); o hub novo tem que recolhê-lo ao reabrir.
  const cardFile = readdirSync(join(c, '.zagent', 'state', 'agents'))[0];
  const orphan = JSON.parse(readFileSync(join(c, '.zagent', 'state', 'agents', cardFile), 'utf8')).proc?.pid;
  const isAlive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  check(!!orphan && isAlive(orphan), 'worker órfão vivo depois da queda do hub');

  const S3 = 'zagent-hube2e3-' + process.pid;
  const h3 = await startHub(S3, c);
  const ctl3 = await control(h3.info);
  const [old] = await ctl3.call('agents', pc.id);
  check(await until(() => !isAlive(orphan), 5000), 'hub novo matou o worker órfão');
  check(old?.status === 'interrupted', `depois da queda o agente aparece como interrompido (${old?.status})`);
  const feed = await ctl3.call('feed', pc.id, old.id);
  check(feed.length > 0, 'feed do agente voltou do histórico');
  check(readdirSync(join(c, '.zagent', 'state', 'agents')).length === 1, 'card gravado em .zagent/state/agents');
  await ctl3.call('resume', pc.id, old.id);
  check(await until(async () => (await ctl3.call('agents', pc.id))[0].status === 'done', 60000), 'retomar (r) termina o agente');
  ctl3.close();
} catch (e) {
  console.error(e);
  failures++;
} finally {
  for (const s of sessions) if (alive(s)) spawnSync('tmux', ['kill-session', '-t', s]);
}
console.log(failures ? `\n${failures} verificação(ões) falharam` : '\nTudo certo.');
process.exit(failures ? 1 : 0);
