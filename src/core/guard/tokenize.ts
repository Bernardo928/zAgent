// Tokenizador de shell POSIX/bash voltado à guarda de comandos.
// Puro: não executa nada nem toca no disco. Transforma o texto num roteiro
// (lista de pipelines de comandos), com argv já sem aspas, redirecionamentos,
// heredocs e subcomandos ($(…), crases, <(…), >(…)) analisados recursivamente.
// Na dúvida marca `error`/`unparsable`; quem classifica trata como perigoso.

/** Ponto onde ~, $HOME ou ${HOME} expandem para a pasta pessoal. */
export const HOME_MARK = '\u0001';
/** Ponto onde há expansão desconhecida ($X, $(…), `…`, ${…}, ~user). */
export const DYN_MARK = '\u0000';

export interface Word {
  value: string; // texto sem aspas, com HOME_MARK/DYN_MARK nas expansões
  raw: string; // trecho original
  dyn: boolean; // tem expansão desconhecida
  glob: boolean; // tem * ? [ sem aspas
  brace: boolean; // tem {a,b} ou {1..3} sem aspas
  quoted: boolean; // teve aspas ou escape
  proc: boolean; // tem substituição de processo <(…) / >(…)
  subs: Script[]; // subcomandos dentro da palavra
}

export interface Redir {
  op: string; // > >> >| < <> &> &>> >& <& << <<- <<<
  fd: number | null;
  target: Word; // alvo; no heredoc, o delimitador
  body?: string; // corpo do heredoc
}

export interface Simple {
  kind: 'simple';
  assigns: Word[]; // NOME=valor na frente
  words: Word[];
  argv: string[];
  redirs: Redir[];
  heredoc?: string; // corpos de heredoc e here-strings, juntos
  subs: Script[]; // subcomandos de palavras, atribuições, redirs e heredocs
  unparsable?: string;
}

export interface Compound {
  kind: 'subshell' | 'group';
  body: Script;
  redirs: Redir[];
  heredoc?: string;
  subs: Script[];
}

export type Command = Simple | Compound;
/** op é o separador depois do pipeline ('' no fim). */
export interface Pipeline {
  cmds: Command[];
  op: '' | ';' | '&&' | '||' | '&';
}
export type Script = Pipeline[];
export interface Parsed {
  script: Script;
  error?: string;
}

// Palavras reservadas ignoradas na posição de comando: o que vem depois é comando.
const PULA = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '}', 'esac']);
const REDIR = /(\d*)(&>>|&>|>>|>\||>&|<<<|<<-|<<|<>|<&|>|<)/y;
const NOME = /[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-]/y;
const BARE = /[^\s|&;<>()'"\\$`]+/y;
const MAX_PROF = 32;

const novaPalavra = (): Word => ({
  value: '', raw: '', dyn: false, glob: false, brace: false, quoted: false, proc: false, subs: [],
});

/** Decodifica o conteúdo de $'…' (ANSI-C). Bash corta no NUL. */
export function ansiC(s: string): string {
  const out = s.replace(/\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|c.|[\s\S])/g, (_, e: string) => {
    const hex = (h: string) => {
      const n = parseInt(h, 16);
      return n <= 0x10ffff ? String.fromCodePoint(n) : '';
    };
    switch (e[0]) {
      case 'x': case 'u': case 'U': return hex(e.slice(1));
      case 'c': return String.fromCharCode(e.charCodeAt(1) & 31);
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      case 'a': return '\x07';
      case 'b': return '\b';
      case 'e': case 'E': return '\x1b';
      case 'f': return '\f';
      case 'v': return '\v';
      default: return /[0-7]/.test(e[0]) ? String.fromCharCode(parseInt(e, 8) & 0xff) : e;
    }
  });
  const nul = out.indexOf('\0');
  return nul < 0 ? out : out.slice(0, nul);
}

interface Pendente { r: Redir; strip: boolean; expand: boolean; dono: { heredoc?: string; subs: Script[] } }

class Parser {
  i = 0;
  error?: string;
  private pend: Pendente[] = [];
  constructor(private s: string, private prof = 0) {}

  fail(msg: string) {
    this.error ??= msg;
  }
  at(t: string) {
    return this.s.startsWith(t, this.i);
  }

  /** Espaços, tabs e continuação de linha (não consome quebra de linha). */
  blanks() {
    for (;;) {
      const c = this.s[this.i];
      if (c === ' ' || c === '\t' || c === '\r') this.i++;
      else if (c === '\\' && this.s[this.i + 1] === '\n') this.i += 2;
      else return;
    }
  }
  comment() {
    if (this.s[this.i] !== '#') return;
    const n = this.s.indexOf('\n', this.i);
    this.i = n < 0 ? this.s.length : n;
  }
  newline() {
    this.i++;
    this.heredocs();
  }
  /** Espaços, comentários e quebras de linha. */
  gaps() {
    for (;;) {
      this.blanks();
      this.comment();
      if (this.s[this.i] === '\n') this.newline();
      else return;
    }
  }
  /** Palavra simples sem aspas nem expansão na posição atual, ou null. */
  bare(): string | null {
    BARE.lastIndex = this.i;
    const m = BARE.exec(this.s);
    if (!m) return null;
    const next = this.s[this.i + m[0].length];
    return next === undefined || /[\s|&;<>()]/.test(next) ? m[0] : null;
  }

  /** Lê os corpos dos heredocs pendentes (logo após a quebra de linha). */
  heredocs() {
    const pend = this.pend;
    this.pend = [];
    for (const h of pend) {
      const linhas: string[] = [];
      while (this.i < this.s.length) {
        let n = this.s.indexOf('\n', this.i);
        if (n < 0) n = this.s.length;
        let linha = this.s.slice(this.i, n);
        this.i = Math.min(n + 1, this.s.length);
        if (h.strip) linha = linha.replace(/^\t+/, '');
        if (linha === h.r.target.value) break;
        linhas.push(linha);
      }
      const body = linhas.join('\n');
      h.r.body = body;
      h.dono.heredoc = h.dono.heredoc === undefined ? body : h.dono.heredoc + '\n' + body;
      if (h.expand) {
        // corpo sem aspas no delimitador expande $(…) e crases: eles rodam
        const p = new Parser(body, this.prof + 1);
        const w = novaPalavra();
        p.dquote(w, null);
        if (p.error) this.fail(p.error);
        h.dono.subs.push(...w.subs);
      }
    }
  }

  /** Roteiro até o terminador: ')' de subshell, '}' de grupo, ';;'/'esac' de case, ou fim. */
  script(term: ')' | '}' | 'case' | null): Script {
    const out: Script = [];
    for (;;) {
      const antes = this.i;
      this.gaps();
      const ch = this.s[this.i];
      if (ch === undefined) break;
      if (term === ')' && ch === ')') break;
      if (term === '}' && this.bare() === '}') break;
      if (term === 'case' && (this.at(';;') || this.at(';&') || this.bare() === 'esac')) break;
      if (ch === ')' || ch === ';' || ch === '&' || ch === '|') {
        this.i++; // separador solto
        continue;
      }
      const cmds: Command[] = [];
      for (;;) {
        const c = this.command();
        if (c) cmds.push(c);
        this.blanks();
        if (this.at('||')) break;
        if (this.at('|&')) this.i += 2;
        else if (this.s[this.i] === '|') this.i++;
        else break;
        this.gaps();
      }
      const p: Pipeline = { cmds, op: '' };
      this.blanks();
      if (this.at('&&')) { p.op = '&&'; this.i += 2; }
      else if (this.at('||')) { p.op = '||'; this.i += 2; }
      else if (this.at(';;') || this.at(';&')) { p.op = ';'; if (term !== 'case') this.i += 2; }
      else if (this.s[this.i] === ';') { p.op = ';'; this.i++; }
      else if (this.s[this.i] === '&') { p.op = '&'; this.i++; }
      else if (this.s[this.i] === '\n') { p.op = ';'; this.newline(); }
      if (cmds.length) out.push(p);
      if (this.i === antes) this.i++; // nunca fica parado
    }
    return out;
  }

  command(): Command | null {
    for (;;) {
      this.blanks();
      const b = this.bare();
      if (b !== null && PULA.has(b)) {
        this.i += b.length;
        continue;
      }
      if (b === 'function') {
        this.i += b.length;
        this.blanks();
        this.word();
        this.blanks();
        if (this.at('()')) this.i += 2;
        this.gaps();
        continue;
      }
      if (b === '{') {
        this.i++;
        const body = this.script('}');
        if (this.bare() === '}') this.i++;
        else this.fail('{ sem }');
        return this.compound('group', body);
      }
      if (b === 'case') return this.caseCmd();
      if (this.s[this.i] === '(') {
        this.i++;
        return this.compound('subshell', this.sub());
      }
      return this.simple();
    }
  }

  /** Corpo de $(…) ou ( … ), já depois do '('; consome o ')'. */
  sub(): Script {
    if (this.prof >= MAX_PROF) {
      this.fail('aninhamento demais');
      this.i = this.s.length;
      return [];
    }
    this.prof++;
    const sc = this.script(')');
    this.prof--;
    if (this.s[this.i] === ')') this.i++;
    else this.fail('parêntese sem fechamento');
    return sc;
  }

  /** Roteiro de um texto à parte (crases), com a mesma profundidade. */
  nested(text: string): Script {
    if (this.prof >= MAX_PROF) {
      this.fail('aninhamento demais');
      return [];
    }
    const p = new Parser(text, this.prof + 1);
    const sc = p.all();
    if (p.error) this.fail(p.error);
    return sc;
  }

  all(): Script {
    const sc = this.script(null);
    this.heredocs();
    return sc;
  }

  compound(kind: Compound['kind'], body: Script): Compound {
    const c: Compound = { kind, body, redirs: [], subs: [] };
    for (;;) {
      this.blanks();
      const r = this.redir(c);
      if (!r) break;
      c.redirs.push(r);
      c.subs.push(...r.target.subs);
    }
    return c;
  }

  /** case PALAVRA in padrão) comandos ;; … esac — os padrões não rodam. */
  caseCmd(): Command {
    this.i += 4;
    this.blanks();
    const cab: Simple = { kind: 'simple', assigns: [], words: [], argv: ['case'], redirs: [], subs: [] };
    const subj = this.word();
    if (subj) cab.subs.push(...subj.subs);
    this.gaps();
    if (this.bare() === 'in') this.i += 2;
    else this.fail('case sem in');
    const body: Script = [{ cmds: [cab], op: ';' }];
    for (;;) {
      this.gaps();
      if (this.i >= this.s.length) {
        this.fail('case sem esac');
        break;
      }
      if (this.bare() === 'esac') {
        this.i += 4;
        break;
      }
      if (this.s[this.i] === '(') this.i++;
      for (;;) {
        this.blanks();
        const ch = this.s[this.i];
        if (ch === undefined) break;
        if (ch === ')') { this.i++; break; }
        if (ch === '|' || ch === '\n') { this.i++; continue; }
        const p = this.word();
        if (p) cab.subs.push(...p.subs);
        else this.i++;
      }
      body.push(...this.script('case'));
      this.blanks();
      if (this.at(';;&')) this.i += 3;
      else if (this.at(';;') || this.at(';&')) this.i += 2;
    }
    return this.compound('group', body);
  }

  simple(): Command | null {
    const c: Simple = { kind: 'simple', assigns: [], words: [], argv: [], redirs: [], subs: [] };
    for (;;) {
      this.blanks();
      const ch = this.s[this.i];
      if (ch === undefined || ch === '\n' || ch === ';' || ch === ')') break;
      if (ch === '#') {
        this.comment();
        break;
      }
      const r = this.redir(c);
      if (r) {
        c.redirs.push(r);
        continue;
      }
      if (ch === '|' || ch === '&') break;
      if (ch === '(') {
        // nome() { …; }: o corpo da função conta como executado
        if (c.words.length === 1 && /^\(\s*\)/.test(this.s.slice(this.i, this.i + 64))) {
          this.i = this.s.indexOf(')', this.i) + 1;
          this.gaps();
          return this.command();
        }
        break;
      }
      const w = this.word();
      if (!w) {
        this.i++;
        continue;
      }
      if (!c.words.length && /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/.test(w.raw)) c.assigns.push(w);
      else c.words.push(w);
    }
    if (!c.words.length && !c.assigns.length && !c.redirs.length) return null;
    c.argv = c.words.map((w) => w.value);
    for (const w of [...c.assigns, ...c.words, ...c.redirs.map((r) => r.target)]) c.subs.push(...w.subs);
    if (c.words[0]?.dyn) c.unparsable = 'nome do comando vem de expansão';
    else if (c.argv[0] === 'eval' && c.words.some((w) => w.dyn)) c.unparsable = 'eval com variável';
    return c;
  }

  /** Redirecionamento na posição atual (registra heredoc pendente). */
  redir(dono: { heredoc?: string; subs: Script[] }): Redir | null {
    REDIR.lastIndex = this.i;
    const m = REDIR.exec(this.s);
    if (!m) return null;
    const [all, fd, op] = m;
    if ((op === '<' || op === '>') && this.s[this.i + all.length] === '(') return null; // <(…) é palavra
    if (fd && op.startsWith('&')) return null;
    this.i += all.length;
    this.blanks();
    const target = this.word();
    if (!target) this.fail('redirecionamento sem alvo');
    const r: Redir = { op, fd: fd ? Number(fd) : null, target: target ?? novaPalavra() };
    if (op === '<<' || op === '<<-') this.pend.push({ r, strip: op === '<<-', expand: !r.target.quoted, dono });
    if (op === '<<<') dono.heredoc = dono.heredoc === undefined ? r.target.value : dono.heredoc + '\n' + r.target.value;
    return r;
  }

  /** Lê uma palavra até espaço ou operador; null se não há palavra aqui. */
  word(): Word | null {
    const s = this.s;
    const start = this.i;
    const w = novaPalavra();
    if (s[this.i] === '~') {
      // ~ e ~/… viram a pasta pessoal; ~user, ~+ e ~- são desconhecidos
      const m = /~([A-Za-z0-9._+-]*)/y;
      m.lastIndex = this.i;
      const nome = m.exec(s)![1];
      const fim = s[this.i + 1 + nome.length];
      if (fim === undefined || fim === '/' || /[\s|&;<>()]/.test(fim)) {
        this.i += 1 + nome.length;
        if (nome) this.dynamic(w);
        else w.value += HOME_MARK;
      }
    }
    for (;;) {
      const c = s[this.i];
      if (c === undefined || c === ' ' || c === '\t' || c === '\r' || c === '\n') break;
      if (c === '\\') {
        if (s[this.i + 1] === '\n') {
          this.i += 2;
          continue;
        }
        w.quoted = true;
        this.i++;
        if (this.i < s.length) w.value += s[this.i++];
        continue;
      }
      if (c === "'") {
        w.quoted = true;
        let e = s.indexOf("'", this.i + 1);
        if (e < 0) {
          this.fail('aspas simples sem fechamento');
          e = s.length;
        }
        w.value += s.slice(this.i + 1, e);
        this.i = e + 1;
        continue;
      }
      if (c === '"') {
        w.quoted = true;
        this.i++;
        this.dquote(w, '"');
        continue;
      }
      if (c === '$') {
        this.dollar(w, false);
        continue;
      }
      if (c === '`') {
        this.backtick(w);
        continue;
      }
      if ((c === '<' || c === '>') && s[this.i + 1] === '(') {
        this.i += 2;
        w.subs.push(this.sub());
        w.proc = true;
        this.dynamic(w);
        continue;
      }
      if (c === '(' && !w.quoted && /^[A-Za-z_][A-Za-z0-9_]*\+?=$/.test(w.value)) {
        this.array(w);
        continue;
      }
      if (c === '(' && /[?*+@!]$/.test(w.value)) {
        // extglob: !(…), *(…) etc.
        const e = s.indexOf(')', this.i);
        if (e < 0) this.fail('extglob sem fechamento');
        w.value += s.slice(this.i, e < 0 ? s.length : e + 1);
        w.glob = true;
        this.i = e < 0 ? s.length : e + 1;
        continue;
      }
      if (c === '|' || c === '&' || c === ';' || c === '<' || c === '>' || c === '(' || c === ')') break;
      if (c === '*' || c === '?' || c === '[') w.glob = true;
      else if (c === '{' && /^\{[^\s{}]*(,|\.\.)[^\s{}]*\}/.test(s.slice(this.i, this.i + 512))) w.brace = true;
      w.value += c;
      this.i++;
    }
    if (this.i === start) return null;
    w.raw = s.slice(start, this.i);
    // texto re-analisado (sh -c "… $X …") traz DYN_MARK literal: continua dinâmico
    if (w.value.includes(DYN_MARK)) w.dyn = true;
    return w;
  }

  dynamic(w: Word) {
    w.value += DYN_MARK;
    w.dyn = true;
  }

  /** Conteúdo entre aspas duplas; com end = null, vai até o fim (corpo de heredoc). */
  dquote(w: Word, end: '"' | null) {
    const s = this.s;
    for (;;) {
      const c = s[this.i];
      if (c === undefined) {
        if (end) this.fail('aspas duplas sem fechamento');
        return;
      }
      if (c === end) {
        this.i++;
        return;
      }
      if (c === '\\') {
        const n = s[this.i + 1];
        if (n === '\n') {
          this.i += 2;
          continue;
        }
        if (n === '$' || n === '`' || n === '\\' || (n === '"' && end)) {
          w.value += n;
          this.i += 2;
          continue;
        }
        w.value += c;
        this.i++;
        continue;
      }
      if (c === '$') {
        this.dollar(w, true);
        continue;
      }
      if (c === '`') {
        this.backtick(w);
        continue;
      }
      w.value += c;
      this.i++;
    }
  }

  dollar(w: Word, inDq: boolean) {
    const s = this.s;
    const n = s[this.i + 1];
    if (n === "'" && !inDq) {
      // $'…' (ANSI-C)
      let j = this.i + 2;
      while (j < s.length && s[j] !== "'") j += s[j] === '\\' ? 2 : 1;
      if (j >= s.length) this.fail("$'…' sem fechamento");
      w.value += ansiC(s.slice(this.i + 2, Math.min(j, s.length)));
      w.quoted = true;
      this.i = j + 1;
      return;
    }
    if (n === '"' && !inDq) {
      this.i += 2;
      w.quoted = true;
      this.dquote(w, '"');
      return;
    }
    if (n === '(' && s[this.i + 2] === '(') return this.arith(w);
    if (n === '(') {
      this.i += 2;
      w.subs.push(this.sub());
      return this.dynamic(w);
    }
    if (n === '{') return this.param(w);
    NOME.lastIndex = this.i + 1;
    const m = NOME.exec(s);
    if (m) {
      this.i += 1 + m[0].length;
      if (m[0] === 'HOME') w.value += HOME_MARK;
      else this.dynamic(w);
      return;
    }
    w.value += '$';
    this.i++;
  }

  /** ${…}: só ${HOME} é conhecido; subcomandos de dentro são analisados. */
  param(w: Word) {
    const s = this.s;
    const start = this.i + 2;
    this.i = start;
    let prof = 1;
    const tmp = novaPalavra();
    while (this.i < s.length) {
      const c = s[this.i];
      if (c === '\\') this.i += 2;
      else if (c === "'") {
        const e = s.indexOf("'", this.i + 1);
        this.i = e < 0 ? s.length : e + 1;
      } else if (c === '"') {
        this.i++;
        this.dquote(tmp, '"');
      } else if (c === '`') this.backtick(tmp);
      else if (c === '$' && s[this.i + 1] === '(') this.dollar(tmp, true);
      else if (c === '$' && s[this.i + 1] === '{') {
        this.i += 2;
        prof++;
      } else if (c === '}' && --prof === 0) break;
      else this.i++;
    }
    if (this.i >= s.length) this.fail('${ sem fechamento');
    const inner = s.slice(start, this.i);
    this.i++;
    w.subs.push(...tmp.subs);
    if (inner === 'HOME') w.value += HOME_MARK;
    else this.dynamic(w);
  }

  /** $((…)): aritmética; subcomando dentro dela não é analisado (falha fechado). */
  arith(w: Word) {
    const s = this.s;
    let j = this.i + 3;
    let prof = 0;
    for (; j < s.length; j++) {
      if (s[j] === '(') prof++;
      else if (s[j] === ')') {
        if (prof === 0 && s[j + 1] === ')') break;
        prof--;
      }
    }
    const inner = s.slice(this.i + 3, j);
    if (j >= s.length) this.fail('$(( sem fechamento');
    if (/\$\(|`/.test(inner)) this.fail('subcomando dentro de $((…))');
    this.i = j + 2;
    this.dynamic(w);
  }

  backtick(w: Word) {
    const s = this.s;
    let j = this.i + 1;
    let inner = '';
    while (j < s.length && s[j] !== '`') {
      if (s[j] === '\\' && (s[j + 1] === '`' || s[j + 1] === '\\' || s[j + 1] === '$')) {
        inner += s[j + 1];
        j += 2;
      } else inner += s[j++];
    }
    if (j >= s.length) this.fail('crase sem fechamento');
    this.i = j + 1;
    w.subs.push(this.nested(inner));
    this.dynamic(w);
  }

  /** NOME=( … ): os elementos podem ter subcomandos. */
  array(w: Word) {
    this.i++;
    for (;;) {
      this.gaps();
      if (this.i >= this.s.length) {
        this.fail('array sem fechamento');
        break;
      }
      if (this.s[this.i] === ')') {
        this.i++;
        break;
      }
      const x = this.word();
      if (!x) {
        this.i++;
        continue;
      }
      w.subs.push(...x.subs);
      if (x.dyn) w.dyn = true;
    }
    w.value += '(…)';
  }
}

/** Analisa o texto de um comando de shell. */
export function tokenize(cmd: string): Parsed {
  const p = new Parser(cmd);
  const script = p.all();
  return p.error ? { script, error: p.error } : { script };
}

/** Todos os comandos simples, em ordem, inclusive os de subcomandos e grupos. */
export function simples(script: Script): Simple[] {
  const out: Simple[] = [];
  const walk = (sc: Script) => {
    for (const p of sc)
      for (const c of p.cmds) {
        c.subs.forEach(walk);
        if (c.kind === 'simple') out.push(c);
        else walk(c.body);
      }
  };
  walk(script);
  return out;
}
