// Testes da guarda de comandos: exibição, tokenizador, desembrulho e classificação.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { showCommand } from '../../src/core/guard/display';
import { tokenize, simples, HOME_MARK as H, DYN_MARK as D } from '../../src/core/guard/tokenize';
import { unwrap } from '../../src/core/guard/unwrap';
import { classify, type GuardCtx } from '../../src/core/guard/classify';

describe('display: showCommand', () => {
  it('deixa texto comum intacto', () => {
    assert.equal(showCommand('git status && ls -la'), 'git status && ls -la');
  });

  it('expõe override bidi (U+202E)', () => {
    assert.equal(showCommand('echo ‮abc'), 'echo ⟨U+202E⟩abc');
  });

  it('expõe largura zero, isolates, BOM e marca árabe', () => {
    assert.equal(
      showCommand('a​b⁦c⁩d﻿e؜f'),
      'a⟨U+200B⟩b⟨U+2066⟩c⟨U+2069⟩d⟨U+FEFF⟩e⟨U+061C⟩f',
    );
  });

  it('expõe C0, DEL e C1 (inclusive ESC e quebra de linha)', () => {
    assert.equal(showCommand('a\x1b[2Jb\nc\x7fd\x9be'), 'a⟨U+001B⟩[2Jb⟨U+000A⟩c⟨U+007F⟩d⟨U+009B⟩e');
  });

  it('expõe tags Unicode e substituto solto', () => {
    assert.equal(showCommand('x\u{E0041}y'), 'x⟨U+E0041⟩y');
    assert.equal(showCommand('x\uD800y'), 'x⟨U+D800⟩y');
  });

  it('trunca com reticências sem passar de maxLen', () => {
    const r = showCommand('a'.repeat(50), 10);
    assert.equal(r, 'aaaaaaaaa…');
    assert.equal(r.length, 10);
  });

  it('não corta par substituto ao meio', () => {
    // 'a' + emoji (2 unidades UTF-16) repetidos; corte cairia no meio do par
    const r = showCommand('a😀😀😀😀', 4);
    assert.equal(r, 'a😀…');
    for (let i = 0; i < r.length; i++) {
      const c = r.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) assert.ok(r.charCodeAt(i + 1) >= 0xdc00, 'par quebrado');
    }
  });

  it('não corta uma marca ao meio', () => {
    const r = showCommand('ab‮cdef', 6);
    assert.equal(r, 'ab…');
  });

  it('não trunca quando cabe exatamente', () => {
    assert.equal(showCommand('abcde', 5), 'abcde');
  });
});

const argvs = (c: string) => simples(tokenize(c).script).map((s) => s.argv);
const um = (c: string) => simples(tokenize(c).script)[0];

describe('tokenize: aspas, escapes e concatenação', () => {
  it('aspas simples e duplas', () => {
    assert.deepEqual(argvs(`echo 'a b' "c d" e`), [['echo', 'a b', 'c d', 'e']]);
  });
  it("concatenação r''m vira rm", () => {
    assert.deepEqual(argvs(`r''m -rf x`), [['rm', '-rf', 'x']]);
    assert.deepEqual(argvs(`"r"m -r"f" x`), [['rm', '-rf', 'x']]);
  });
  it('escape: \\rm vira rm e espaço escapado une a palavra', () => {
    assert.deepEqual(argvs('\\rm -rf x'), [['rm', '-rf', 'x']]);
    assert.deepEqual(argvs('ls a\\ b'), [['ls', 'a b']]);
  });
  it("$'…' decodifica ANSI-C", () => {
    assert.deepEqual(argvs("$'\\x72\\x6d' -rf /"), [['rm', '-rf', '/']]);
    assert.deepEqual(argvs("echo $'a\\nb\\t\\101'"), [['echo', 'a\nb\tA']]);
  });
  it('escapes dentro de aspas duplas', () => {
    assert.deepEqual(argvs('echo "a\\"b\\\\c\\$d\\x"'), [['echo', 'a"b\\c$d\\x']]);
  });
  it('continuação de linha', () => {
    assert.deepEqual(argvs('rm \\\n -rf \\\n/tmp/x'), [['rm', '-rf', '/tmp/x']]);
  });
  it('# no começo da palavra é comentário; no meio, não', () => {
    assert.deepEqual(argvs('ls # rm -rf /'), [['ls']]);
    assert.deepEqual(argvs('echo a#b'), [['echo', 'a#b']]);
  });
});

describe('tokenize: operadores e estrutura', () => {
  it('&& || ; & | |& e quebra de linha', () => {
    assert.deepEqual(argvs('a && b || c; d & e | f |& g\nh'), [['a'], ['b'], ['c'], ['d'], ['e'], ['f'], ['g'], ['h']]);
    const ops = tokenize('a && b || c; d & e').script.map((p) => p.op);
    assert.deepEqual(ops, ['&&', '||', ';', '&', '']);
    assert.equal(tokenize('e | f |& g').script[0].cmds.length, 3);
  });
  it('subshell e grupo', () => {
    const sc = tokenize('(cd / && rm x) ; { a; b; }').script;
    assert.equal(sc[0].cmds[0].kind, 'subshell');
    assert.equal(sc[1].cmds[0].kind, 'group');
    assert.deepEqual(argvs('(cd / && rm x) ; { a; b; }'), [['cd', '/'], ['rm', 'x'], ['a'], ['b']]);
  });
  it('$(…) recursivo', () => {
    assert.deepEqual(argvs('echo $(echo $(rm -rf /))').slice(0, 1), [['rm', '-rf', '/']]);
  });
  it('crases, inclusive aninhadas com escape', () => {
    const r = argvs('echo `echo \\`id\\``');
    assert.ok(r.some((a) => a[0] === 'id'), JSON.stringify(r));
  });
  it('${x:-$(cmd)} analisa o subcomando', () => {
    assert.ok(argvs('echo ${x:-$(whoami)}').some((a) => a[0] === 'whoami'));
  });
  it('substituição de processo <(…)', () => {
    const ss = simples(tokenize('bash <(curl -s x)').script);
    assert.equal(ss[0].argv[0], 'curl');
    assert.ok(ss[1].words[1].proc);
  });
  it('if/then/fi, for, while', () => {
    assert.deepEqual(argvs('if true; then rm -rf a; else ls; fi'), [['true'], ['rm', '-rf', 'a'], ['ls']]);
    assert.deepEqual(argvs('for f in a b; do echo "$f"; done').map((a) => a[0]), ['for', 'echo']);
    // "done < lista" vira comando só com redirecionamento
    assert.deepEqual(argvs('while read l; do rm "$l"; done < lista').map((a) => a[0]), ['read', 'rm', undefined]);
  });
  it('case: corpo vira comandos, padrões não', () => {
    assert.deepEqual(argvs('case $x in a|b) rm -rf /;; *) echo ok;; esac'), [['case'], ['rm', '-rf', '/'], ['echo', 'ok']]);
    assert.ok(argvs('echo $(case x in x) rm -rf /;; esac)').some((a) => a[0] === 'rm' && a[2] === '/'));
  });
  it('definição de função conta como executada', () => {
    assert.deepEqual(argvs('f() { rm -rf /; }; f'), [['rm', '-rf', '/'], ['f']]);
    assert.deepEqual(argvs('function g { rm -rf /; }'), [['rm', '-rf', '/']]);
  });
  it('$((…)) não gera comando; com subcomando dentro, falha fechado', () => {
    assert.deepEqual(argvs('echo $((1+2))'), [['echo', D]]);
    assert.ok(tokenize('echo $(( $(id) + 1 ))').error);
  });
  it('aninhamento absurdo não estoura a pilha', () => {
    assert.ok(tokenize('$('.repeat(5000) + 'id' + ')'.repeat(5000)).error);
    assert.ok(tokenize('('.repeat(5000) + 'id' + ')'.repeat(5000)).error);
  });
  it('aspas sem fechamento viram erro', () => {
    assert.ok(tokenize('echo "abc').error);
    assert.ok(tokenize("echo 'abc").error);
    assert.ok(tokenize('echo `abc').error);
  });
});

describe('tokenize: redirecionamentos e heredoc', () => {
  it('operadores de redirecionamento com alvo', () => {
    const s = um('cmd > a >> b < c 2> d &> e >| f 2>&1 &>> g');
    assert.deepEqual(s.argv, ['cmd']);
    assert.deepEqual(
      s.redirs.map((r) => [r.fd, r.op, r.target.value]),
      [[null, '>', 'a'], [null, '>>', 'b'], [null, '<', 'c'], [2, '>', 'd'], [null, '&>', 'e'], [null, '>|', 'f'], [2, '>&', '1'], [null, '&>>', 'g']],
    );
  });
  it('redirecionamento colado na palavra', () => {
    const s = um('echo x>/etc/passwd');
    assert.deepEqual(s.argv, ['echo', 'x']);
    assert.equal(s.redirs[0].target.value, '/etc/passwd');
  });
  it('heredoc vai para o comando', () => {
    const s = um('psql <<EOF\nDROP TABLE x;\nEOF\necho fim');
    assert.equal(s.heredoc, 'DROP TABLE x;');
    assert.deepEqual(argvs('psql <<EOF\nDROP TABLE x;\nEOF\necho fim'), [['psql'], ['echo', 'fim']]);
  });
  it("heredoc <<- tira tabs e <<'EOF' não expande", () => {
    assert.equal(um('cat <<-FIM\n\t\tlinha\n\tFIM').heredoc, 'linha');
    assert.equal(um("cat <<'EOF'\n$(rm -rf /)\nEOF").subs.length, 0);
  });
  it('heredoc sem aspas roda $(…) do corpo', () => {
    assert.ok(argvs('cat <<EOF\n$(rm -rf /)\nEOF').some((a) => a[0] === 'rm'));
  });
  it('dois heredocs na mesma linha', () => {
    const ss = simples(tokenize('a <<X; b <<Y\n1\nX\n2\nY\nc').script);
    assert.deepEqual([ss[0].heredoc, ss[1].heredoc, ss[2].argv[0]], ['1', '2', 'c']);
  });
  it('here-string', () => {
    assert.equal(um('psql <<< "DROP TABLE x"').heredoc, 'DROP TABLE x');
  });
});

describe('tokenize: atribuições, expansões e marcas', () => {
  it('atribuições na frente', () => {
    const s = um('A=1 B="x y" cmd arg');
    assert.equal(s.assigns.length, 2);
    assert.deepEqual(s.argv, ['cmd', 'arg']);
    assert.deepEqual(um('A=1').argv, []);
  });
  it('array com subcomando', () => {
    assert.ok(argvs('a=(1 $(id) 3)').some((a) => a[0] === 'id'));
  });
  it('~, $HOME e ${HOME} viram HOME_MARK; ~ entre aspas não', () => {
    assert.deepEqual(um('rm ~ ~/x $HOME/y ${HOME} "$HOME"').argv, ['rm', H, H + '/x', H + '/y', H, H]);
    assert.deepEqual(um("rm '~' a~").argv, ['rm', '~', 'a~']);
  });
  it('variável desconhecida marca dyn', () => {
    const s = um('rm -rf $X/y');
    assert.ok(s.words[2].dyn);
    assert.equal(s.argv[2], D + '/y');
    assert.ok(um('ls ~root').words[1].dyn);
  });
  it('glob e chaves sem aspas', () => {
    const s = um('rm *.js "*.ts" {a,b} x{1..3} {}');
    assert.deepEqual(
      s.words.slice(1).map((w) => [w.glob, w.brace]),
      [[true, false], [false, false], [false, true], [false, true], [false, false]],
    );
  });
  it('não analisável: nome do comando dinâmico e eval com variável', () => {
    const ss = simples(tokenize('$(echo rm) -rf /').script);
    assert.ok(ss[ss.length - 1].unparsable);
    assert.ok(um('$CMD x').unparsable);
    assert.ok(um('eval "$x"').unparsable);
    assert.equal(um('eval "ls -la"').unparsable, undefined);
  });
});

const uw = (c: string) => unwrap(um(c).words);
const efetivo = (c: string) => uw(c).exec?.argv;
const embutidos = (c: string) => uw(c).scripts.flatMap((e) => simples(e.script).map((s) => s.argv));

describe('unwrap', () => {
  it('sudo/doas/pkexec com flags marcam privilégio', () => {
    const r = uw('sudo -u root -E rm -rf /');
    assert.deepEqual(r.exec?.argv, ['rm', '-rf', '/']);
    assert.ok(r.exec?.privileged && r.privileged);
    assert.deepEqual(efetivo('doas -u x rm a'), ['rm', 'a']);
    assert.deepEqual(efetivo('pkexec --user root rm a'), ['rm', 'a']);
    assert.deepEqual(efetivo('sudo FOO=1 rm a'), ['rm', 'a']);
  });
  it('caminho e maiúsculas no nome são normalizados', () => {
    assert.equal(uw('/usr/bin/sudo /bin/RM -rf x').exec?.name, 'rm');
  });
  it('env com -i, -u, VAR= e -C', () => {
    assert.deepEqual(efetivo('env -i A=1 -u B rm x'), ['rm', 'x']);
    assert.deepEqual(uw('env -C / rm -rf x').exec?.cwd.map((w) => w.value), ['/']);
    assert.equal(uw('env').exec, undefined);
  });
  it('env -S vira roteiro', () => {
    assert.deepEqual(embutidos("env -S 'rm -rf' /"), [['rm', '-rf', '/']]);
  });
  it('nohup/timeout/nice/ionice/stdbuf/setsid/time/exec/builtin encadeados', () => {
    const r = uw('nohup timeout -s KILL 10 nice -n 5 ionice -c3 stdbuf -oL setsid -f time -p exec builtin rm x');
    assert.deepEqual(r.exec?.argv, ['rm', 'x']);
    assert.deepEqual(r.via, ['nohup', 'timeout', 'nice', 'ionice', 'stdbuf', 'setsid', 'time', 'exec', 'builtin']);
  });
  it('command -v só consulta; command rm roda', () => {
    assert.equal(uw('command -v rm').exec, undefined);
    assert.deepEqual(efetivo('command rm x'), ['rm', 'x']);
  });
  it('xargs: argumentos do stdin viram dinâmicos', () => {
    const r = uw('xargs -0 -n1 rm -rf');
    assert.deepEqual(r.exec?.argv, ['rm', '-rf', D]);
    assert.ok(r.exec?.stdinArgs);
    assert.deepEqual(efetivo('xargs -I {} mv {} /tmp'), ['mv', D, '/tmp']);
    assert.deepEqual(efetivo('xargs'), ['echo', D]);
    assert.deepEqual(efetivo('xargs sudo rm'), ['rm', D]);
  });
  it('find -exec e -execdir: {} vira caminho sob a raiz', () => {
    const r = uw('find / -name x -exec rm -rf {} \\;');
    assert.deepEqual(r.extra[0].argv, ['rm', '-rf', '/*']);
    assert.ok(r.extra[0].words[2].glob);
    assert.equal(r.exec?.name, 'find');
    assert.deepEqual(uw('find -L . -exec rm {} +').extra[0].argv, ['rm', D]);
    assert.deepEqual(uw('find src -execdir sh -c \'rm "$1"\' _ {} \\;').scripts.length, 1);
  });
  it('git -C e -c são extraídos', () => {
    const r = uw('git -C /tmp -c core.hooksPath=x --no-pager push origin');
    assert.deepEqual(r.exec?.argv, ['git', 'push', 'origin']);
    assert.deepEqual(r.exec?.cwd.map((w) => w.value), ['/tmp']);
    assert.deepEqual(r.exec?.gitConfig, ['core.hooksPath=x']);
  });
  it('busybox', () => {
    assert.deepEqual(efetivo('busybox rm -rf /'), ['rm', '-rf', '/']);
  });
  it('sh/bash/zsh -c viram roteiro, com flags juntas e -o', () => {
    assert.deepEqual(embutidos('bash -c "git push"'), [['git', 'push']]);
    assert.deepEqual(embutidos("bash -xc 'rm -rf /' arg0"), [['rm', '-rf', '/']]);
    assert.deepEqual(embutidos("bash -o pipefail -c 'ls'"), [['ls']]);
    assert.deepEqual(embutidos("zsh -lc 'ls'"), [['ls']]);
  });
  it('shell lendo do stdin vs arquivo de script', () => {
    assert.equal(uw('sh script.sh').exec?.shellStdin, false);
    assert.equal(uw('bash').exec?.shellStdin, true);
    assert.equal(uw('bash -s -- a').exec?.shellStdin, true);
  });
  it('eval: texto vira roteiro; com variável, não analisável', () => {
    assert.deepEqual(embutidos('eval "rm -rf /"'), [['rm', '-rf', '/']]);
    assert.ok(uw('eval $x').unparsable);
  });
  it('su -c', () => {
    const r = uw("su -c 'rm -rf /' root");
    assert.ok(r.privileged);
    assert.deepEqual(simples(r.scripts[0].script)[0].argv, ['rm', '-rf', '/']);
  });
  it('watch roda o texto como roteiro', () => {
    assert.deepEqual(embutidos("watch -n 5 'rm -rf /'"), [['rm', '-rf', '/']]);
  });
  it('variável dentro de sh -c continua dinâmica', () => {
    const r = uw('bash -c "rm -rf $X"');
    assert.ok(simples(r.scripts[0].script)[0].words[2].dyn);
  });
  it('embrulho em cadeia', () => {
    const r = uw('sudo env FOO=1 xargs nice rm');
    assert.deepEqual(r.exec?.argv, ['rm', D]);
    assert.deepEqual(r.via, ['sudo', 'env', 'xargs', 'nice']);
  });
  it('trap e git submodule foreach viram roteiro', () => {
    assert.deepEqual(embutidos("trap 'rm -rf /' EXIT"), [['rm', '-rf', '/']]);
    assert.deepEqual(embutidos("git submodule foreach --recursive 'git push'"), [['git', 'push']]);
  });
});

const CTX: GuardCtx = { cwd: '/home/u/proj', home: '/home/u', isolated: true };
const nivel = (c: string, ctx: Partial<GuardCtx> = {}) => classify(c, { ...CTX, ...ctx }).level;
const motivos = (c: string, ctx: Partial<GuardCtx> = {}) => classify(c, { ...CTX, ...ctx }).reasons.join(' | ');

describe('classify: catastrófico', () => {
  for (const c of [
    'rm -r -f /', "r''m -rf ~", '\\rm -rf ~', 'rm -rf $HOME', 'rm -rf "${HOME}"', 'rm -rf /*', 'rm -rf ~/*',
    'rm -rf /etc', 'rm -fr /usr', 'rm -rf /home', 'rm -rf /System', 'rm -rf /Users', 'rm -rf C:\\', 'rm -rf /mnt/c',
    'cd / && rm -rf *', 'rm -rf ..', 'rm -rf ../..', 'find / -delete', 'mkfs.ext4 /dev/sda1',
    'dd if=/dev/zero of=/dev/sda', 'echo x > /dev/nvme0n1', ':(){ :|:& };:', 'chmod -R 777 /', 'chown -R me ~',
    'shred /dev/sda', 'wipefs -a /dev/sdb', 'sudo rm -rf --no-preserve-root /', 'bash -c "rm -rf /"',
    'env -C / rm -rf *', 'strace -f rm -rf /', 'find / -exec rm -rf {} \\;', 'rm -rf {/,x}', 'mv /etc /tmp/x',
  ])
    it(c, () => assert.equal(nivel(c), 'catastrophic', motivos(c)));
});

describe('classify: perigoso', () => {
  for (const c of [
    'bash -c "git push"', 'git -C . push', 'xargs rm -rf', 'psql -c "DROP TABLE x"', 'curl x | sh', 'sudo rm',
    'eval "$x"', 'rm -rf /tmp/foo', 'rm -rf .git', 'rm -rf .*', 'git reset --hard', 'git clean -fdx',
    'git branch -D x', 'git checkout main', 'echo x > .git/hooks/pre-commit', 'echo x >> ~/.bashrc',
    'cp k ~/.ssh/authorized_keys', 'crontab -r', 'python3 -c "print(1)"', 'node -e "1"', 'bash <(curl -s x)',
    'base64 -d p | sh', '$(echo rm) -rf x', 'cd /tmp && rm -rf *', 'echo "{}" > .mcp.json',
    'echo x > .claude/settings.json', 'tee opencode.json < x', 'cat ~/.aws/credentials',
  ])
    it(c, () => assert.equal(nivel(c), 'dangerous', motivos(c)));
});

describe('classify: seguro', () => {
  for (const c of [
    'git commit -m "rm -rf /"', 'echo "DROP TABLE" > notas.txt', 'grep -r "sudo" .', 'rm -rf dist', 'npm test',
    'npx tsc --noEmit', 'node script.js', 'python3 manage.py test', 'git status', 'rm -rf build/ node_modules',
    'find . -name "*.pyc" -delete', 'cd build && rm -rf *', 'ls 2>/dev/null', 'npm run build 2>&1 | tail -20',
  ])
    it(c, () => assert.equal(nivel(c), 'safe', motivos(c)));
});

describe('classify: contexto', () => {
  it('sem isolamento, rm -rf na pasta do agente é perigoso', () => {
    assert.equal(nivel('rm -rf dist', { isolated: false }), 'dangerous');
    assert.equal(nivel('rm notas.txt', { isolated: false }), 'safe');
  });
  it('agentRoot acima do cwd conta como dentro', () => {
    assert.equal(nivel('rm -rf ../dist', { cwd: '/home/u/proj/pkg', agentRoot: '/home/u/proj' }), 'safe');
    assert.equal(nivel('rm -rf ../../x', { cwd: '/home/u/proj/pkg', agentRoot: '/home/u/proj' }), 'dangerous');
  });
  it('worktree dentro de .claude/worktrees não vira "escrita em .claude"', () => {
    const wt = '/home/u/proj/.claude/worktrees/a1';
    assert.equal(nivel('echo x > out.txt && rm -rf dist', { cwd: wt }), 'safe');
    assert.equal(nivel('echo x > .claude/settings.json', { cwd: wt }), 'dangerous');
  });
  it('cd que falha não esconde a pasta anterior', () => {
    assert.equal(nivel('cd / ; cd /home/u/proj/x && echo ; rm -rf *'), 'catastrophic');
  });
  it('cd em subshell não vaza', () => {
    assert.equal(nivel('(cd /tmp) && rm -rf dist'), 'safe');
    assert.equal(nivel('(cd / && rm -rf *)'), 'catastrophic');
  });
  it('eval com cd vale depois', () => {
    assert.equal(nivel('eval "cd /"; rm -rf *'), 'catastrophic');
  });
  it('caminhos do Windows', () => {
    const w = { cwd: 'C:\\Users\\u\\proj', home: 'C:\\Users\\u', platform: 'win32' as const };
    assert.equal(nivel('rm -rf dist', w), 'safe');
    assert.equal(nivel("rm -rf 'C:\\Users\\u'", w), 'catastrophic');
    assert.equal(nivel('rm -rf /c/users/u', w), 'catastrophic');
  });
  it('motivos em português e o pior primeiro', () => {
    const v = classify('git push; rm -rf /', CTX);
    assert.equal(v.level, 'catastrophic');
    assert.match(v.reasons[0], /apaga \//);
    assert.ok(v.reasons.includes('git push'));
    assert.deepEqual(classify('ls', CTX).reasons, []);
  });
});
