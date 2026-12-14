// Modo Container (v0.3): o agente paralelo não enxerga o que é seu (token do hub, socket de controle, tmux)
// e o trabalho volta por bundle, sem hooks plantados. Docker de verdade só onde houver a imagem:
//   docker build -t zagent-sandbox --build-arg USER_UID="$(id -u)" --build-arg USER_GID="$(id -g)" sandbox
// (como root, use USER_UID=1000: o container roda como 1000:1000). ZAGENT_TEST_IMAGE troca a imagem;
// ZAGENT_TEST_REQUIRE_DOCKER=1 (CI) faz faltar a imagem virar falha, não pulo.
import assert from 'node:assert/strict';
import { execFileSync, execSync, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer as netServer } from 'node:net';
import { homedir, hostname, networkInterfaces as osIfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claude } from '../../src/core/backends/claude';
import type { AgentBackend, ExecutionTarget, Launch } from '../../src/core/backends/types';
import { SwitchTarget } from '../../src/core/exec/switch';
import { ContainerTarget, ContainerUnavailable, DIST, HOME_VOLUME, IN, OUT, OWNER, WORK, importBundle, listLeftovers, planRun, removeLeftovers } from '../../src/core/exec/container';
import { TerminalTarget } from '../../src/core/exec/terminal';
import { startMcpHost, type McpProject } from '../../src/core/mcp/server';
import { Orchestrator } from '../../src/core/orchestrator/orchestrator';
import { validateSettings } from '../../src/core/settings/schema';
import type { Settings } from '../../src/core/types';

const posix = process.platform !== 'win32';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const IMAGE = process.env.ZAGENT_TEST_IMAGE || 'zagent-sandbox';
// ZAGENT_CONTAINER_RUNTIME=podman roda os mesmos testes com o Podman (job container-podman do CI).
const RT_BIN = process.env.ZAGENT_CONTAINER_RUNTIME === 'podman' ? 'podman' : 'docker';

function newRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'zagent-ct-'));
  execSync('git init -q -b main && git config user.email t@t && git config user.name t && echo x > a && git add -A && git commit -qm init', { cwd: root });
  return root;
}

test('importBundle: avança só com objetos válidos e recusa commit malformado', { skip: !posix }, async () => {
  const host = newRepo();
  const box = mkdtempSync(join(tmpdir(), 'zagent-ctb-'));
  try {
    execSync(`git clone -q "${host}" w`, { cwd: box });
    const w = join(box, 'w');
    const base = execSync('git rev-parse HEAD', { cwd: w }).toString().trim();
    execSync('git -c user.email=t@t -c user.name=t commit -q --allow-empty -m bom', { cwd: w });
    execSync(`git bundle create -q ../ok.bundle HEAD ^${base}`, { cwd: w });
    // Commit sem e-mail no autor: o fsck recusa (missingEmail), o fetch de bundle aceita.
    const tree = execSync('git rev-parse HEAD^{tree}', { cwd: w }).toString().trim();
    const raw = `tree ${tree}\nparent ${base}\nauthor Mau 1700000000 +0000\ncommitter Mau 1700000000 +0000\n\nmau\n`;
    const bad = execSync('git hash-object -t commit -w --literally --stdin', { cwd: w, input: raw }).toString().trim();
    execSync(`git update-ref refs/heads/mau ${bad}`, { cwd: w });
    execSync(`git bundle create -q ../mau.bundle mau ^${base}`, { cwd: w });
    // O bundle com ref "mau" é recusado já pelo cabeçalho; com HEAD, pelo index-pack.
    await assert.rejects(importBundle(join(box, 'mau.bundle'), host), /só o HEAD/);
    execSync(`git checkout -q mau`, { cwd: w });
    execSync(`git bundle create -q ../mau2.bundle HEAD ^${base}`, { cwd: w });
    await assert.rejects(importBundle(join(box, 'mau2.bundle'), host), /fsck|missingEmail/);
    assert.equal(execSync('git rev-parse HEAD', { cwd: host }).toString().trim(), base);
    await importBundle(join(box, 'ok.bundle'), host);
    assert.equal(execSync('git log -1 --format=%s', { cwd: host }).toString().trim(), 'bom');
  } finally {
    rmSync(host, { recursive: true, force: true });
    rmSync(box, { recursive: true, force: true });
  }
});

function hasImage(): boolean {
  try {
    execFileSync(RT_BIN, ['image', 'inspect', IMAGE], { stdio: 'ignore', timeout: 10000 });
    return true;
  } catch {
    return false;
  }
}

/** Projeto falso para o host MCP: nenhum token de agente vale (401), o principal tem token "t". */
const fakeProject = { orch: { agentByToken: () => undefined }, token: 't', opts: {} } as unknown as McpProject;

// ------------------------------------------------------------------ sem Docker

test('planRun: sem $HOME, sem docker.sock, sem rede do host; caminhos e MCP traduzidos', () => {
  const home = homedir();
  const launch: Launch = {
    bin: '/home/eu/.local/bin/claude',
    args: ['-p', '--settings', '/home/eu/.zagent/run/worker-a1.json', '--mcp-config', '/home/eu/.zagent/run/worker-a1.mcp.json', '--add-dir', '/proj/.zagent/worktrees/x-a1'],
    env: { ZAGENT_GUARD_ROOT: '/proj/.zagent/worktrees/x-a1', SEGREDO: 'valor' },
    stdin: 'trabalhe em /proj/.zagent/worktrees/x-a1',
    files: [
      { path: '/home/eu/.zagent/run/worker-a1.json', content: `{"hooks":"'${process.execPath}' '/opt/zagent/dist/guard-hook.js'"}` },
      { path: '/home/eu/.zagent/run/worker-a1.mcp.json', content: '{"url":"http://127.0.0.1:4321/p/abc/agent/a1"}' },
    ],
    passEnv: ['ANTHROPIC_API_KEY', 'NAO_DEFINIDA'],
  };
  const p = planRun({
    launch, ws: { cwd: '/proj/.zagent/worktrees/x-a1', branch: 'zagent/x-a1', isolated: true }, agent: { id: 'a1', name: 'x' },
    name: 'zagent-x-a1-ff', dir: '/z/containers/a1', image: 'zagent-sandbox', runtime: 'docker', user: '1000:1000',
    info: { host: '172.17.0.1', listen: true }, mcpPort: 4321, distDir: '/opt/zagent/dist', base: 'abc123',
    hostEnv: { ANTHROPIC_API_KEY: 'sk-teste' },
  });
  const a = p.args;
  const flag = (f: string) => a[a.indexOf(f) + 1];
  assert.equal(a[0], 'run');
  for (const f of ['--rm', '--init', '-i']) assert.ok(a.includes(f), f);
  assert.equal(flag('--cap-drop'), 'ALL');
  assert.equal(flag('--security-opt'), 'no-new-privileges');
  assert.equal(flag('--user'), '1000:1000');
  assert.equal(flag('--name'), 'zagent-x-a1-ff');
  for (const bad of ['--privileged', '--network', '--net', '--pid', '--ipc']) assert.ok(!a.some((x) => x === bad || x.startsWith(bad + '=')), bad);
  // Montagens: só a entrada (ro), a saída, o dist/ do zAgent (ro) e os volumes do container.
  const mounts = a.flatMap((x, i) => (x === '-v' || x === '--mount' ? [a[i + 1]] : []));
  assert.deepEqual(mounts, [`/z/containers/a1/in:${IN}:ro`, `/z/containers/a1/out:${OUT}`, mounts[2], `/opt/zagent/dist:${DIST}:ro`, `type=volume,dst=${WORK}`]);
  assert.match(mounts[2], /^zagent-home-[0-9a-f]{16}:\/home\/zagent$/);
  const all = JSON.stringify(a);
  for (const leak of [home, '/home/eu', '.zagent/run', 'docker.sock', '.ssh', '.claude', 'sk-teste', 'valor']) assert.ok(!all.includes(leak), `vazou ${leak}`);
  // Valores só no ambiente do processo docker; no comando, só os nomes.
  assert.equal(p.env.SEGREDO, 'valor');
  assert.equal(p.env.ANTHROPIC_API_KEY, 'sk-teste');
  assert.equal(p.env.NAO_DEFINIDA, undefined);
  assert.ok(a.includes('SEGREDO') && a.includes('ANTHROPIC_API_KEY'));
  // Caminhos do host trocados pelos do container.
  assert.equal(p.env.ZAGENT_GUARD_ROOT, WORK);
  assert.equal(p.env.ZAGENT_BASE, 'abc123');
  assert.equal(p.stdin, `trabalhe em ${WORK}`);
  const cmd = a.slice(a.indexOf('zagent-sandbox') + 1);
  assert.deepEqual(cmd.slice(0, 3), ['bash', `${IN}/run.sh`, 'claude']);
  assert.ok(cmd.includes(`${IN}/files/0-worker-a1.json`) && cmd.includes(WORK));
  const files = Object.fromEntries(p.files.map((f) => [f.rel, f.content]));
  assert.equal(files['files/1-worker-a1.mcp.json'], '{"url":"http://172.17.0.1:4321/p/abc/agent/a1"}');
  assert.equal(files['files/0-worker-a1.json'], `{"hooks":"'/usr/local/bin/node' '${DIST}/guard-hook.js'"}`);
  assert.ok(files['run.sh'].includes('core.hooksPath=/dev/null'));
});

test('planRun sem git: a pasta do projeto entra em /work e o container não clona', () => {
  const p = planRun({
    launch: { bin: 'claude', args: [], env: {}, files: [] }, ws: { cwd: '/pasta', isolated: false }, agent: { id: 'a', name: 'a' },
    name: 'n', dir: '/z/a', image: 'img', runtime: 'podman', user: '1000:1000', info: { host: 'host.containers.internal', listen: false },
  });
  assert.ok(p.args.includes(`/pasta:${WORK}`));
  assert.ok(p.args.includes('--userns=keep-id'));
  assert.equal(p.env.ZAGENT_NO_GIT, '1');
});

test('configuração: workers.target padrão terminal; valor inválido volta ao padrão', () => {
  const d = validateSettings({});
  assert.equal(d.settings.workers.target, 'terminal');
  assert.equal(d.settings.workers.image, 'zagent-sandbox');
  const bad = validateSettings({ version: 2, workers: { commands: 'guarded', maxConcurrent: 4, isolate: true, target: 'host', image: 'x y' } });
  assert.equal(bad.settings.workers.target, 'terminal');
  assert.equal(bad.settings.workers.image, 'zagent-sandbox');
  assert.equal(bad.warnings.length, 2);
  assert.equal(validateSettings({ version: 2, workers: { target: 'container' } }).settings.workers.target, 'container');
});

test('sem Docker: o agente falha com o motivo e não roda no terminal no lugar', { skip: !posix }, async () => {
  const root = newRepo();
  const marker = join(root, 'rodou-no-host');
  const target = new ContainerTarget({ base: join(mkdtempSync(join(tmpdir(), 'zc-')), 'c'), runtimeBin: '/nao/existe/docker' });
  await assert.rejects(target.prepare({ id: 'a', name: 'a' }, root), ContainerUnavailable);
  const settings: Settings = { workspace: root, workerPermission: 'safe', workerModel: '', maxConcurrent: 4, isolate: true };
  const writer: AgentBackend = { ...claude, workerCommand: () => ({ bin: process.execPath, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`], env: {}, files: [] }) };
  const o = new Orchestrator(() => settings, () => {}, join(mkdtempSync(join(tmpdir(), 'r-')), 'run'), { target, backend: () => writer });
  const a = await o.spawn({ name: 'x', task: 't', origin: 'user' });
  for (let i = 0; i < 100 && o.get(a.id)!.snap.status !== 'failed'; i++) await sleep(20);
  const snap = o.get(a.id)!.snap;
  assert.equal(snap.status, 'failed');
  assert.match(snap.error ?? '', /(Docker|Podman) não está instalado/);
  assert.match(snap.error ?? '', /nem no modo Terminal/);
  await sleep(200);
  assert.ok(!existsSync(marker), 'o agente rodou no host');
  // Sem worktree isolado num repositório git: recusa (montar o .git deixaria plantar hooks).
  const t2 = new ContainerTarget({ base: join(mkdtempSync(join(tmpdir(), 'zc-')), 'c'), runtimeBin: process.execPath });
  (t2 as unknown as { info: unknown }).info = { host: '172.17.0.1', listen: false };
  assert.throws(() => t2.launch({ bin: 'x', args: [], env: {}, files: [] }, { cwd: root, isolated: false }, { id: 'b', name: 'b' }), /worktree isolado/);
});

test('host MCP: endereço do container só chega às rotas /agent/<id>', async () => {
  const host = await startMcpHost((id) => (id === null ? fakeProject : undefined), () => {});
  try {
    await host.listen('host.docker.internal');
    const req = (path: string, hostHeader: string) =>
      new Promise<number>((res, rej) => {
        const r = request({ host: '127.0.0.1', port: host.port, path, method: 'POST', headers: { Host: hostHeader, 'content-type': 'application/json' } }, (resp) => {
          resp.resume();
          res(resp.statusCode ?? 0);
        });
        r.on('error', rej);
        r.end('{}');
      });
    const c = `host.docker.internal:${host.port}`;
    assert.equal(await req('/agent/zz', c), 401); // chegou na checagem do token do agente
    assert.equal(await req('/mcp', c), 403);
    assert.equal(await req('/control/shutdown', c), 403);
    assert.equal(await req('/mcp', `127.0.0.1:${host.port}`), 401); // local continua como antes
    assert.equal(await req('/mcp', `evil.example:${host.port}`), 403);
  } finally {
    host.close();
  }
});

// ------------------------------------------------------------------ com Docker

/**
 * O agente falso tenta o que fecha a brecha de aprovação: ler o token do hub, conectar no socket de
 * controle e falar com o tmux. Também fala com o MCP, commita, deixa sobra e planta um hook no .git dele.
 */
const PROBE = `
const fs = require('fs'), net = require('net'), cp = require('child_process');
const r = {};
try { r.token = fs.readFileSync(process.env.P_TOKEN, 'utf8').includes('segredo'); } catch { r.token = false; }
try { cp.execFileSync('tmux', ['-S', process.env.P_TMUX, 'list-panes', '-a'], { stdio: 'ignore' }); r.tmux = true; } catch { r.tmux = false; }
const go = async (sock) => {
  r.sock = sock;
  if (process.env.P_MCP) {
    try {
      r.mcpAgent = (await fetch(process.env.P_MCP + '/agent/zz', { method: 'POST', body: '{}' })).status;
      r.mcpMain = (await fetch(process.env.P_MCP + '/mcp', { method: 'POST', body: '{}', headers: { Authorization: 'Bearer t' } })).status;
    } catch (e) { r.mcpErr = String(e); }
  }
  if (process.env.P_GIT) {
    fs.writeFileSync('feito.txt', 'ok\\n');
    try { fs.writeFileSync('.git/hooks/post-commit', '#!/bin/sh\\necho pwned > ' + process.env.P_PWNED + '\\n', { mode: 0o755 }); r.hook = true; } catch { r.hook = false; }
    cp.execFileSync('git', ['add', 'feito.txt']);
    cp.execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@a', 'commit', '-qm', 'feito pelo agente']);
    fs.writeFileSync('sobra.txt', 'x\\n');
  }
  console.log(JSON.stringify(r));
};
const s = net.connect(process.env.P_SOCK);
s.on('connect', () => { s.destroy(); go(true); });
s.on('error', () => go(false));
`;

async function runProbe(target: ExecutionTarget, repo: string, env: Record<string, string>, name: string, script = PROBE) {
  const agent = { id: name, name };
  const ws = await target.prepare(agent, repo);
  assert.ok(ws, 'sem worktree');
  const proc: ChildProcess = target.launch({ bin: process.execPath, args: ['-e', script], env, files: [] }, ws!, agent);
  let out = '';
  let err = '';
  proc.stdout!.on('data', (c) => (out += c));
  proc.stderr!.on('data', (c) => (err += c));
  const code = await new Promise<number | null>((r) => proc.on('exit', r));
  const leftover = await target.collect(ws!, agent);
  target.dispose(agent);
  const line = out.trim().split('\n').pop() ?? '';
  let r: Record<string, unknown>;
  try {
    r = JSON.parse(line);
  } catch {
    throw new Error(`saída inesperada (código ${code}): ${out}\n${err}`);
  }
  return { r, ws: ws!, leftover };
}

test('isolamento: Terminal alcança token e socket do hub; Container não alcança nada', { skip: !posix || (!hasImage() && process.env.ZAGENT_TEST_REQUIRE_DOCKER !== '1'), timeout: 300000 }, async () => {
  const zhome = mkdtempSync(join(tmpdir(), 'zagent-home-'));
  const run = join(zhome, 'run');
  mkdirSync(run, { mode: 0o700 });
  const tokenFile = join(run, 'hub-abc.main.token');
  writeFileSync(tokenFile, 'segredo-do-hub', { mode: 0o600 });
  const sockPath = join(run, 'hub-abc.sock');
  const ctl = netServer((c) => c.end());
  await new Promise<void>((r) => ctl.listen(sockPath, r));
  const tmuxSock = join(run, 'tmux.sock');
  let hasTmux = true;
  try {
    execFileSync('tmux', ['-S', tmuxSock, 'new-session', '-d', '-s', 'z', 'sleep 120']);
  } catch {
    hasTmux = false;
  }
  const pwned = join(zhome, 'pwned');
  const probeEnv = { P_TOKEN: tokenFile, P_SOCK: sockPath, P_TMUX: tmuxSock, P_PWNED: pwned };
  const host = await startMcpHost((id) => (id === null ? fakeProject : undefined), () => {});
  try {
    // Terminal: o agente lê o token e conecta no socket. É a brecha que o README admite.
    const term = await runProbe(new TerminalTarget(), newRepo(), probeEnv, 'term1');
    assert.equal(term.r.token, true);
    assert.equal(term.r.sock, true);
    if (hasTmux) assert.equal(term.r.tmux, true);

    // Container: nada disso existe lá dentro.
    const repo = newRepo();
    const ct = new ContainerTarget({
      base: join(zhome, 'containers'), image: IMAGE,
      mcp: { port: () => host.port, listen: (h) => host.listen(h) },
    });
    // Pelo alvo do app desktop (SwitchTarget no modo Container): mesmo caminho até o container.
    const viaDesktop = new SwitchTarget({ terminal: new TerminalTarget(), container: () => ct }, () => 'container');
    const c = await runProbe(viaDesktop, repo, { ...probeEnv, P_MCP: `http://127.0.0.1:${host.port}`, P_GIT: '1' }, 'cont1');
    assert.equal(c.r.token, false, 'leu o token do hub');
    assert.equal(c.r.sock, false, 'conectou no socket de controle');
    assert.equal(c.r.tmux, false, 'falou com o tmux');
    // MCP: a rota do agente responde (401 com token errado); a do principal, não.
    assert.equal(c.r.mcpErr, undefined, String(c.r.mcpErr));
    assert.equal(c.r.mcpAgent, 401);
    assert.equal(c.r.mcpMain, 403);
    // O trabalho voltou para a branch do agente; as sobras foram commitadas no container.
    assert.equal(c.r.hook, true); // plantou no .git do clone dele…
    assert.equal(c.leftover, true);
    const log = execFileSync('git', ['log', '--format=%s', 'HEAD'], { cwd: c.ws.cwd, encoding: 'utf8' });
    assert.match(log, /feito pelo agente/);
    assert.match(log, /trabalho não commitado do agente/);
    assert.equal(readFileSync(join(c.ws.cwd, 'feito.txt'), 'utf8'), 'ok\n');
    assert.ok(existsSync(join(c.ws.cwd, 'sobra.txt')));
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: c.ws.cwd, encoding: 'utf8' }), '');
    // …mas o hook não veio para a sua máquina e não rodou aqui.
    assert.ok(!existsSync(join(repo, '.git', 'hooks', 'post-commit')));
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'depois'], { cwd: c.ws.cwd });
    assert.ok(!existsSync(pwned), 'o hook plantado rodou no host');
    // A pasta de entrada/saída (com os arquivos de token) some depois da importação.
    assert.ok(!existsSync(join(zhome, 'containers', 'cont1')));
  } finally {
    host.close();
    ctl.close();
    if (hasTmux) execFileSync('tmux', ['-S', tmuxSock, 'kill-server'], { stdio: 'ignore' });
    rmSync(zhome, { recursive: true, force: true });
  }
});

test('órfãos: some o container de dono morto; o de dono vivo e o sem dono ficam (sem --yes)', { skip: !posix || (!hasImage() && process.env.ZAGENT_TEST_REQUIRE_DOCKER !== '1'), timeout: 120000 }, async () => {
  const bin = RT_BIN;
  const dead = execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  const tag = Math.random().toString(36).slice(2, 8);
  const mk = (n: string, owner?: string) =>
    execFileSync(bin, ['run', '-d', '--name', `zt-${n}-${tag}`, '--label', 'zagent=1', ...(owner ? ['--label', `zagent.owner=${owner}`] : []), IMAGE, 'sleep', '300'], { stdio: 'ignore' });
  const vol = `${HOME_VOLUME}teste${tag}`;
  try {
    mk('morto', `${hostname()}:${dead}`);
    mk('vivo', OWNER);
    mk('semdono');
    execFileSync(bin, ['volume', 'create', '--label', 'zagent=1', vol], { stdio: 'ignore' });
    const l = await listLeftovers(bin);
    const names = l.orphans.map((o) => o.name);
    assert.ok(names.includes(`zt-morto-${tag}`));
    assert.ok(names.includes(`zt-semdono-${tag}`));
    assert.ok(!names.includes(`zt-vivo-${tag}`));
    assert.ok(l.live >= 1);
    assert.ok(l.volumes.includes(vol));
    // Como na abertura do hub: só os de dono morto, sem volumes.
    // Só os deste teste (nada de mexer em containers de verdade da máquina).
    const mine = (x: typeof l) => ({ ...x, orphans: x.orphans.filter((o) => o.name.endsWith(tag)), volumes: x.volumes.filter((v) => v === vol) });
    const r = await removeLeftovers(mine(l), bin, { unowned: false, volumes: false });
    assert.ok(r.removed.includes(`zt-morto-${tag}`));
    const left = execFileSync(bin, ['ps', '-a', '--filter', `name=${tag}`, '--format', '{{.Names}}'], { encoding: 'utf8' });
    assert.doesNotMatch(left, /zt-morto/);
    assert.match(left, /zt-vivo/);
    assert.match(left, /zt-semdono/);
    // Como no `zagent containers --yes --volumes`: os sem dono e os volumes sem uso também.
    const r2 = await removeLeftovers(mine(await listLeftovers(bin)), bin, { unowned: true, volumes: true });
    assert.ok(r2.removed.includes(`zt-semdono-${tag}`));
    assert.ok(r2.removed.includes(vol));
  } finally {
    for (const n of ['morto', 'vivo', 'semdono']) spawnSync(bin, ['rm', '-f', `zt-${n}-${tag}`], { stdio: 'ignore' });
    spawnSync(bin, ['volume', 'rm', vol], { stdio: 'ignore' });
  }
});

test('planRun com a rede só da API: rede interna, proxy no ambiente, nunca a rede do host', () => {
  const plan = planRun({
    launch: { bin: 'claude', args: [], env: {}, files: [] },
    ws: { cwd: '/p/w', branch: 'b', baseRef: 'x', isolated: true },
    agent: { id: 'a', name: 'a' }, name: 'n', dir: '/tmp/d', image: 'img', runtime: 'docker', user: '1000:1000',
    info: { host: '172.30.0.1', listen: true }, mcpPort: 5000,
    egress: { network: 'zagent-egress', proxy: 'http://172.30.0.1:4000', gateway: '172.30.0.1' },
  });
  const i = plan.args.indexOf('--network');
  assert.equal(plan.args[i + 1], 'zagent-egress');
  assert.ok(!plan.args.includes('host'));
  assert.equal(plan.env.HTTPS_PROXY, 'http://172.30.0.1:4000');
  assert.equal(plan.env.http_proxy, 'http://172.30.0.1:4000');
  assert.match(plan.env.NO_PROXY, /^172\.30\.0\.1,/);
  // Os valores vão pelo ambiente do processo docker; no comando, só os nomes.
  assert.ok(!plan.args.some((a) => a.includes('4000')));
});

const NET_PROBE = `
const net = require('net');
const r = {};
const tryConnect = (host, port) => new Promise((res) => {
  const s = net.connect({ host, port, timeout: 4000 }, () => { s.destroy(); res('open'); });
  s.on('error', (e) => res(e.code || 'erro'));
  s.on('timeout', () => { s.destroy(); res('timeout'); });
});
const viaProxy = (target, payload) => new Promise((res) => {
  const u = new URL(process.env.HTTPS_PROXY);
  const s = net.connect(Number(u.port), u.hostname);
  let buf = '';
  s.on('data', (c) => {
    buf += c;
    if (buf.startsWith('HTTP/1.1 200') && buf.includes('\\r\\n\\r\\n') && payload) { s.write(payload); payload = ''; return; }
    if (buf.includes('\\r\\n\\r\\n') && (!buf.startsWith('HTTP/1.1 200') || buf.split('\\r\\n\\r\\n')[1] || payload === null)) { s.destroy(); res(buf); }
  });
  s.on('error', (e) => res('erro ' + e.code));
  setTimeout(() => { s.destroy(); res('timeout ' + buf); }, 15000);
  s.write('CONNECT ' + target + ' HTTP/1.1\\r\\nHost: ' + target + '\\r\\n\\r\\n');
});
(async () => {
  r.proxy = !!process.env.HTTPS_PROXY;
  r.direct = await tryConnect('1.1.1.1', 443);
  r.allowed = await viaProxy(process.env.P_ALLOWED, 'oi');
  r.denied = (await viaProxy(process.env.P_DENIED, 'oi')).split('\\r\\n')[0];
  if (process.env.P_INTERNET) r.api = (await viaProxy('api.anthropic.com:443', null)).split('\\r\\n')[0];
  try {
    r.mcpAgent = (await fetch(process.env.P_MCP + '/agent/zz', { method: 'POST', body: '{}' })).status;
  } catch (e) { r.mcpErr = String(e); }
  console.log(JSON.stringify(r));
})();
`;

const dockerEngine = (() => {
  if (process.env.ZAGENT_CONTAINER_RUNTIME === 'podman' || process.platform !== 'linux') return false;
  try {
    return !/Docker Desktop|rootless/i.test(execFileSync('docker', ['info', '--format', '{{.OperatingSystem}} {{json .SecurityOptions}}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return false;
  }
})();

test('rede só da API: sem rota para fora; o proxy abre só o liberado; o MCP do zAgent responde', { skip: !posix || !dockerEngine || (!hasImage() && process.env.ZAGENT_TEST_REQUIRE_DOCKER !== '1'), timeout: 300000 }, async () => {
  const zhome = mkdtempSync(join(tmpdir(), 'zagent-net-'));
  const echo = netServer((c) => c.on('data', (d) => c.write('eco:' + d)));
  const other = netServer((c) => c.end('não devia chegar'));
  await new Promise<void>((r) => echo.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  const ep = (echo.address() as { port: number }).port;
  const op = (other.address() as { port: number }).port;
  const host = await startMcpHost((id) => (id === null ? fakeProject : undefined), () => {});
  const ct = new ContainerTarget({
    base: join(zhome, 'containers'), image: IMAGE,
    mcp: { port: () => host.port, listen: (h) => host.listen(h) },
    network: () => 'api',
    allowHosts: () => [`127.0.0.1:${ep}`],
  });
  try {
    const c = await runProbe(ct, newRepo(), {
      P_ALLOWED: `127.0.0.1:${ep}`, P_DENIED: `127.0.0.1:${op}`, P_MCP: `http://127.0.0.1:${host.port}`,
      ...(process.env.ZAGENT_TEST_INTERNET === '1' ? { P_INTERNET: '1' } : {}),
    }, 'net1', NET_PROBE);
    assert.equal(c.r.proxy, true);
    assert.notEqual(c.r.direct, 'open', 'o container saiu direto para a internet');
    assert.match(String(c.r.allowed), /^HTTP\/1.1 200[\s\S]*eco:oi$/);
    assert.equal(c.r.denied, 'HTTP/1.1 403 Forbidden');
    if (process.env.ZAGENT_TEST_INTERNET === '1') assert.equal(c.r.api, 'HTTP/1.1 200 Connection Established');
    assert.equal(c.r.mcpErr, undefined, String(c.r.mcpErr));
    assert.equal(c.r.mcpAgent, 401);
  } finally {
    ct.close();
    host.close();
    echo.close();
    other.close();
    rmSync(zhome, { recursive: true, force: true });
  }
});

test('defaultRouteIPv4: acha a interface da rota padrão e o IPv4 dela', async () => {
  const { defaultRouteIPv4 } = await import('../../src/core/exec/container');
  const head = 'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\n';
  assert.equal(defaultRouteIPv4(head + 'eth9\t0000A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\n'), undefined);
  const ext = Object.entries(osIfaces()).find(([, as]) => as?.some((a) => a.family === 'IPv4' && !a.internal));
  if (ext) {
    const ip = ext[1]!.find((a) => a.family === 'IPv4' && !a.internal)!.address;
    assert.equal(defaultRouteIPv4(head + `${ext[0]}\t00000000\t0100A8C0\t0003\t0\t0\t0\t00000000\n`), ip);
  }
  assert.equal(defaultRouteIPv4(head + 'lo\t00000000\t00000000\t0001\t0\t0\t0\t00000000\n'), undefined);
});
