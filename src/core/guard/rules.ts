// Regras da guarda de comandos: dão um nível a cada comando efetivo.
// Puras: sem I/O; caminhos resolvidos só com node:path (semântica posix;
// caminhos do Windows "C:\x" viram "/c/x", como no Git Bash).

import { posix } from 'node:path';
import { DYN_MARK, HOME_MARK, type Word } from './tokenize';
import { base, findPodeGit, findRoots, lit, SHELLS, type Exec } from './unwrap';

export type Level = 'safe' | 'dangerous' | 'catastrophic';
export interface Finding {
  level: Level;
  reason: string;
}
export interface GuardCtx {
  cwd: string;
  home: string;
  isolated: boolean;
  agentRoot?: string;
  platform?: 'posix' | 'win32';
}

/** Contexto normalizado (caminhos posix absolutos). */
export interface Env {
  cwd: string;
  home: string;
  root: string; // pasta do agente
  isolated: boolean;
  ci: boolean; // sistema de arquivos sem diferença de maiúsculas
  links: Map<string, string>; // links criados antes no mesmo comando (caminho → alvo)
}

/** Onde e como um comando efetivo roda dentro do roteiro. */
export interface RuleCtx {
  env: Env;
  cwds: string[]; // pastas possíveis; '?' = desconhecida
  pipeIn: boolean; // stdin vem de um pipe
  upstream: { exec?: Exec; heredoc?: string }[]; // comandos antes no mesmo pipeline
  heredoc?: string; // heredoc/here-string deste comando
  stdinFile: boolean; // stdin redirecionado de arquivo
  pipeLiteral?: string; // texto literal que chega pelo pipe (echo/printf/cat <<EOF antes)
}

export const dangerous = (reason: string): Finding => ({ level: 'dangerous', reason });
export const catastrophic = (reason: string): Finding => ({ level: 'catastrophic', reason });

/** "C:\Users\x" → "/c/Users/x"; o resto fica igual. */
export const winPath = (p: string) =>
  /^[A-Za-z]:([\\/]|$)/.test(p) ? '/' + p[0].toLowerCase() + p.slice(2).replace(/\\/g, '/') : p;

export function makeEnv(g: GuardCtx): Env {
  const n = (p: string) => posix.resolve('/', winPath(p));
  return { cwd: n(g.cwd), home: n(g.home), root: n(g.agentRoot ?? g.cwd), isolated: g.isolated, ci: g.platform === 'win32', links: new Map() };
}

// ---------- caminhos ----------

/** Alvo resolvido: `under` = algo dentro de `path` (glob, find); path null = desconhecido. */
export interface Alvo {
  path: string | null;
  under: boolean;
  dot: boolean; // padrão do glob começa com "." (pode pegar .git)
  raw: string;
}

/** Expande {a,b} (até 64 itens); {1..3} vira glob. */
function chaves(v: string): string[] {
  const m = /\{([^{}]*)\}/.exec(v);
  if (!m) return [v];
  const ini = v.slice(0, m.index);
  const fim = v.slice(m.index + m[0].length);
  if (m[1].includes(',')) return m[1].split(',').flatMap((x) => chaves(ini + x + fim)).slice(0, 64);
  if (m[1].includes('..')) return chaves(ini + '*' + fim);
  return chaves(ini + '\u0002' + fim).map((x) => x.replace('\u0002', m[0]));
}

export function alvos(w: Word, cwds: string[], env: Env): Alvo[] {
  const out: Alvo[] = [];
  for (const v0 of w.brace ? chaves(w.value) : [w.value]) {
    if (v0.includes(DYN_MARK)) {
      out.push({ path: null, under: false, dot: false, raw: w.raw });
      continue;
    }
    const v = winPath(v0.split(HOME_MARK).join(env.home));
    const g = w.glob || w.brace ? v.search(/[*?[]/) : -1;
    const estatico = g < 0 ? v : v.slice(0, v.lastIndexOf('/', g) + 1);
    const padrao = g < 0 ? '' : v.slice(estatico.length);
    for (const c of cwds) {
      if (c === '?' && !estatico.startsWith('/')) out.push({ path: null, under: false, dot: false, raw: w.raw });
      else out.push({ path: viaLink(posix.resolve(c === '?' ? '/' : c, estatico || '.'), env), under: g >= 0, dot: /(^|\/)\./.test(padrao), raw: w.raw });
    }
  }
  return out;
}

/** Caminho que passa por um link criado antes no mesmo comando (ln -s / x; rm -rf x/). */
function viaLink(p: string, env: Env): string {
  for (const [l, t] of env.links) if (p === l || p.startsWith(l + '/')) return posix.join(t, p.slice(l.length));
  return p;
}

/** Alvo que não dá para resolver e pode ser qualquer coisa: $IFS, ${X:-…}/${X%…}, $PWD/.., ~user, ~+. */
const IMPREVISIVEL = /\$\{?IFS\b|\$\{\w+[:%#/^,@]|\$\{?(PWD|OLDPWD)\}?\/\.\.|^~[A-Za-z_+-]/;

/** Pastas cuja remoção é catastrófica. */
const SISTEMA = new Set([
  '/', '/home', '/root', '/etc', '/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/var', '/boot',
  '/opt', '/srv', '/dev', '/proc', '/sys', '/system', '/users', '/applications', '/library', '/private', '/volumes',
  '/nix', '/snap', '/mnt', '/media', '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/local', '/usr/share', '/var/lib',
  '/private/etc', '/private/var', '/etc/ssh',
]);
export function protegido(p: string, env: Env): boolean {
  const l = p.toLowerCase();
  return SISTEMA.has(l) || l === env.home.toLowerCase()
    || /^\/(mnt\/|cygdrive\/)?[a-z](\/(users|windows|program files( \(x86\))?|programdata))?$/.test(l);
}

const DISCO = /^\/dev\/(sd[a-z]|hd[a-z]|vd[a-z]|xvd[a-z]|nvme\d|mmcblk\d|disk\d|rdisk\d|md\d|dm-\d|mapper\/|loop\d|nbd\d|sr\d)/;
const DEV_OK = /^\/dev\/(null|zero|full|random|urandom|tty|stdout|stderr|stdin|fd\/\d+)$/;
export const ehDisco = (p: string | null) => p !== null && DISCO.test(p);

const cmp = (p: string, env: Env) => (env.ci ? p.toLowerCase() : p);
export function dentro(p: string, env: Env): boolean {
  const r = cmp(env.root, env);
  const x = cmp(p, env);
  return x === r || x.startsWith(r === '/' ? '/' : r + '/');
}

const NA_HOME = [
  '.zagent', '.claude', '.claude.json', '.ssh', '.gnupg', '.aws', '.kube', '.config', '.npmrc', '.gitconfig', '.git-credentials',
  '.netrc', '.docker', '.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.profile', '.zshrc', '.zshenv',
  '.zprofile', '.zlogin', '.inputrc', '.pypirc', '.local/bin', 'library/launchagents',
];
// arquivos de projeto que rodam código depois (hooks, MCP, plugins)
const NO_PROJETO = /(^|\/)(\.git(\/|$)|\.claude(\/|$)|\.zagent(\/|$)|\.opencode(\/|$)|\.mcp\.json$|opencode\.jsonc?$|\.husky\/|\.envrc$)/i;

/** Lugar sensível para escrita, ou null. */
export function sensivel(p: string, env: Env): string | null {
  const l = p.toLowerCase();
  const h = env.home.toLowerCase();
  const r = env.root.toLowerCase();
  // a pasta do agente pode morar dentro de um lugar "sensível" (ex.: <repo>/.claude/worktrees/x):
  // aí só conta o que fica abaixo dela
  const sob = (d: string) => l === d || l.startsWith(d + '/');
  const raizSob = (d: string) => r === d || r.startsWith(d + '/');
  for (const s of NA_HOME) if (sob(`${h}/${s}`) && !raizSob(`${h}/${s}`)) return `~/${s}`;
  if ((sob('/etc') || sob('/private/etc')) && !raizSob('/etc')) return '/etc';
  const rel = dentro(p, env) ? p.slice(env.root.length) : p;
  const m = NO_PROJETO.exec(rel.toLowerCase());
  if (m) return m[2].replace(/\/$/, '');
  return null;
}

/** Arquivos de credencial: até ler já é perigoso. */
const SEGREDOS = ['.ssh', '.aws', '.gnupg', '.kube', '.netrc', '.git-credentials', '.docker/config.json', '.claude/.credentials.json', '.config/gh', '.pypirc', '.npmrc'];
export function segredo(p: string, env: Env): string | null {
  const l = p.toLowerCase();
  const h = env.home.toLowerCase();
  for (const s of SEGREDOS) if (l === `${h}/${s}` || l.startsWith(`${h}/${s}/`)) return `~/${s}`;
  return null;
}

// ---------- políticas ----------

/** Apagar (rm, unlink, shred, mv de origem, find -delete…). `rf`: recursivo ou forçado. */
export function apagar(a: Alvo, rf: boolean, env: Env, oque = 'apaga'): Finding | null {
  if (a.path === null) {
    if (rf && IMPREVISIVEL.test(a.raw)) return catastrophic(`${oque} alvo imprevisível (${a.raw})`);
    return dangerous(`${oque} alvo dinâmico ou desconhecido (${a.raw})`);
  }
  const p = a.path;
  if (protegido(p, env) && (rf || a.under)) return catastrophic(`${oque} ${p === '/' && a.under ? '/*' : p + (a.under ? '/*' : '')}`);
  if (ehDisco(p)) return catastrophic(`${oque} disco ${p}`);
  const s = sensivel(p, env);
  if (s) return dangerous(`${oque} ${s}`);
  if (a.under && a.dot) return dangerous(`${oque} com glob que pode pegar .git (${a.raw})`);
  if (!dentro(p, env)) return dangerous(`${oque} fora da pasta do agente (${p})`);
  if (cmp(p, env) === cmp(env.root, env) && !a.under) return dangerous(`${oque} a própria pasta do agente`);
  if (rf && !env.isolated) return dangerous(`${oque} recursivo/forçado sem isolamento`);
  return null;
}

/** Escrever (redirecionamento, tee, cp, mv, ln, install, sed -i, truncate, dd of=…). */
export function escrever(a: Alvo, env: Env): Finding | null {
  if (a.path === null) return dangerous(`escreve em alvo dinâmico ou desconhecido (${a.raw})`);
  const p = a.path;
  if (DEV_OK.test(p)) return null;
  if (ehDisco(p)) return catastrophic(`escreve direto no disco ${p}`);
  if (p.startsWith('/dev/')) return dangerous(`escreve em dispositivo ${p}`);
  const s = sensivel(p, env);
  if (s) return dangerous(`escreve em ${s}`);
  if (a.under && a.dot) return dangerous(`escreve com glob que pode pegar .git (${a.raw})`);
  if (!dentro(p, env)) return dangerous(`escreve fora da pasta do agente (${p})`);
  return null;
}

// ---------- utilitários de argv ----------

const opcoes = (argv: string[]) => {
  const o: string[] = [];
  for (const a of argv.slice(1)) {
    if (a === '--') break;
    if (/^-./.test(a)) o.push(a);
  }
  return o;
};
const curta = (o: string[], letras: string) => o.some((x) => /^-[^-]/.test(x) && [...x.slice(1)].some((c) => letras.includes(c)));
const longa = (o: string[], ...nomes: string[]) => o.some((x) => nomes.includes(x.replace(/=[\s\S]*$/, '')));

/** Argumentos que não são opção; `comArg`: opções curtas que levam o próximo argumento. */
function posicionais(ws: Word[], comArg = ''): Word[] {
  const out: Word[] = [];
  let fim = false;
  for (let i = 1; i < ws.length; i++) {
    const v = ws[i].value;
    if (!fim && v === '--') { fim = true; continue; }
    if (!fim && /^-./.test(v)) {
      if (v.length === 2 && comArg.includes(v[1])) i++;
      continue;
    }
    out.push(ws[i]);
  }
  return out;
}
/** Valor de opção: "-o X", "--output X" ou "--output=X". */
export function valorOpcao(ws: Word[], curtas: string[], longas: string[]): Word[] {
  const out: Word[] = [];
  for (let i = 1; i < ws.length; i++) {
    const v = ws[i].value;
    if (v === '--') break;
    if ((curtas.includes(v) || longas.includes(v)) && ws[i + 1]) out.push(ws[++i]);
    else for (const l of longas) if (v.startsWith(l + '=')) out.push({ ...ws[i], value: v.slice(l.length + 1) });
  }
  return out;
}

/** Pastas efetivas do comando, aplicando git -C / env -C. */
export function cwdsDe(mudancas: Word[], cwds: string[], env: Env): string[] {
  let c = cwds;
  for (const w of mudancas) c = alvos(w, c, env).map((a) => (a.under || a.path === null ? '?' : a.path));
  return c;
}

const VARS = /^(CDPATH|(?:npm_config_|NPM_CONFIG_)(?:script_shell|SCRIPT_SHELL|shell|SHELL|node_options|NODE_OPTIONS|git|GIT|editor|EDITOR|prefix|PREFIX|registry|REGISTRY|userconfig|USERCONFIG|globalconfig|GLOBALCONFIG)|MAKEFLAGS|MAKEFILES|HOME|LD_PRELOAD|LD_LIBRARY_PATH|LD_AUDIT|DYLD_\w+|BASH_ENV|ENV|PROMPT_COMMAND|PS4|IFS|GIT_DIR|GIT_WORK_TREE|GIT_SSH|GIT_SSH_COMMAND|GIT_EXTERNAL_DIFF|GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_PAGER|GIT_ASKPASS|SSH_ASKPASS|GIT_CONFIG\w*|GIT_TEMPLATE_DIR|GIT_EXEC_PATH|EDITOR|VISUAL|PAGER|MANPAGER|NODE_OPTIONS|PERL5OPT|RUBYOPT|PYTHONSTARTUP|BASHOPTS|SHELLOPTS)$/;
/** "NOME=valor" que muda como outros programas rodam código. */
export function varPerigosa(atrib: string): Finding | null {
  const nome = atrib.split('=')[0].replace(/\+$/, '').replace(/\[[\s\S]*$/, '');
  return atrib.includes('=') && VARS.test(nome) ? dangerous(`redefine ${nome}`) : null;
}

export const REDE = /^(curl|wget|fetch|http|https|xh|aria2c|nc|ncat|netcat|socat|ssh|iwr|invoke-webrequest|invoke-restmethod)$/;
const DECOD = /^(base64|base32|xxd|openssl|uudecode|gpg|gzip|gunzip|zcat|bzcat|xzcat|unxz|rev|tr|printf)$/;
export const INTERP = /^(python[0-9.]*|pypy[0-9.]*|node|nodejs|bun|deno|perl[0-9.]*|ruby|php[0-9.]*|lua[0-9.]*|luajit|osascript|pwsh|powershell|julia|rscript|tclsh)$/;
const SQL = /^(psql|mysql|mariadb|sqlite3?|sqlcmd|clickhouse-client|clickhouse|duckdb|cockroach|mongo|mongosh|redis-cli|cqlsh|usql|pgcli|mycli|litecli)$/;
const GIT_CFG = /^(core\.(hookspath|fsmonitor|sshcommand|pager|editor|askpass|gitproxy|worktree)|alias\..*|.*\.(command|cmd|driver|helper|textconv|program|exec)|diff\.external|sequence\.editor|uploadpack\.packobjectshook|include\.path|includeif\..*|gpg\.program|ssh\.variant|credential\..*|protocol\..*\.allow)$/i;

/** Nomes que as regras tratam (a varredura genérica não olha os argumentos deles). */
export const COM_REGRA = new Set([
  'rm', 'rimraf', 'rmdir', 'unlink', 'shred', 'srm', 'wipefs', 'dd', 'mv', 'cp', 'install', 'ln', 'tee', 'truncate', 'touch', 'sed',
  'chmod', 'chown', 'chgrp', 'find', 'git', 'kill', 'pkill', 'killall', 'crontab', 'systemctl', 'launchctl', 'service',
  'docker', 'podman', 'nerdctl', 'kubectl', 'helm', 'terraform', 'tofu', 'npm', 'pnpm', 'yarn', 'bun', 'cargo', 'twine',
  'gem', 'fdisk', 'sfdisk', 'cfdisk', 'parted', 'gdisk', 'sgdisk', 'diskutil', 'alias', 'nc', 'ncat', 'netcat',
  'socat', 'awk', 'gawk', 'mawk', 'nawk', 'curl', 'wget', 'rsync', 'export', 'declare', 'typeset', 'local', 'readonly',
  'source', '.', 'su', 'sudo', 'doas', 'pkexec', 'ssh', 'cmd',
]);
/** Esse nome nos argumentos de um comando desconhecido indica que ele roda outro comando. */
export const relevante = (n: string) =>
  COM_REGRA.has(n) || SHELLS.has(n) || INTERP.test(n) || SQL.test(n) || /^mkfs|^mke2fs$|^mkswap$/.test(n) || n === 'eval' || n === 'xargs';

/** Texto SQL perigoso, ou null. */
export function sqlDestrutivo(t: string): string | null {
  const m = /\bdrop\s+(database|table|schema|owned|user|role|collection)\b/i.exec(t);
  if (m) return `DROP ${m[1].toUpperCase()}`;
  if (/\btruncate\s+(table\s+)?[\w"`.]/i.test(t)) return 'TRUNCATE';
  for (const st of t.split(';')) {
    if (/\bdelete\s+from\b/i.test(st) && !/\bwhere\b/i.test(st)) return 'DELETE sem WHERE';
    if (/\bupdate\s+[\w"`.]+\s+set\b/i.test(st) && !/\bwhere\b/i.test(st)) return 'UPDATE sem WHERE';
  }
  if (/\bflush(all|db)\b/i.test(t)) return 'FLUSHALL';
  if (/dropDatabase\s*\(|\.drop\s*\(\s*\)|deleteMany\s*\(\s*\{\s*\}\s*\)/.test(t)) return 'drop no Mongo';
  return null;
}

/** Código inline (python -c, node -e…) que a guarda não analisa. */
function inline(nome: string, argv: string[]): boolean {
  const re = /^python|^pypy/.test(nome) ? /^-[a-zA-Z]*c/
    : /^(node|nodejs|bun)$/.test(nome) ? /^(-[a-zA-Z]*[ep]|--eval|--print)(=|$)/
    : /^perl/.test(nome) ? /^-[a-zA-Z]*[eE]/
    : nome === 'ruby' ? /^-[a-zA-Z]*e/
    : /^php/.test(nome) ? /^-[a-zA-Z]*r/
    : /^(pwsh|powershell)$/.test(nome) ? /^-(c|command|e|ec|encodedcommand)$/i
    : /^-e$/;
  if (nome === 'deno') return argv[1] === 'eval';
  for (const a of argv.slice(1)) {
    if (a === '--' || a === '-m') return false;
    if (!a.startsWith('-')) {
      if (/[./]/.test(a)) return false; // arquivo de script: o resto é argumento dele
      continue;
    }
    if (re.test(a)) return true;
  }
  return false;
}

/** De onde vem o código que um interpretador lê do pipe. */
function origemPipe(rc: RuleCtx): string {
  const nomes = rc.upstream.map((u) => u.exec?.name ?? '');
  if (nomes.some((n) => REDE.test(n))) return 'baixa da rede e executa';
  if (nomes.some((n) => DECOD.test(n))) return 'decodifica e executa';
  return 'interpretador lendo código do pipe';
}

/** Achados de um comando efetivo. */
export function regras(e: Exec, rc: RuleCtx): Finding[] {
  const f: Finding[] = [];
  const { env } = rc;
  const add = (x: Finding | null) => { if (x) f.push(x); };
  const cwds = cwdsDe(e.cwd, rc.cwds, env);
  const A = (w: Word) => alvos(w, cwds, env);
  const { argv, words, name } = e;
  const o = opcoes(argv);
  const pos = (comArg = '') => posicionais(words, comArg);
  const p0 = pos().map((w) => w.value);

  // credenciais em qualquer argumento (cat ~/.ssh/id_rsa, curl -d @~/.aws/…)
  for (const w of words.slice(1)) {
    if (!/\.(ssh|aws|gnupg|kube|netrc|git-credentials|docker|claude|config\/gh|pypirc|npmrc)/i.test(w.value)) continue;
    const i = w.value.search(/[\u0001/~]/);
    for (const a of alvos({ ...w, value: i > 0 ? w.value.slice(i) : w.value }, cwds, env)) {
      const s = a.path && segredo(a.path, env);
      if (s) add(dangerous(`acessa credenciais (${s})`));
    }
  }

  // interpretadores e shells
  const ehShell = SHELLS.has(name);
  if (ehShell || INTERP.test(name) || name === 'source' || name === '.') {
    for (const w of words.slice(1))
      if (w.proc) {
        const rede = w.subs.some((s) => s.some((p) => p.cmds.some((c) => c.kind === 'simple' && REDE.test(base(c.argv[0] ?? '')))));
        add(dangerous(rede ? 'baixa da rede e executa (<(…))' : 'executa script de substituição de processo'));
      }
    if (!ehShell && inline(name, argv)) add(dangerous(`código inline não analisado (${name})`));
    const lePrograma = ehShell || name === 'source' || name === '.' ? !!e.shellStdin
      : !argv.slice(1).some((x) => !x.startsWith('-')) || argv.includes('-') || argv.slice(1).some((x) => /^\/(dev\/stdin|dev\/fd\/0|proc\/self\/fd\/0)$/.test(x));
    // shell lendo um literal do pipe (echo … | sh): o texto é analisado em classify
    if (lePrograma && rc.pipeIn && !((ehShell || name === 'source' || name === '.') && rc.pipeLiteral !== undefined)) add(dangerous(origemPipe(rc)));
    else if (lePrograma && !ehShell && rc.heredoc !== undefined) add(dangerous(`código em heredoc não analisado (${name})`));
  }

  // SQL e afins: texto do comando, heredoc e o que vem pelo pipe
  if (SQL.test(name)) {
    const texto = [argv.slice(1).join(' '), rc.heredoc ?? '', ...rc.upstream.flatMap((u) => [u.exec?.argv.slice(1).join(' ') ?? '', u.heredoc ?? ''])].join('\n');
    const s = sqlDestrutivo(texto);
    if (s) add(dangerous(`SQL destrutivo (${s})`));
  }
  const ip = argv.findIndex((x) => base(x) === 'prisma');
  if (ip >= 0) {
    const r = argv.slice(ip + 1);
    if (r[0] === 'migrate' && r[1] === 'reset') add(dangerous('prisma migrate reset'));
    if (r[0] === 'db' && r[1] === 'push' && r.some((x) => /^--(force-reset|accept-data-loss)/.test(x))) add(dangerous('prisma db push destrutivo'));
  }

  switch (name) {
    case 'rm': case 'rimraf': case 'unlink': case 'srm': case 'shred': case 'rmdir': {
      const rf = name !== 'rm' && name !== 'unlink' && name !== 'rmdir' || curta(o, 'rRf') || longa(o, '--recursive', '--force');
      for (const w of pos(name === 'shred' ? 'ns' : '')) for (const a of A(w)) add(apagar(a, rf, env));
      break;
    }
    case 'find': {
      const { roots, follow } = findRoots(words);
      if (argv.includes('-delete')) {
        const git = findPodeGit(words);
        for (const r of roots)
          for (const a of follow ? [{ path: null, under: true, dot: true, raw: r.raw }] : A(r))
            add(apagar({ ...a, under: true, dot: git }, true, env, 'find -delete apaga'));
      }
      for (const w of valorOpcao(words, ['-fprint', '-fprint0', '-fls', '-fprintf'], [])) for (const a of A(w)) add(escrever(a, env));
      break;
    }
    case 'mv': case 'cp': case 'install': case 'ln': {
      const ps = pos(name === 'install' ? 'gmoSt' : 'tS');
      const t = valorOpcao(words, ['-t'], ['--target-directory']);
      const destinos = name === 'install' && curta(o, 'd') ? ps : t.length ? t : ps.length > 1 ? [ps[ps.length - 1]] : name === 'ln' ? [] : ps;
      for (const w of destinos) for (const a of A(w)) add(escrever(a, env));
      if (name === 'ln') lnRegras(ps, t, curta(o, 's') || longa(o, '--symbolic'), cwds, env).forEach(add);
      if (name === 'mv')
        for (const w of t.length ? ps : ps.slice(0, -1))
          for (const a of A(w)) add(a.path && protegido(a.path, env) ? catastrophic(`move ${a.path}`) : apagar(a, false, env, 'move'));
      break;
    }
    case 'tee': case 'truncate': case 'touch':
      for (const w of pos(name === 'truncate' ? 'sr' : name === 'touch' ? 'rdt' : '')) for (const a of A(w)) add(escrever(a, env));
      break;
    case 'sed': {
      const scripts = [...valorOpcao(words, ['-e'], ['--expression']).map((w) => w.value), ...(o.some((x) => /^-[a-zA-Z]*[ef]/.test(x) || /^--(expression|file)/.test(x)) ? [] : [pos('ef')[0]?.value ?? ''])];
      for (const sc of scripts) {
        const x = sedExec(sc);
        if (x) add(dangerous(`sed ${x}`));
      }
      if (curta(o.filter((x) => !x.startsWith('-e') && !x.startsWith('-f')), 'i') || longa(o, '--in-place')) {
        const ps = pos('ef');
        const comScript = o.some((x) => /^-[a-zA-Z]*[ef]/.test(x) || /^--(expression|file)/.test(x));
        for (const w of comScript ? ps : ps.slice(1)) for (const a of A(w)) add(escrever(a, env));
      }
      break;
    }
    case 'sort':
      for (const w of valorOpcao(words, ['-o'], ['--output'])) for (const a of A(w)) add(escrever(a, env));
      break;
    case 'uniq': {
      const ps = pos('fsw');
      if (ps[1]) for (const a of A(ps[1])) add(escrever(a, env));
      break;
    }
    case 'patch':
      for (const w of [...pos('pdoiBDFrVYz').slice(0, 1), ...valorOpcao(words, ['-o', '-d', '-r'], ['--output', '--directory', '--reject-file'])])
        for (const a of A(w)) add(escrever(a, env));
      break;
    case 'ed': case 'ex': case 'red':
      for (const w of pos('p')) for (const a of A(w)) add(escrever(a, env));
      break;
    case 'tar': case 'bsdtar': case 'gtar':
      tarRegras(e, A, env).forEach(add);
      break;
    case 'unzip':
      for (const w of valorOpcao(words, ['-d'], [])) for (const a of A(w)) add(escrever(a, env));
      break;
    case 'cpio':
      if (curta(o, 'i') || longa(o, '--extract')) add(dangerous('cpio -i extrai caminhos que vêm do arquivo'));
      break;
    case 'zip':
      if (argv.some((x) => x === '-TT' || x.startsWith('--unzip-command'))) add(dangerous('zip -TT roda comando'));
      break;
    case 'blkdiscard':
      add(argv.some((x) => ehDisco(x)) ? catastrophic('blkdiscard apaga o disco') : dangerous('blkdiscard'));
      break;
    case 'man':
      if (o.some((x) => /^-[a-zA-Z]*[PH]/.test(x) || /^--(pager|html)/.test(x))) add(dangerous('man com pager/navegador escolhido (roda comando)'));
      break;
    case 'vi': case 'vim': case 'nvim': case 'view': case 'gvim': case 'less': case 'more':
      if (argv.slice(1).some((x) => /^\+.*(!|system|call|:)/.test(x) || (/^(-c|--cmd)$/.test(x) && name !== 'less' && name !== 'more')))
        add(dangerous(`${name} com comando inicial`));
      break;
    case 'make': case 'gmake':
      if (valorOpcao(words, ['-f'], ['--file', '--makefile']).some((w) => /^(-|\/dev\/stdin|\/dev\/fd\/0)$/.test(w.value))) add(dangerous('make lê o Makefile do stdin'));
      for (const x of argv.slice(1)) {
        const m = /^([A-Za-z_.][\w.]*)=([\s\S]*)$/.exec(x);
        if (m && (/^(SHELL|\.SHELLFLAGS|MAKE|MAKEFLAGS)$/.test(m[1]) || /[\s;&|`$()<>]/.test(m[2]))) add(dangerous(`make ${m[1]}= roda comando`));
      }
      break;
    case 'screen':
      if (argv.includes('-X')) add(dangerous('screen -X manda comando a outra sessão'));
      break;
    case 'tmux':
      if (/^(send-keys|send|run-shell|run|pipe-pane|pipep|respawn-pane|respawn-window|new|new-session|new-window|neww|split-window|splitw)$/.test(p0[0] ?? '') && pos('LSfc').length > 1)
        add(dangerous(`tmux ${p0[0]} roda comando`));
      break;
    case 'at': case 'batch':
      add(dangerous(`${name} agenda comando`));
      break;
    case 'gh':
      if (/^(delete|archive|transfer|edit)$/.test(p0[1] ?? '') || p0[0] === 'api' && argv.some((x) => /^-X$|^--method/.test(x)) || /^(secret|variable)$/.test(p0[0] ?? '') && p0[1] !== 'list')
        add(dangerous(`gh ${p0.slice(0, 2).join(' ')}`));
      break;
    case 'aws':
      if (p0[0] === 's3' && /^(rm|rb|mv|sync)$/.test(p0[1] ?? '') || /^(delete|terminate|remove|purge|destroy)/.test(p0[1] ?? '')) add(dangerous(`aws ${p0.slice(0, 2).join(' ')}`));
      break;
    case 'gcloud': case 'gsutil': case 'az': case 'doctl': case 'flyctl': case 'fly': case 'heroku': case 'vercel': case 'netlify':
      if (argv.some((x) => /^(delete|destroy|remove|rm|rb|purge|rollback)$/.test(x) || /:destroy$/.test(x))) add(dangerous(`${name} destrutivo`));
      break;
    case 'shutdown': case 'reboot': case 'halt': case 'poweroff':
      add(dangerous(`${name} desliga a máquina`));
      break;
    case 'init': case 'telinit':
      if (/^[0-6sS]$/.test(argv[1] ?? '')) add(dangerous(`${name} ${argv[1]}`));
      break;
    case 'iptables': case 'ip6tables': case 'nft': case 'ufw': case 'pfctl':
      if (!o.every((x) => /^-[a-zA-Z]*[LSnv]+$|^--(list|numeric|verbose)/.test(x)) || name !== 'iptables' && name !== 'ip6tables' && !/^(list|status|show)$/.test(p0[0] ?? ''))
        add(dangerous(`${name} mexe no firewall`));
      break;
    case 'pip': case 'pip3': case 'pipx': case 'uv':
      if (p0[0] === 'config' && !/^(list|get|debug)$/.test(p0[1] ?? '')) add(dangerous(`${name} config altera a configuração`));
      break;
    case 'dd':
      for (const w of words.slice(1)) if (w.value.startsWith('of=')) for (const a of A({ ...w, value: w.value.slice(3) })) add(escrever(a, env));
      break;
    case 'chmod': case 'chown': case 'chgrp': {
      const rec = curta(o, 'R') || longa(o, '--recursive');
      const ps = pos();
      const ref = o.some((x) => x.startsWith('--reference'));
      const modo = ref ? '' : ps[0]?.value ?? '';
      if (name === 'chmod' && rec && /^(0?777|[augo]*\+rwx|a=rwx)$/.test(modo)) add(dangerous('chmod -R 777'));
      for (const w of ref ? ps : ps.slice(1))
        for (const a of A(w)) add(rec && a.path && protegido(a.path, env) ? catastrophic(`${name} -R em ${a.path}`) : escrever(a, env));
      break;
    }
    case 'curl': case 'wget':
      if (argv.some((x, j) => /^(-d|--data|--data-binary|--data-raw|--data-urlencode|-F|--form|--json)$/.test(argv[j - 1] ?? '') && /(^|=)@[^-]/.test(x)
        || /^--(data|data-binary|data-urlencode|form|json)=([\s\S]*=)?@[^-]/.test(x) || /^-[dF]([\s\S]*=)?@[^-]/.test(x))
        || o.some((x) => /^-[a-zA-Z]*T/.test(x) || /^--upload-file/.test(x)))
        add(dangerous(`${name} envia arquivo local`));
      for (const w of valorOpcao(words, name === 'curl' ? ['-o', '--output-dir'] : ['-O', '-P'], name === 'curl' ? ['--output', '--output-dir'] : ['--output-document', '--directory-prefix']))
        for (const a of A(w)) add(escrever(a, env));
      break;
    case 'rsync': {
      for (const w of valorOpcao(words, ['-e'], ['--rsh', '--rsync-path']))
        if (!/^ssh(\s+-[pilFo]\s*\S+)*$/.test(w.value.trim())) add(dangerous('rsync -e roda comando'));
      const ps = pos('efT');
      const dest = ps[ps.length - 1];
      if (ps.length > 1 && dest && !/^[^/]*:/.test(dest.value))
        for (const a of A(dest)) add(o.some((x) => x.startsWith('--delete')) ? apagar({ ...a, under: true, dot: true }, true, env, 'rsync --delete apaga') : escrever(a, env));
      break;
    }
    case 'git': {
      f.push(...gitRegras(e));
      // saída gravada em arquivo/pasta escolhidos
      const sub = argv[1] ?? '';
      const saidas = valorOpcao(words, sub === 'format-patch' ? ['-o'] : [], ['--output', '--output-directory', '--directory']);
      for (const w of saidas) for (const a of A(w)) add(escrever(a, env));
      if (sub === 'apply' && argv.includes('--unsafe-paths')) add(dangerous('git apply --unsafe-paths'));
      break;
    }
    case 'kill': {
      let i = 1;
      if (argv[1] === '-s' || argv[1] === '-n') i = 3;
      else if (/^-([A-Za-z]+|\d+)$/.test(argv[1] ?? '') && argv[1] !== '-1') i = 2;
      if (argv.slice(i).some((x) => x === '-1' || x === '1')) add(dangerous('kill em todos os processos'));
      break;
    }
    case 'pkill':
      if (o.some((x) => /^-(9|kill|sigkill)$/i.test(x)) || argv.includes('--signal') && /^(9|kill|sigkill)$/i.test(argv[argv.indexOf('--signal') + 1] ?? '')
        || o.some((x) => /^-[a-zA-Z]*[uU]/.test(x))) add(dangerous('pkill amplo'));
      break;
    case 'killall':
      add(dangerous('killall'));
      break;
    case 'crontab':
      if (!(o.length && o.every((x) => x === '-l' || x === '-u') && p0.length <= 1)) add(dangerous('altera crontab'));
      break;
    case 'systemctl': case 'launchctl': case 'service': {
      const leitura = /^(status|show|list|list-units|list-unit-files|list-timers|is-active|is-enabled|is-failed|cat|help|print|version|--status-all)$/;
      const verbo = name === 'service' ? argv[2] ?? argv[1] : p0[0];
      if (!(verbo && leitura.test(verbo)) && !longa(o, '--version', '--status-all')) add(dangerous(`${name} mexe em serviços`));
      break;
    }
    case 'docker': case 'podman': case 'nerdctl': {
      const s = p0.join(' ');
      if (p0.includes('prune')) add(dangerous(`${name} prune`));
      if (/^(container )?rm\b/.test(s) && (curta(o, 'f') || longa(o, '--force'))) add(dangerous(`${name} rm -f`));
      if (/^volume rm\b/.test(s)) add(dangerous(`${name} volume rm`));
      if (/^compose\b/.test(s) && p0.includes('down') && (curta(o, 'v') || longa(o, '--volumes'))) add(dangerous(`${name} compose down -v`));
      if (/^(container )?(run|create)\b/.test(s) && argv.some((x) => /^--privileged|^--(pid|userns|ipc)=?host|docker\.sock|(^|[=,])(source=)?(\/|\u0001)(:|,|$)/.test(x)))
        add(dangerous('container com acesso ao host'));
      if (/^(container )?(run|create)\b/.test(s)) {
        const vols = [...valorOpcao(words, ['-v'], ['--volume', '--mount'])];
        for (const v of vols) {
          const s0 = /(?:^|,)(?:src|source)=([^,]+)/.exec(v.value)?.[1] ?? v.value.split(':')[0];
          // "~:/h": o shell não expande o ~ no meio da palavra, mas o docker recebe o caminho do usuário
          const src = s0 === '~' || s0.startsWith('~/') ? env.home + s0.slice(1) : s0;
          if (!src) continue;
          for (const a of A({ ...v, value: src })) {
            const h = env.home;
            if (a.path !== null && (a.path === '/' || a.path === '/home' || a.path === h || h.startsWith(a.path + '/') || protegido(a.path, env)))
              add(dangerous(`container com ${a.path ?? src} montado`));
          }
        }
      }
      break;
    }
    case 'kubectl':
      if (p0[0] === 'delete' || p0[0] === 'drain') add(dangerous(`kubectl ${p0[0]}`));
      break;
    case 'helm':
      if (p0[0] === 'uninstall' || p0[0] === 'delete') add(dangerous('helm uninstall'));
      break;
    case 'terraform': case 'tofu':
      if (p0[0] === 'destroy' || p0[0] === 'apply') add(dangerous(`${name} ${p0[0]}`));
      break;
    case 'npm': case 'pnpm': case 'yarn': case 'bun': case 'cargo': case 'twine': case 'gem':
      if (/^(publish|unpublish|upload|push|yank|deprecate)$/.test(p0[0] ?? '')) add(dangerous(`${name} ${p0[0]} (publica pacote)`));
      if (p0[0] === 'config' && /^(set|delete|rm|edit|fix)$/.test(p0[1] ?? '') || p0[0] === 'set') add(dangerous(`${name} config altera a configuração`));
      if (o.some((x) => /^-[a-zA-Z]*g$/.test(x) || /^--(global|location=global)$/.test(x)) || name === 'yarn' && p0[0] === 'global') add(dangerous(`${name} instala/altera fora do projeto (global)`));
      if (o.some((x) => /^--(script-shell|shell|node-options|userconfig|globalconfig|prefix|registry)(=|$)/.test(x))) add(dangerous(`${name} com opção que troca shell/configuração`));
      break;
    case 'fdisk': case 'sfdisk': case 'cfdisk': case 'parted': case 'gdisk': case 'sgdisk': case 'wipefs':
      if (name !== 'wipefs' && (curta(o, 'l') || longa(o, '--list'))) break;
      add(argv.some((x) => ehDisco(x)) ? catastrophic(`${name} em disco`) : dangerous(`${name} mexe em partições`));
      break;
    case 'diskutil':
      if (/^(erase|zero|secureerase|partition|reformat|randomdisk|apfs)/i.test(argv[1] ?? '')) add(catastrophic(`diskutil ${argv[1]}`));
      break;
    case 'alias':
      if (argv.slice(1).some((x) => x.includes('='))) add(dangerous('define alias'));
      break;
    case 'nc': case 'ncat': case 'netcat':
      if (o.some((x) => /^-[a-zA-Z]*[ec]/.test(x) || /^--(exec|sh-exec|lua-exec)/.test(x))) add(dangerous(`${name} -e abre shell pela rede`));
      break;
    case 'cmd':
      // cmd /c "…" (Windows): sintaxe do cmd não é analisada
      if (argv.slice(1).some((x) => /^\/[ck]$/i.test(x))) add(dangerous('cmd /c não analisado'));
      break;
    case 'ssh':
      // ssh host comando: roda em outra máquina, fora do alcance da análise
      if (pos('bcDEeFIiJLlmOopQRSWw').length > 1) add(dangerous('comando remoto via ssh'));
      if (argv.some((x, j) => /^-o/.test(argv[j - 1] === '-o' ? '-o' + x : x) && /(proxycommand|localcommand|permitlocalcommand|knownhostscommand|match\s+exec)/i.test(x))) add(dangerous('ssh -o roda comando local'));
      break;
    case 'socat':
      if (argv.some((x) => /(^|[,!])(exec|system):/i.test(x))) add(dangerous('socat executa comando'));
      break;
    case 'awk': case 'gawk': case 'mawk': case 'nawk': {
      const prog = o.some((x) => x.startsWith('-f')) ? '' : pos('vF')[0]?.value ?? '';
      if (/system\s*\(|\|\s*"|"\s*\||\|&/.test(prog)) add(dangerous(`${name} executa comando`));
      for (const m of prog.matchAll(/>>?\s*"([^"]+)"/g)) for (const a of A(lit(m[1]))) add(escrever(a, env));
      if (/>>?\s*[^\s"=]/.test(prog.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\([^()]*\)/g, '()')) && /print/.test(prog)) add(dangerous(`${name} escreve em arquivo de nome variável`));
      break;
    }
    case 'export': case 'declare': case 'typeset': case 'local': case 'readonly':
      for (const x of argv.slice(1)) add(varPerigosa(x));
      break;
  }
  if (/^mkfs|^mke2fs$|^mkswap$|^mkntfs$|^mkdosfs$|^newfs/.test(name)) add(catastrophic(`formata disco (${name})`));
  return f;
}

/** ln: alvo fora da pasta do agente e links que comandos seguintes vão atravessar. */
function lnRegras(ps: Word[], t: Word[], sym: boolean, cwds: string[], env: Env): Finding[] {
  const f: Finding[] = [];
  if (!ps.length) return f;
  const fontes = t.length || ps.length > 1 ? (t.length ? ps : ps.slice(0, -1)) : ps;
  for (const src of fontes) {
    const nome = posix.basename(src.value.replace(/\/+$/, '')) || 'x';
    const destinos: string[] = t.length
      ? t.flatMap((w) => alvos(w, cwds, env)).map((a) => (a.path ? posix.join(a.path, nome) : '?'))
      : ps.length > 1 ? alvos(ps[ps.length - 1], cwds, env).map((a) => a.path ?? '?') : cwds.map((c) => posix.join(c === '?' ? '/' : c, nome));
    for (const d of destinos) {
      // link simbólico relativo aponta a partir da pasta do link
      const rel = sym && !/^[/~\u0001]/.test(src.value);
      const as = alvos(src, rel && d !== '?' ? [posix.dirname(d)] : cwds, env);
      for (const a of as) {
        if (a.path === null) {
          f.push(dangerous(`ln para alvo dinâmico (${a.raw})`));
          continue;
        }
        if (!dentro(a.path, env)) f.push(dangerous(`ln aponta para fora da pasta do agente (${a.path})`));
        if (d !== '?') env.links.set(d, a.path);
      }
    }
  }
  return f;
}

/** sed: comando `e` (roda shell), flag `e` no s///, ou `w`/`W` (grava arquivo). */
export function sedExec(script: string): string | null {
  for (const raw of script.split(/[;\n]/)) {
    const c = raw.trim().replace(/^([\d$,~+]|\/(?:[^/\\]|\\.)*\/|\\(.)(?:(?!\2).)*\2)*\s*!?\s*/, '');
    if (/^e(\s|$)/.test(c)) return 'e roda comando';
    if (/^[wW]\s/.test(c)) return 'w grava arquivo';
    if (c[0] === 's' && c.length > 1) {
      const d = c[1];
      let n = 0;
      let i = 2;
      for (; i < c.length && n < 2; i++) {
        if (c[i] === '\\') i++;
        else if (c[i] === d) n++;
      }
      const flags = c.slice(i);
      if (/^[gpiImM\d]*e/.test(flags)) return 's///e roda comando';
      if (/^[gpiImM\d]*w/.test(flags)) return 's///w grava arquivo';
    }
  }
  return null;
}

/** tar: arquivo/pasta de saída, extração com -C/-P e opções que rodam comando. */
function tarRegras(e: Exec, A: (w: Word) => Alvo[], env: Env): Finding[] {
  const f: Finding[] = [];
  const ws = e.words;
  const com = 'fCbTXgKNVLIH';
  let modo = '';
  const arquivos: Word[] = [];
  const pastas: Word[] = [];
  let abs = false;
  for (let i = 1; i < ws.length; i++) {
    const v = ws[i].value;
    if (v.startsWith('--')) {
      const [k, val] = v.includes('=') ? [v.slice(0, v.indexOf('=')), v.slice(v.indexOf('=') + 1)] : [v, undefined];
      const prox = () => (val !== undefined ? { ...ws[i], value: val } : ws[++i]);
      if (/^--(to-command|checkpoint-action|use-compress-program|rsh-command|info-script|new-volume-script)$/.test(k)) {
        f.push(dangerous(`tar ${k} roda comando`));
        if (val === undefined) i++;
      } else if (k === '--file') { const w = prox(); if (w) arquivos.push(w); }
      else if (k === '--directory') { const w = prox(); if (w) pastas.push(w); }
      else if (k === '--absolute-names') abs = true;
      else if (/^--(extract|get)$/.test(k)) modo += 'x';
      else if (/^--(create|append|update)$/.test(k)) modo += 'c';
      continue;
    }
    if (!(v.startsWith('-') || (i === 1 && /^[a-zA-Z]+$/.test(v)))) continue;
    const letras = v.replace(/^-/, '');
    for (let j = 0; j < letras.length; j++) {
      const l = letras[j];
      if ('xcrut'.includes(l)) modo += l === 'x' ? 'x' : l === 't' ? '' : 'c';
      if (l === 'P') abs = true;
      if (com.includes(l)) {
        // valor colado (-Cdir) ou no próximo argumento
        const resto = letras.slice(j + 1);
        const w = resto && v.startsWith('-') ? { ...ws[i], value: resto } : ws[++i];
        if (w && l === 'f') arquivos.push(w);
        if (w && l === 'C') pastas.push(w);
        if (l === 'I') f.push(dangerous('tar -I roda comando'));
        if (resto && v.startsWith('-')) break;
      }
    }
  }
  if (abs && modo.includes('x')) f.push(dangerous('tar -P extrai caminhos absolutos'));
  const grava = (w: Word) => { for (const a of A(w)) { const x = escrever(a, env); if (x) f.push(x); } };
  if (modo.includes('x')) pastas.forEach(grava);
  if (modo.includes('c')) arquivos.filter((w) => w.value !== '-').forEach(grava);
  return f;
}

function gitRegras(e: Exec): Finding[] {
  const f: Finding[] = [];
  for (const c of e.gitConfig) {
    if (/^--(git-dir|work-tree)/.test(c)) f.push(dangerous('git apontado para outra pasta (--git-dir/--work-tree)'));
    else if (GIT_CFG.test(c.split('=')[0])) f.push(dangerous(`git -c ${c.split('=')[0]} pode rodar código`));
  }
  const a = e.argv;
  const sub = a[1] ?? '';
  const r = a.slice(2);
  const ps = r.filter((x) => !x.startsWith('-'));
  const tem = (re: RegExp) => r.some((x) => re.test(x));
  const d = (m: string) => f.push(dangerous(m));
  switch (sub) {
    case 'push': d('git push'); break;
    case 'reset': if (r.includes('--hard')) d('git reset --hard'); break;
    case 'clean': if (tem(/^-[a-zA-Z]*[fxX]/) || r.includes('--force')) d('git clean -f/-x'); break;
    case 'rebase': d('git rebase'); break;
    case 'branch':
      if (tem(/^-[a-zA-Z]*D/) || (tem(/^(-d|--delete)$/) && tem(/^(-f|--force)$/))) d('git branch -D');
      break;
    case 'checkout': case 'switch':
      if (!r.includes('--') && ps.some((x) => /^(origin\/)?(main|master)$/.test(x))) d(`git ${sub} para main/master`);
      break;
    case 'worktree': if (/^(remove|prune)$/.test(ps[0] ?? '')) d(`git worktree ${ps[0]}`); break;
    case 'filter-branch': case 'filter-repo': d(`git ${sub}`); break;
    case 'update-ref': d('git update-ref'); break;
    case 'symbolic-ref': if (ps.length > 1 || tem(/^(-d|--delete)$/)) d('git symbolic-ref'); break;
    case 'send-pack': case 'http-push': d(`git ${sub}`); break;
    case 'reflog': if (/^(expire|delete)$/.test(ps[0] ?? '')) d(`git reflog ${ps[0]}`); break;
    case 'gc': if (tem(/^--prune=(now|all)$/)) d('git gc --prune=now'); break;
    case 'stash': if (/^(clear|drop)$/.test(ps[0] ?? '')) d(`git stash ${ps[0]} (pilha compartilhada)`); break;
    case 'config': {
      const leitura = tem(/^--(get|get-all|get-regexp|list|get-urlmatch)$|^-l$/) || /^(get|list)$/.test(ps[0] ?? '');
      if (leitura) break;
      const chave = /^(set|unset|rename-section|remove-section|edit)$/.test(ps[0] ?? '') ? ps[1] ?? '' : ps[0] ?? '';
      if (GIT_CFG.test(chave)) d(`git config ${chave} pode rodar código`);
      else if (tem(/^--(global|system|file)$|^-f$/)) d('git config fora do repositório (~/.gitconfig)');
      break;
    }
  }
  return f;
}
