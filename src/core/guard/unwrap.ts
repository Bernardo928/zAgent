// Desembrulha comandos que só repassam outro comando (sudo, env, xargs,
// sh -c, eval, find -exec, git -C…), para a classificação ver o que roda de fato.

import { DYN_MARK, tokenize, type Script, type Word } from './tokenize';

/** Comando efetivo, depois de tirar os embrulhos. */
export interface Exec {
  words: Word[];
  argv: string[];
  name: string; // nome-base normalizado (sem pasta, sem .exe, minúsculo)
  privileged: boolean; // passou por sudo/doas/pkexec/su
  via: string[]; // embrulhos atravessados, em ordem
  cwd: Word[]; // trocas de pasta (git -C, env -C), em ordem
  gitConfig: string[]; // -c chave=valor, --config-env, --git-dir=…, --work-tree=…
  stdinArgs: boolean; // xargs: argumentos extras vêm do stdin
  shellStdin?: boolean; // shell sem -c e sem arquivo: lê o script do stdin
}

/** Roteiro embutido num argumento (sh -c, eval, su -c, env -S, watch). */
export interface Embedded {
  script: Script;
  via: string;
  error?: string;
  cwd: Word[]; // trocas de pasta antes do roteiro (env -C … sh -c)
}

export interface Unwrapped {
  exec?: Exec; // ausente quando o embrulho não roda nada (ex.: "command -v x")
  extra: Exec[]; // comandos rodados por find -exec
  scripts: Embedded[];
  privileged: boolean;
  via: string[];
  unparsable?: string;
}

/** Caminhos que são o próprio stdin. */
export const STDIN = /^\/(dev\/stdin|dev\/fd\/0|proc\/self\/fd\/0)$/;

export const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'mksh', 'yash', 'fish', 'rbash']);

/** Nome-base do comando: /usr/bin/RM.exe → rm. */
export const base = (s: string) => s.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();

export const lit = (value: string, dyn = false, glob = false): Word => ({
  value, raw: value.split(DYN_MARK).join('…'), dyn, glob, brace: false, quoted: false, proc: false, subs: [],
});

const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
const atrib = (v: string) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(v);

/**
 * Pula opções a partir de i. `comArg`: letras curtas que levam argumento
 * (separado ou colado); `longComArg`: nomes longos que levam argumento separado.
 * Para em '--' (consumido) ou na primeira não-opção.
 */
function pulaOpcoes(w: Word[], i: number, comArg: string, longComArg: string[] = []): number {
  while (i < w.length) {
    const v = w[i].value;
    if (v === '--') return i + 1;
    if (!v.startsWith('-') || v === '-') return i;
    if (v.startsWith('--')) {
      i += !v.includes('=') && longComArg.includes(v.slice(2)) ? 2 : 1;
      continue;
    }
    let proximo = false;
    for (let j = 1; j < v.length; j++)
      if (comArg.includes(v[j])) {
        proximo = j === v.length - 1;
        break;
      }
    i += proximo ? 2 : 1;
  }
  return i;
}

/** Valor de -c X / --call X / --call=X numa lista de opções. */
function valorLongo(ops: string[], nomes: string[]): string | undefined {
  for (let j = 0; j < ops.length; j++) {
    if (nomes.includes(ops[j])) return ops[j + 1] ?? '';
    for (const n of nomes) if (n.startsWith('--') && ops[j].startsWith(n + '=')) return ops[j].slice(n.length + 1);
  }
  return undefined;
}

/** --prefix X / --dir X / -C X dos gerenciadores de pacote: a pasta onde o comando roda. */
function prefixo(ops: string[], ws: Word[], cwd: Word[]) {
  for (let j = 0; j < ops.length; j++) {
    if (/^(--prefix|--dir|--cwd|-C)$/.test(ops[j]) && ws[j + 1]) cwd.push(ws[j + 1]);
    const m = /^--(prefix|dir|cwd)=([\s\S]*)$/.exec(ops[j]);
    if (m) cwd.push(lit(m[2], ws[j].dyn));
  }
}

/** Tira a versão do nome do pacote: rimraf@5 → rimraf, @scope/x@1 → @scope/x. */
function semVersao(ws: Word[]): Word[] {
  if (!ws.length) return ws;
  const v = ws[0].value.replace(/^(@?[^@]+)@[^/]*$/, '$1').replace(/^@[^/]+\//, '');
  return [{ ...ws[0], value: v }, ...ws.slice(1)];
}

function embute(text: string, via: string, cwd: Word[]): Embedded {
  const p = tokenize(text);
  return { script: p.script, via, error: p.error, cwd };
}

/** Pontos de partida do find (antes da primeira expressão); padrão ".". */
export function findRoots(w: Word[]): { roots: Word[]; follow: boolean; expr: number } {
  let j = 1;
  let follow = false;
  while (j < w.length && /^-([HLP]|D|O\d*)$/.test(w[j].value)) {
    if (w[j].value === '-L') follow = true;
    j += w[j].value === '-D' ? 2 : 1;
  }
  const roots: Word[] = [];
  while (j < w.length && !/^[-(!),]/.test(w[j].value)) roots.push(w[j++]);
  if (w.some((x) => x.value === '-follow')) follow = true;
  return { roots: roots.length ? roots : [lit('.')], follow, expr: j };
}

const globRe = (g: string) =>
  new RegExp('^' + g.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.').replace(/\[!/g, '[^') + '$', 'i');

/** O find pode chegar a .git? Só não chega com -name/-path que excluem .git (sem negação nem -o). */
export function findPodeGit(w: Word[]): boolean {
  const a = w.map((x) => x.value);
  let filtrou = false;
  for (let i = 1; i < a.length; i++) {
    if (/^(-not|!|-o|-or|-i?regex)$/.test(a[i])) return true;
    const nome = /^-i?name$/.test(a[i]);
    if (!nome && !/^-i?(path|wholename)$/.test(a[i])) continue;
    filtrou = true;
    try {
      const re = globRe(a[i + 1] ?? '*');
      if ((nome ? ['.git'] : ['.git', './.git', './.git/config', './.git/hooks/x']).some((s) => re.test(s))) return true;
    } catch {
      return true;
    }
  }
  return !filtrou;
}

export function unwrap(words: Word[]): Unwrapped {
  const u: Unwrapped = { extra: [], scripts: [], privileged: false, via: [] };
  const cwd: Word[] = [];
  let w = words;
  let stdinArgs = false;
  const emb = (text: string, via: string) => embute(text, via, [...cwd]);
  const fim = (extra: Partial<Exec> = {}): Unwrapped => {
    if (w.length)
      u.exec = {
        words: w, argv: w.map((x) => x.value), name: base(w[0].value), privileged: u.privileged,
        via: [...u.via], cwd: [...cwd], gitConfig: [], stdinArgs, ...extra,
      };
    return u;
  };

  for (let n = 0; n < 64; n++) {
    if (!w.length) return u;
    const nome = base(w[0].value);
    const a = w.map((x) => x.value);
    let i: number;
    switch (nome) {
      case 'sudo':
      case 'doas':
      case 'pkexec':
      case 'run0':
        u.privileged = true;
        i = nome === 'sudo'
          ? pulaOpcoes(w, 1, 'ugCDprtTUah', ['user', 'group', 'close-from', 'chdir', 'host', 'prompt', 'role', 'type', 'command-timeout', 'other-user'])
          : nome === 'doas' ? pulaOpcoes(w, 1, 'Cu') : pulaOpcoes(w, 1, '', ['user']);
        while (i < w.length && atrib(a[i])) i++;
        break;
      case 'su': {
        u.privileged = true;
        for (let j = 1; j < w.length; j++) {
          const m = /^--command=([\s\S]*)$/.exec(a[j]);
          if (m) u.scripts.push(emb(m[1], 'su -c'));
          else if ((/^-[a-zA-Z]*c$/.test(a[j]) || a[j] === '--command') && j + 1 < w.length) u.scripts.push(emb(a[++j], 'su -c'));
        }
        return u; // su sem -c abre shell; o privilégio já basta para perigoso
      }
      case 'env': {
        i = 1;
        while (i < w.length) {
          const v = a[i];
          if (v === '--') { i++; break; }
          if (v === '-' || atrib(v)) { i++; continue; }
          if (!v.startsWith('-')) break;
          let s: string | undefined;
          let pula = 1;
          if (v === '-S' || v === '--split-string') { s = a[i + 1] ?? ''; pula = 2; }
          else if (v.startsWith('--split-string=')) s = v.slice(15);
          else if (/^-[a-zA-Z]*S./.test(v)) s = v.slice(v.indexOf('S') + 1);
          if (s !== undefined) {
            u.via.push('env');
            u.scripts.push(emb([s, ...a.slice(i + pula).map(q)].join(' '), 'env -S'));
            return u;
          }
          if (v === '-C' || v === '--chdir') { if (w[i + 1]) cwd.push(w[i + 1]); i += 2; continue; }
          if (v.startsWith('--chdir=')) { cwd.push(lit(v.slice(8), w[i].dyn)); i++; continue; }
          i += v === '-u' || v === '--unset' || v === '-P' ? 2 : 1;
        }
        break;
      }
      case 'nohup':
      case 'builtin':
      case 'busybox':
        i = 1;
        break;
      case 'setsid':
        i = pulaOpcoes(w, 1, '');
        break;
      case 'timeout':
        i = pulaOpcoes(w, 1, 'sk', ['signal', 'kill-after']) + 1; // + DURAÇÃO
        break;
      case 'nice':
        i = pulaOpcoes(w, 1, 'n', ['adjustment']);
        break;
      case 'ionice':
        i = pulaOpcoes(w, 1, 'cnpPu', ['class', 'classdata', 'pid', 'pgid', 'uid']);
        if (a.slice(1, i).some((x) => /^(-[a-zA-Z]*[pPu]|--(pid|pgid|uid))/.test(x))) return u; // muda processo existente
        break;
      case 'command':
        if (a.slice(1).some((x) => /^-[a-zA-Z]*[vV]/.test(x))) return u; // só consulta
        i = pulaOpcoes(w, 1, '');
        break;
      case 'exec':
        i = pulaOpcoes(w, 1, 'a');
        break;
      case 'time':
        i = pulaOpcoes(w, 1, 'of', ['output', 'format']);
        break;
      case 'stdbuf':
        i = pulaOpcoes(w, 1, 'ioe', ['input', 'output', 'error']);
        break;
      case 'watch': {
        i = pulaOpcoes(w, 1, 'nq', ['interval', 'equexit']);
        const direto = a.slice(1, i).some((x) => x === '--exec' || /^-[a-zA-Z]*x/.test(x));
        if (!direto) {
          u.via.push('watch');
          u.scripts.push(emb(a.slice(i).join(' '), 'watch'));
          return u;
        }
        break;
      }
      case 'xargs': {
        i = pulaOpcoes(w, 1, 'IdEsaLnP', ['arg-file', 'delimiter', 'eof', 'max-lines', 'max-args', 'max-procs', 'max-chars', 'process-slot-var']);
        let rep: string | undefined;
        const ops = a.slice(1, i);
        ops.forEach((o, j) => {
          if (o.startsWith('-I')) rep = o.slice(2) || ops[j + 1];
          else if (o === '--replace' || /^-i/.test(o)) rep = o.slice(2) || '{}';
          else if (o.startsWith('--replace=')) rep = o.slice(10);
        });
        let resto = w.slice(i);
        if (!resto.length) resto = [lit('echo')];
        if (rep) resto = resto.map((x) => (x.value.includes(rep!) ? lit(x.value.split(rep!).join(DYN_MARK), true) : x));
        else resto = [...resto, lit(DYN_MARK, true)];
        stdinArgs = true;
        u.via.push('xargs');
        w = resto;
        continue;
      }
      case 'find': {
        const { roots, follow } = findRoots(w);
        const sufixo = findPodeGit(w) ? '/.*' : '/*'; // "/.*" faz a regra ver que pode pegar .git
        for (let j = 1; j < w.length; j++) {
          if (!/^-(exec|execdir|ok|okdir)$/.test(a[j])) continue;
          let k = j + 1;
          const cmd: Word[] = [];
          while (k < w.length && a[k] !== ';' && !(a[k] === '+' && a[k - 1] === '{}')) cmd.push(w[k++]);
          j = k;
          for (const r of roots) {
            // {} é um caminho sob a raiz do find (com -L, pode sair dela)
            const dyn = follow || r.dyn;
            const sub = unwrap(cmd.map((x) => (x.value.includes('{}')
              ? lit(x.value.split('{}').join(dyn ? DYN_MARK : r.value.replace(/\/+$/, '') + sufixo), dyn, !dyn)
              : x)));
            if (sub.exec) u.extra.push({ ...sub.exec, via: ['find', ...u.via, ...sub.exec.via], privileged: u.privileged || sub.privileged });
            u.extra.push(...sub.extra);
            u.scripts.push(...sub.scripts);
            u.privileged ||= sub.privileged;
            u.unparsable ??= sub.unparsable;
          }
        }
        return fim();
      }
      case 'git': {
        const cfg: string[] = [];
        let j = 1;
        while (j < w.length && a[j].startsWith('-')) {
          const v = a[j];
          if (v === '-C') { if (w[j + 1]) cwd.push(w[j + 1]); j += 2; continue; }
          if (v === '-c' || v === '--config-env') { cfg.push(a[j + 1] ?? ''); j += 2; continue; }
          if (/^--(git-dir|work-tree|namespace|super-prefix)$/.test(v)) { cfg.push(`${v}=${a[j + 1] ?? ''}`); j += 2; continue; }
          if (/^--(config-env|git-dir|work-tree)=/.test(v)) cfg.push(v.replace(/^--config-env=/, ''));
          j++;
        }
        w = [w[0], ...w.slice(j)];
        // git submodule foreach '<comando>' roda o texto num shell
        const fe = w.findIndex((x) => x.value === 'foreach');
        if (w[1]?.value === 'submodule' && fe > 0) {
          const k = pulaOpcoes(w, fe + 1, '');
          if (k < w.length) u.scripts.push(emb(w.slice(k).map((x) => x.value).join(' '), 'git submodule foreach'));
        }
        return fim({ gitConfig: cfg });
      }
      case 'flock':
      case 'script':
      case 'runuser':
      case 'sg': {
        // texto de -c/--command roda num shell; runuser/sg também podem rodar o resto direto
        if (nome === 'runuser') u.privileged = true;
        const j = a.findIndex((x) => x === '-c' || x === '--command');
        if (j > 0 && j + 1 < w.length) {
          u.via.push(nome);
          u.scripts.push(emb(a[j + 1], `${nome} -c`));
          return u;
        }
        if (nome === 'sg' && w.length > 2) {
          u.via.push('sg');
          u.scripts.push(emb(a[2], 'sg'));
          return u;
        }
        if (nome !== 'runuser') return fim();
        i = pulaOpcoes(w, 1, 'ugGlsw', ['user', 'group', 'supp-group', 'shell', 'whitelist-environment']);
        break;
      }
      case 'trap': {
        // trap [--] 'comando' SINAL: o texto roda depois, no mesmo shell
        const t = a[1] === '--' ? 2 : 1;
        if (w[t] && !/^-[lp]?$/.test(a[t]) && a[t] !== '') {
          u.via.push('trap');
          if (w[t].dyn) u.unparsable = 'trap com variável';
          else u.scripts.push(emb(a[t], 'trap'));
        }
        return u;
      }
      case 'alias':
        // alias x='…': o corpo roda quando x for chamado (o próprio alias já é perigoso nas regras)
        for (const x of w.slice(1)) {
          const m = /^[^=\s]+=([\s\S]*)$/.exec(x.value);
          if (m) u.scripts.push(emb(m[1], 'alias'));
        }
        return fim();
      case 'npx':
      case 'bunx':
      case 'pnpx': {
        // npx [opções] pacote[@versão] args: roda o binário do pacote
        i = pulaOpcoes(w, 1, 'pc', ['package', 'call', 'cache', 'userconfig', 'prefix']);
        const c = valorLongo(a.slice(1, i), ['-c', '--call']);
        if (c !== undefined) {
          u.via.push(nome);
          u.scripts.push(emb(c, `${nome} -c`));
          return u;
        }
        prefixo(a.slice(1, i), w.slice(1, i), cwd);
        w = semVersao(w.slice(i));
        u.via.push(nome);
        continue;
      }
      case 'npm':
      case 'pnpm':
      case 'yarn': {
        // npm [--prefix X] exec|x [opções] [--] cmd args; pnpm exec|dlx; yarn dlx|exec
        let j = 1;
        while (j < w.length && a[j].startsWith('-')) j += /^--(prefix|dir|cwd|userconfig|workspace|filter)$/.test(a[j]) || a[j] === '-C' || a[j] === '-w' ? 2 : 1;
        const sub = a[j] ?? '';
        const runner = nome === 'npm' ? /^(exec|x)$/.test(sub) : nome === 'pnpm' ? /^(exec|dlx|x)$/.test(sub) : /^(dlx|exec)$/.test(sub);
        if (!runner) return fim();
        prefixo(a.slice(1, j), w.slice(1, j), cwd);
        let k = pulaOpcoes(w, j + 1, 'pc', ['package', 'call', 'workspace', 'filter']);
        const c = valorLongo(a.slice(j + 1, k), ['-c', '--call']);
        if (c !== undefined) {
          u.via.push(`${nome} ${sub}`);
          u.scripts.push(emb(c, `${nome} ${sub} -c`));
          return u;
        }
        // "npm exec rm -- -rf /": o primeiro "--" depois do comando separa os argumentos dele
        const resto = w.slice(k);
        const dd = resto.findIndex((x, n) => n > 0 && x.value === '--');
        w = semVersao(dd > 0 ? [...resto.slice(0, dd), ...resto.slice(dd + 1)] : resto);
        u.via.push(`${nome} ${sub}`);
        continue;
      }
      case 'tmux': {
        // tmux new/split-window/… [opções] [comando]: o comando roda num shell
        const j = pulaOpcoes(w, 1, 'LSfc', []);
        const sub = a[j] ?? '';
        if (!/^(new|new-session|new-window|neww|split-window|splitw|respawn-pane|respawnp|respawn-window|respawnw|run-shell|run)$/.test(sub)) return fim();
        const k = pulaOpcoes(w, j + 1, 'cefFnstxylpT', []);
        const resto = w.slice(k);
        if (!resto.length) return u;
        u.via.push(`tmux ${sub}`);
        if (resto.length === 1) {
          u.scripts.push(emb(resto[0].value, `tmux ${sub}`));
          return u;
        }
        w = resto;
        continue;
      }
      case 'source':
      case '.':
        // source /dev/stdin: lê o script do stdin
        return fim({ shellStdin: STDIN.test(a[1] ?? '') || a[1] === '-' });
      case 'at':
      case 'batch':
        // lê os comandos do stdin (ou de -f arquivo)
        return fim({ shellStdin: true });
      case 'awk':
      case 'gawk':
      case 'mawk':
      case 'nawk': {
        // system("…") com texto literal: o texto roda num shell
        for (const x of w.slice(1)) for (const m of x.value.matchAll(/system\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g)) u.scripts.push(emb(m[1].replace(/\\(.)/g, '$1'), `${nome} system`));
        return fim();
      }
      case 'eval':
        u.via.push('eval');
        if (w.slice(1).some((x) => x.dyn)) u.unparsable = 'eval com variável';
        else u.scripts.push(emb(a.slice(1).join(' '), 'eval'));
        return u;
      default: {
        if (!SHELLS.has(nome)) return fim();
        // sh [opções] -c 'script' [arg0 args…] | sh arquivo | sh (lê do stdin)
        let j = 1;
        let comC = false;
        let stdin = false;
        while (j < w.length) {
          const v = a[j];
          if (v === '--' || v === '-') { j++; break; }
          if (!/^[-+]/.test(v)) break;
          if (/^--(rcfile|init-file)$/.test(v) || /^[-+][a-zA-Z]*[oO]$/.test(v)) { j += 2; continue; }
          if (/^-[a-zA-Z]*c/.test(v)) comC = true;
          if (/^-[a-zA-Z]*s/.test(v)) stdin = true;
          j++;
        }
        if (comC) {
          u.via.push(nome + ' -c');
          if (j < w.length) u.scripts.push(emb(a[j], nome + ' -c'));
          return u;
        }
        return fim({ shellStdin: stdin || j >= w.length || STDIN.test(a[j]) });
      }
    }
    u.via.push(nome);
    w = w.slice(i);
  }
  u.unparsable = 'embrulhos demais';
  return u;
}
