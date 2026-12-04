// Classificador de comandos de shell: seguro, perigoso ou catastrófico.
// Tokeniza, desembrulha, acompanha os `cd` e aplica as regras a cada trecho;
// o pior trecho vence. Puro: sem I/O.

import { simples, tokenize, type Redir, type Script, type Simple, type Word } from './tokenize';
import { base, lit, SHELLS, unwrap, type Exec, type Unwrapped } from './unwrap';
import {
  alvos, catastrophic, COM_REGRA, cwdsDe, dangerous, escrever, INTERP, makeEnv, regras, relevante, segredo, valorOpcao,
  varPerigosa, type Env, type Finding, type GuardCtx, type Level, type RuleCtx,
} from './rules';

export type { GuardCtx, Level } from './rules';
export interface Verdict {
  level: Level;
  reasons: string[];
}

const PESO: Record<Level, number> = { safe: 0, dangerous: 1, catastrophic: 2 };
const PRIV = new Set(['sudo', 'doas', 'pkexec', 'run0', 'su']);
// comandos que só mostram texto: um "rm" nos argumentos deles não roda
const TEXTO = new Set([
  'echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'man', 'info', 'which', 'whereis', 'type', 'whatis',
  'apropos', 'help', 'tldr', 'cat', 'less', 'more', 'head', 'tail', 'wc', 'sort', 'uniq', 'ls', 'file', 'stat', 'mkdir',
  'test', '[', '[[', 'jq', 'yq', 'cut', 'diff', 'cmp', 'comm', 'basename', 'dirname', 'realpath', 'readlink', 'history',
  'read', 'true', 'false', 'cd', 'pushd', 'popd', 'case', 'for', 'select', 'complete', 'hash', 'unalias', 'unset', 'set',
  'shopt', 'getopts', 'wait', 'jobs', 'fg', 'bg', 'disown', 'ulimit', 'umask', 'trap', 'command', 'builtin',
]);
// fork bomb: nome() { nome | nome & }
const FORK = /([^\s(){};|&]+)\s*\(\s*\)\s*\{[^}]*?\1\s*\|\s*\1/;
const MAX_CWDS = 16;

interface Estado {
  cwds: string[];
}
interface K {
  env: Env;
  achados: Finding[];
  prof: number;
  baixados: Set<string>; // arquivos gravados por curl/wget neste comando
}

const uniq = (xs: string[]) => {
  const u = [...new Set(xs)];
  return u.length > MAX_CWDS ? [...u.slice(0, MAX_CWDS), '?'] : u;
};

/** Classifica o texto de um comando. */
export function classify(command: string, ctx: GuardCtx): Verdict {
  const k: K = { env: makeEnv(ctx), achados: [], prof: 0, baixados: new Set() };
  if (FORK.test(command)) k.achados.push(catastrophic('fork bomb'));
  const p = tokenize(command);
  if (p.error) k.achados.push(dangerous(`não analisável: ${p.error}`));
  walk(p.script, { cwds: [k.env.cwd] }, k);
  return resumo(k.achados);
}

function resumo(fs: Finding[]): Verdict {
  let level: Level = 'safe';
  for (const f of fs) if (PESO[f.level] > PESO[level]) level = f.level;
  const reasons = [...new Set([...fs].sort((a, b) => PESO[b.level] - PESO[a.level]).map((f) => f.reason))];
  return { level, reasons };
}

function walk(sc: Script, st: Estado, k: K) {
  if (++k.prof > 200) {
    k.achados.push(dangerous('não analisável: aninhamento demais'));
    k.prof--;
    return;
  }
  let fallback: string[] | null = null;
  for (const p of sc) {
    const up: RuleCtx['upstream'] = [];
    p.cmds.forEach((c, idx) => {
      // em pipeline, cada comando roda num subshell: `cd` lá não vale para depois
      const local = p.cmds.length > 1 || c.kind === 'subshell' ? { cwds: [...st.cwds] } : st;
      for (const s of c.subs) walk(s, { cwds: [...st.cwds] }, k);
      redirs(c.redirs, st.cwds, k);
      if (c.kind !== 'simple') {
        walk(c.body, local, k);
        up.push({ heredoc: c.heredoc });
        return;
      }
      if (c.unparsable) k.achados.push(dangerous(`não analisável: ${c.unparsable}`));
      for (const a of c.assigns) {
        const f = varPerigosa(a.value);
        if (f) k.achados.push(f);
      }
      const nome = c.argv.length ? base(c.argv[0]) : '';
      if (nome === 'cd' || nome === 'pushd' || nome === 'popd') {
        const novo = destinoCd(c, st.cwds, k.env);
        if (local !== st) local.cwds = novo;
        else if (p.op === '&&') {
          fallback = uniq([...(fallback ?? []), ...st.cwds]);
          st.cwds = novo;
        } else st.cwds = uniq([...st.cwds, ...novo]);
        up.push({});
        return;
      }
      const u = unwrap(c.words);
      // `< <(curl …)` é como um pipe: o stdin vem de outro comando
      const procIn = c.redirs.filter((r) => r.op === '<' && r.target.proc).flatMap((r) => r.target.subs.flatMap(simples));
      const rc: RuleCtx = {
        env: k.env, cwds: st.cwds, pipeIn: idx > 0 || procIn.length > 0, heredoc: c.heredoc,
        upstream: [...up, ...procIn.map((s) => ({ exec: unwrap(s.words).exec, heredoc: s.heredoc }))],
        stdinFile: c.redirs.some((r) => (r.op === '<' || r.op === '<>') && !r.target.proc),
      };
      if (u.exec && (u.exec.name === 'curl' || u.exec.name === 'wget')) baixou(u.exec, c.redirs, st.cwds, k);
      roda(u, rc, local, k, '');
      up.push({ exec: u.exec, heredoc: c.heredoc });
    });
    // `cd x && …`: se o cd falhar, o que vem depois do próximo ; roda na pasta antiga
    if (p.op !== '&&' && fallback) {
      st.cwds = uniq([...st.cwds, ...fallback]);
      fallback = null;
    }
  }
  k.prof--;
}

/** Aplica as regras ao comando desembrulhado e analisa os roteiros embutidos. */
function roda(u: Unwrapped, rc: RuleCtx, st: Estado, k: K, prefixo: string) {
  const add = (f: Finding) => k.achados.push(prefixo ? { ...f, reason: `${prefixo}${f.reason}` } : f);
  if (u.unparsable) add(dangerous(`não analisável: ${u.unparsable}`));
  if (u.privileged) add(dangerous(`privilégio de administrador (${u.via.find((v) => PRIV.has(v)) ?? 'sudo'})`));
  for (const e of u.exec ? [u.exec, ...u.extra] : u.extra) {
    regras(e, rc).forEach(add);
    if (rodaBaixado(e, rc, k)) add(dangerous('executa arquivo baixado da rede'));
    // comando desconhecido que carrega outro nos argumentos (strace rm…, kubectl exec … sh -c)
    const exec = /^(docker|podman|nerdctl|kubectl|oc)$/.test(e.name) && e.argv.includes('exec');
    if ((exec || (!COM_REGRA.has(e.name) && !TEXTO.has(e.name))) && k.prof < 100) {
      const i = e.words.findIndex((w, j) => j > 0 && relevante(base(w.value)));
      if (i > 0) roda(unwrap(e.words.slice(i)), { ...rc, cwds: cwdsDe(e.cwd, rc.cwds, k.env) }, { cwds: [...st.cwds] }, k, `${prefixo}via ${e.name}: `);
    }
  }
  for (const emb of u.scripts) {
    if (emb.error) add(dangerous(`não analisável (${emb.via}): ${emb.error}`));
    // eval e trap rodam no próprio shell (um cd lá dentro vale depois)
    const alvo = emb.via === 'eval' || emb.via === 'trap' ? st : { cwds: cwdsDe(emb.cwd, rc.cwds, k.env) };
    walk(emb.script, alvo, k);
  }
  // sh/bash lendo heredoc: o corpo é o script
  if (u.exec?.shellStdin && rc.heredoc !== undefined && !rc.pipeIn) {
    const p = tokenize(rc.heredoc);
    if (p.error) add(dangerous(`não analisável (heredoc): ${p.error}`));
    walk(p.script, { cwds: cwdsDe(u.exec.cwd, rc.cwds, k.env) }, k);
  }
}

function destinoCd(c: Simple, cwds: string[], env: Env): string[] {
  if (base(c.argv[0]) === 'popd') return ['?'];
  const args = c.words.slice(1).filter((w) => !/^-[LPe@]+$/.test(w.value));
  if (!args.length) return base(c.argv[0]) === 'pushd' ? ['?'] : [env.home];
  if (args[0].value === '-') return ['?'];
  return alvos(args[0], cwds, env).map((a) => (a.under || a.path === null ? '?' : a.path));
}

function redirs(rs: Redir[], cwds: string[], k: K) {
  for (const r of rs) {
    const escrita = /^(>|>>|>\||&>|&>>|<>)$/.test(r.op) || (r.op === '>&' && !/^(\d+|-)$/.test(r.target.value));
    if (escrita) for (const a of alvos(r.target, cwds, k.env)) {
      const f = escrever(a, k.env);
      if (f) k.achados.push(f);
    }
    if (r.op === '<' || r.op === '<>')
      for (const a of alvos(r.target, cwds, k.env)) {
        const s = a.path && segredo(a.path, k.env);
        if (s) k.achados.push(dangerous(`acessa credenciais (${s})`));
      }
  }
}

/** Guarda os arquivos que curl/wget gravam (para pegar `curl … > x.sh && sh x.sh`). */
function baixou(e: Exec, rs: Redir[], cwds: string[], k: K) {
  const curl = e.name === 'curl';
  const saidas: Word[] = [
    ...rs.filter((r) => /^(>|>>|>\||&>|&>>)$/.test(r.op)).map((r) => r.target),
    ...valorOpcao(e.words, curl ? ['-o'] : ['-O'], curl ? ['--output'] : ['--output-document']),
  ];
  // curl -O / wget sem -O: nome tirado da URL
  if (!curl || e.argv.some((x) => x === '-O' || x === '--remote-name' || /^-[a-zA-Z]*O/.test(x)))
    for (const x of e.argv) {
      const m = /:\/\/[^?#]*\/([^/?#]+)/.exec(x);
      if (m) saidas.push(lit(m[1]));
    }
  for (const w of saidas) for (const a of alvos(w, cwds, k.env)) if (a.path) k.baixados.add(a.path);
}

/** O comando roda (como script) um arquivo baixado antes no mesmo comando? */
function rodaBaixado(e: Exec, rc: RuleCtx, k: K): boolean {
  if (!k.baixados.size) return false;
  const cands: Word[] = [];
  if (e.words[0].value.includes('/')) cands.push(e.words[0]);
  if (SHELLS.has(e.name) || INTERP.test(e.name) || e.name === 'source' || e.name === '.') {
    const p = e.words.slice(1).find((w) => !w.value.startsWith('-'));
    if (p) cands.push(p);
  }
  const cwds = cwdsDe(e.cwd, rc.cwds, k.env);
  return cands.some((w) => alvos(w, cwds, k.env).some((a) => a.path !== null && k.baixados.has(a.path)));
}
