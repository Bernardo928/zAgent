#!/usr/bin/env bash
# Regera as fixtures desta pasta com o `claude` real apontado para a API falsa
# (fake-anthropic.mjs). Não gasta tokens e não usa nenhum provedor real.
#
# Uso: test/fixtures/claude/gerar.sh
#   CLAUDE_BIN=/caminho/do/claude  binário a usar (padrão: o `claude` do PATH)
#   BASE=/pasta/temporaria         onde ficam HOME, projeto e logs (padrão: mktemp -d)
#
# Segurança: o claude roda com `env -i` e só recebe as variáveis listadas em `roda`
# (HOME e CLAUDE_CONFIG_DIR temporários, ANTHROPIC_BASE_URL local e ANTHROPIC_API_KEY=dummy).
# Nenhum token do ambiente de quem roda o script chega ao claude, e o ~/.claude real
# não é lido nem escrito. Os comandos dos roteiros são inofensivos e rodam na pasta
# temporária do projeto.
#
# Nas fixtures, o caminho da HOME temporária vira <HOME>, e a forma usada nos nomes de
# pasta de ~/.claude/projects (cada caractere fora de [a-zA-Z0-9] trocado por "-") vira
# <HOME_SANITIZADO>. IDs completos de modelo (claude-<família>-<versão>, com ou sem data)
# viram <MODELO>: o repositório não guarda IDs de modelo, só o alias da CLI (ex.: haiku).
set -euo pipefail

FX=$(cd "$(dirname "$0")" && pwd)
CLAUDE_BIN=${CLAUDE_BIN:-$(command -v claude)}
NODE_BIN=$(command -v node)
BASE=${BASE:-$(mktemp -d)}
H=$BASE/home
P=$H/projeto
L=$BASE/logs
rm -rf "$H" "$L"
mkdir -p "$H/.claude" "$P" "$L"
echo "claude: $CLAUDE_BIN ($("$CLAUDE_BIN" --version))"
echo "pasta temporária: $BASE"

# settings <modo-do-hook> [arquivo-de-decisao] -> JSON para o --settings
settings() {
  printf '{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"node %s %s %s %s","timeout":10,"onFailure":"block"}]}]}}' \
    "$FX/hook-teste.mjs" "$1" "$L/hook.jsonl" "${2:-}"
}

# roda <saida> <roteiro> <prompt> [args do claude...]
# Sobe a API falsa, roda o claude no projeto temporário e guarda o stdout em $BASE/<saida>.
roda() {
  local out=$1 script=$2 prompt=$3
  shift 3
  local portfile=$L/$out.port
  FAKE_ANTHROPIC_SCRIPT=$script FAKE_ANTHROPIC_LOG=$L/$out.requests.jsonl FAKE_ANTHROPIC_PORT_FILE=$portfile \
    "$NODE_BIN" "$FX/fake-anthropic.mjs" >/dev/null &
  local spid=$!
  for _ in $(seq 1 100); do [ -s "$portfile" ] && break; sleep 0.05; done
  local code=0
  (cd "$P" && printf '%s' "$prompt" | env -i \
    PATH="$(dirname "$CLAUDE_BIN"):$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin" \
    HOME="$H" CLAUDE_CONFIG_DIR="$H/.claude" LANG=C.UTF-8 TERM=dumb \
    ANTHROPIC_BASE_URL="http://127.0.0.1:$(cat "$portfile")" ANTHROPIC_API_KEY=dummy \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 CLAUDE_CODE_MAX_RETRIES=1 \
    timeout 120 "$CLAUDE_BIN" "$@" >"$BASE/$out" 2>"$L/$out.stderr") || code=$?
  kill "$spid" 2>/dev/null || true
  wait "$spid" 2>/dev/null || true
  echo "$out: saída $code"
}

session_of() { "$NODE_BIN" -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse);console.log(l.find(e=>e.type==="result").session_id)' "$1"; }

SJ=(-p --output-format stream-json --verbose --permission-mode acceptEdits)

roda sessao-normal.jsonl "$FX/roteiro-sessao-normal.json" "crie marca.txt" "${SJ[@]}" --settings "$(settings deny-pattern)"
roda ferramenta-recusada.jsonl "$FX/roteiro-ferramenta-recusada.json" "rode os comandos" "${SJ[@]}" --settings "$(settings deny-or-pass)"
roda erro.jsonl "$FX/roteiro-erro.json" "qualquer coisa" "${SJ[@]}" --settings "$(settings deny-pattern)"

roda resume-1.jsonl "$FX/roteiro-resume.json" "primeira tarefa" "${SJ[@]}" --settings "$(settings deny-pattern)"
roda resume.jsonl "$FX/roteiro-resume.json" "continue" "${SJ[@]}" --settings "$(settings deny-pattern)" --resume "$(session_of "$BASE/resume-1.jsonl")"

# "defer": a 1ª execução para no comando; a retomada (stdin vazio) recebe "allow".
rm -f "$L/decisao.txt"
roda defer.jsonl "$FX/roteiro-defer.json" "rode o comando" "${SJ[@]}" --settings "$(settings defer-file "$L/decisao.txt")"
echo allow >"$L/decisao.txt"
roda defer-retomada.jsonl "$FX/roteiro-defer.json" "" "${SJ[@]}" --settings "$(settings defer-file "$L/decisao.txt")" --resume "$(session_of "$BASE/defer.jsonl")"

roda subagente.jsonl "$FX/roteiro-subagente.json" "delegue" "${SJ[@]}" --settings "$(settings deny-pattern)"

SCHEMA='{"type":"object","properties":{"veredito":{"type":"string","enum":["APROVA","RECUSA","DUVIDA"]},"motivo":{"type":"string"}},"required":["veredito","motivo"],"additionalProperties":false}'
roda revisor.json "$FX/roteiro-revisor.json" "Analise o comando: rm -rf ../outro" \
  -p --model haiku --tools "" --strict-mcp-config --no-session-persistence --output-format json --json-schema "$SCHEMA"

# O que o hook recebeu no stdin em todas as execuções acima (uma linha por chamada).
cp "$L/hook.jsonl" "$BASE/hook-entradas.jsonl"

# Copia para cá trocando os caminhos temporários.
for f in sessao-normal.jsonl ferramenta-recusada.jsonl erro.jsonl resume.jsonl defer.jsonl defer-retomada.jsonl subagente.jsonl revisor.json hook-entradas.jsonl; do
  "$NODE_BIN" -e '
    const fs = require("fs");
    const [src, dst, home, base, fx] = process.argv.slice(1);
    const san = (p) => p.replace(/[^a-zA-Z0-9]/g, "-");
    let t = fs.readFileSync(src, "utf8");
    // Do mais específico para o mais geral: a HOME fica dentro da BASE.
    for (const [from, to] of [[home, "<HOME>"], [san(home), "<HOME_SANITIZADO>"], [base, "<BASE>"], [fx, "<FIXTURES>"]])
      t = t.split(from).join(to);
    // ID completo de modelo (família + versão, com data ou sufixo @data opcionais).
    t = t.replace(/claude-(?:opus|sonnet|haiku|fable)-\d+(?:[-.]\d+)*(?:@\d+)?/g, "<MODELO>");
    fs.writeFileSync(dst, t);
  ' "$BASE/$f" "$FX/$f" "$H" "$BASE" "$FX"
done
echo "fixtures gravadas em $FX"
