# Pesquisa da fase 0: Claude Code headless, outras CLIs e modo Container

- **Data:** 2026-12-03.
- **Autor:** pesquisador do time multi-agente do zAgent (fase 0).
- **Versões examinadas:**
  - `claude` 2.1.335 (`/opt/node22/bin/claude`);
  - `opencode-ai` 1.19.6;
  - `@openai/codex` 0.173.0;
  - `@google/gemini-cli` 0.72.0;
  - git 2.43.0 (local).
- **Modelos:** este documento cita modelos só pelo alias da CLI (`haiku`), nunca pelo ID completo.

## Como ler as fontes

Todo fato traz uma destas marcas:

| Marca | O que é |
| :- | :- |
| **[exp: nome]** | Experimento meu, com o `claude` real e a API falsa. O comando está na seção 1.1. A saída ficou em `$R/runs/<nome>/` (stdout.jsonl, requests.jsonl, cmd.txt, exit). |
| **[help]** | Saída de `claude --help` da versão 2.1.335, com o número da linha. |
| **[doc: arquivo:linha]** | Cópia de `https://code.claude.com/docs/en/<página>.md` baixada em 2026-12-03. O número de linha é o da cópia; a página pode mudar. |
| **[doc do pacote: caminho:linha]** | Documentação que vem dentro do pacote npm. A origem é marcada como "doc". |
| **[código, não executado: caminho:linha]** | Código-fonte lido, sem executar nada. |
| **NÃO VERIFICADO** | Sem fonte confirmada. Tudo nessa situação também está na seção 5. |

`$R` é a pasta de rascunho temporária desta pesquisa. Ela fica fora do repositório e não é versionada. Para reproduzir, use os arquivos de `test/fixtures/claude/` (seção 1.7).

**Rede bloqueada.** Os hosts abaixo não respondem nesta sessão (proxy com 403 ou ENOTFOUND). Eles precisam ser liberados para confirmar a documentação oficial que falta:
- `developers.openai.com` (documentação do Codex);
- `cursor.com` (documentação do Cursor CLI).

**Regras seguidas:**
- Nenhuma chamada a provedor real; o `claude` sempre rodou com `env -i`, como na seção 1.1.
- Nunca usei `--dangerously-skip-permissions` nem o `~/.claude` real.
- Os comandos do roteiro foram só `echo`, `pwd`, `touch`, `sleep 0`, `uname -s`, `printenv`, `node -e 0` e `git commit` num repositório de rascunho, sempre dentro de `$R`.
- Não instalei nem executei OpenCode, Codex, Gemini ou Cursor.

---

## 1. Tarefa 1: Claude Code 2.1.335 contra uma API Anthropic falsa

### 1.1 Montagem dos experimentos

**Servidor falso.** É o arquivo `test/fixtures/claude/fake-anthropic.mjs`:
- serve `POST /v1/messages` com e sem SSE, na sequência `message_start`, `content_block_start/delta/stop`, `message_delta` e `message_stop`;
- segue um roteiro em JSON indicado por `FAKE_ANTHROPIC_SCRIPT`;
- grava cada requisição em `FAKE_ANTHROPIC_LOG`, já sem os cabeçalhos de credencial;
- responde `{}` com 200 em qualquer outra rota e anota a rota no log;
- escuta só em 127.0.0.1.

**Comando base de todos os experimentos** (gerado por `$R/run.sh`; cada `$R/runs/<nome>/cmd.txt` guarda os argumentos exatos):

```bash
cd $R/work && printf '%s' "$PROMPT" | env -i \
  PATH=/opt/node22/bin:/usr/local/bin:/usr/bin:/bin \
  HOME=$R/home CLAUDE_CONFIG_DIR=$R/home/.claude \
  ANTHROPIC_BASE_URL=http://127.0.0.1:$PORTA ANTHROPIC_API_KEY=dummy \
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 TERM=dumb LANG=C.UTF-8 ZAGENT_TEST=1 \
  timeout 120 /opt/node22/bin/claude -p --output-format stream-json --verbose \
  --settings $R/settings/<nome>.json --permission-mode acceptEdits [extras]
```

**Arquivo de `--settings` padrão:**

```json
{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[
  {"type":"command","command":"node $R/hook.mjs <modo> $R/logs/<nome>-hook.jsonl","timeout":10}]}]}}
```

Onde o texto não diz outra coisa, o settings é este. `onFailure`, `permissions` e `timeout` diferentes aparecem na coluna "settings" das tabelas.

**Hook de teste.** `$R/hook.mjs` é a versão anterior de `test/fixtures/claude/hook-teste.mjs`:
- tem os mesmos modos: `allow`, `deny`, `ask`, `deny-pattern`, `sleep5`, `exit1`, `exit2` e `none`;
- as mensagens são as mesmas, só que sem acento (ex.: `motivo ASK: hook pediu confirmacao`);
- o motivo de `deny` é `motivo X: comando recusado pelo hook de teste`.

**Roteiros.** São os comandos que o servidor falso manda como `tool_use` Bash:

| Roteiro | Comandos |
| :- | :- |
| um-bash | `echo oi && touch $R/work/marca.txt` |
| deny | `echo oi && touch $R/work/marca-ok.txt`; depois `echo PERIGOSO-TESTE && touch $R/work/marca-perigoso.txt` |
| aprovacao | `node -e 0`; depois `touch $R/marca-fora.txt` (fora do cwd, mas dentro do rascunho) |
| varios | `touch $R/marca-fora.txt`, `sleep 0`, `uname -s`, `pwd`, `touch $R/work/marca-dentro.txt`, `echo oi > $R/work/saida.txt` |
| timeout | `touch $R/work/marca-timeout.txt` |

**Rotas que o claude chamou** [exp: todas]:
- Em todas as execuções, só `POST /v1/messages?beta=true`: 161 requisições somando todos os `requests.jsonl`.
- Nenhuma chamada a `count_tokens` nem a outra rota, com `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.

**Cabeçalhos observados** [exp: deny]:
- `user-agent: claude-cli/2.1.335 (external, sdk-cli)`;
- `anthropic-version: 2023-06-01`;
- `x-app: cli`;
- `anthropic-beta` com 9 betas.

**Detalhe para quem mantém o servidor falso** [exp: resume-1]: o array `messages` traz mensagens com `role: "system"` (o contexto do ambiente) além de `user` e `assistant`. O servidor falso não valida papéis e escolhe o turno pelo número de mensagens `assistant`. Por isso o `--resume` funciona: o histórico volta inteiro.

### 1.2 Resumo dos 9 pontos

| # | Pergunta | Veredito | Experimentos |
| :- | :- | :- | :- |
| 1 | Hook PreToolUse do `--settings` roda no `-p`? | **PROVADO** | deny, sessao-normal (fixture) |
| 2 | JSON que o hook recebe | **PROVADO** (exemplo real abaixo) | deny, subagente |
| 3 | `deny` bloqueia e o motivo chega ao modelo | **PROVADO** | deny |
| 4a | `allow` sem allowlist, com acceptEdits | **PROVADO**, com ressalva: libera até comandos que exigiriam aprovação e escrita fora do cwd | apr-a4a, apr-vazio, apr-a4none |
| 4b | `allow` com Bash na allowlist | **PROVADO** | apr-a4b, apr-so-lista, allow-lista |
| 5 | `ask` no `-p` | **vira recusa**: o motivo chega ao modelo e o comando não roda | ask |
| 6 | Timeout do hook | sem `onFailure` **o comando roda**; com `"block"` **bloqueia** | t6-sem, t6-block |
| 7 | Saída com código 2 / código 1 | 2 **bloqueia**, e o stderr vira o motivo; 1 **não bloqueia**, a menos que haja `onFailure:"block"` | t7-exit2, t7-exit1, t7-exit1-block |
| 8 | Sem allowlist e sem hook, acceptEdits nega o Bash? | **REFUTADO em parte**: não nega tudo. Roda os comandos só de leitura e `mkdir/touch/rm/rmdir/mv/cp/sed` dentro do cwd; nega o resto | sem-hook-acceptEdits, apr-vazio |
| 9 | Onde a sessão é gravada e se o `--resume` funciona | **PROVADO**: fica em `$HOME/.claude/projects/<cwd sanitizado>/<session_id>.jsonl` e a retomada funciona | resume-1, resume-2, resume-outro-cwd, resume-inexistente |

### 1.3 Detalhe de cada ponto

#### Ponto 1: o hook do `--settings` roda no `-p`

- **[exp: deny]**, settings padrão com o modo `deny-pattern` e roteiro `deny`. O hook rodou nas 2 chamadas de Bash: `$R/logs/deny-hook.jsonl` tem 2 linhas.
  - O 1º comando foi liberado (`tool_result` "oi").
  - O 2º foi recusado.
- A fixture `test/fixtures/claude/sessao-normal.jsonl` (gerada por `gerar.sh`) repete o resultado.
- **[exp: subagente]** O hook também roda no Bash de um subagente (ferramenta `Agent`). A entrada traz `agent_id` e `agent_type: "general-purpose"`, e o comando do subagente foi recusado do mesmo jeito.

#### Ponto 2: o JSON que o hook recebe no stdin

Exemplo real, a 1ª linha de `test/fixtures/claude/hook-entradas.jsonl`. O campo `input` é exatamente o stdin do hook:

```json
{"session_id":"388a0c31-50b6-45c7-b99c-1c03fce26eb0",
 "transcript_path":"<HOME>/.claude/projects/<HOME_SANITIZADO>-projeto/388a0c31-50b6-45c7-b99c-1c03fce26eb0.jsonl",
 "cwd":"<HOME>/projeto",
 "prompt_id":"a9732792-125d-41ad-b9d7-e11c248890f9",
 "permission_mode":"acceptEdits",
 "effort":{"level":"medium"},
 "hook_event_name":"PreToolUse",
 "tool_name":"Bash",
 "tool_input":{"command":"echo oi","description":"diz oi"},
 "tool_use_id":"toolu_fake0001"}
```

- **Subagente:** acrescenta `"agent_id":"a3ea4e06cc26e51ba","agent_type":"general-purpose"` (linha 8 da mesma fixture).
- **Ambiente do hook** [exp: apr-a4a]: o hook recebeu `CLAUDE_PROJECT_DIR=$R/work` e herdou `ZAGENT_TEST=1` do processo `claude`.
- **`permission_mode`:** o modo Manual chega como `"default"`, nunca como `"manual"` [doc: hooks.md:762].

#### Ponto 3: `deny` bloqueia e o motivo chega ao modelo

- **[exp: deny]**
  - A saída do hook foi `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"motivo X: comando recusado pelo hook de teste"}}`.
  - O comando não rodou: `$R/work/marca-perigoso.txt` não existe.
- **Na requisição seguinte à API** (3ª requisição de `runs/deny/requests.jsonl`), a última mensagem `user` traz:

  ```json
  {"type":"tool_result","content":"PreToolUse:Bash hook error: motivo X: comando recusado pelo hook de teste","is_error":true,"tool_use_id":"toolu_fake0004"}
  ```

- **No stream-json:**
  - o mesmo texto aparece no evento `user`;
  - o comando aparece em `result.permission_denials`;
  - a recusa pelo hook **não** gera evento `system/permission_denied`. Esse evento só aparece em recusas do próprio fluxo de permissões (fixture `ferramenta-recusada.jsonl`).
- **Precedência entre hooks:** quando há vários, `deny` > `defer` > `ask` > `allow` [doc: hooks.md:2099].

#### Ponto 4: `allow` libera o Bash

| Experimento | Settings | Roteiro | Resultado |
| :- | :- | :- | :- |
| apr-vazio | `{}` (sem hook, sem allowlist) | aprovacao | os 2 negados: `This command requires approval` e `touch in '$R/marca-fora.txt' needs approval. The path is outside the working directories for this session ('$R/work'). Allowing runs the command as written.` |
| apr-a4none | hook `none` (exit 0 sem saída) | aprovacao | igual ao apr-vazio |
| **apr-a4a** (4a) | hook `allow`, sem allowlist | aprovacao | **os 2 rodaram**, inclusive o `touch` fora do cwd |
| **apr-a4b** (4b) | `permissions.allow:["Bash"]` + hook `allow` | aprovacao | os 2 rodaram |
| apr-so-lista | só `permissions.allow:["Bash"]` | aprovacao | os 2 rodaram |
| allow-lista / allow-sem-lista | `allow`, com e sem allowlist | um-bash | rodou (`oi`) |
| allow-vs-deny | `permissions.deny:["Bash(echo oi:*)","Bash(echo oi *)"]` + hook `allow` | um-bash | **negado**: `Permission to use Bash with command echo oi && touch $R/work/marca.txt has been denied.` |

Conclusões:
- O `"allow"` do hook substitui a aprovação que ninguém daria no `-p`. Isso inclui escrever **fora** do diretório de trabalho [exp: apr-a4a].
- Regras `deny` e `ask` continuam valendo: "PreToolUse hook decisions don't bypass permission rules" [doc: permissions.md:664] [exp: allow-vs-deny].
- O `allow` também não passa por cima das ações que nenhum modo aprova sozinho, como os caminhos protegidos [doc: hooks.md:2094]. Exemplo: [exp: meio-bash], na seção 1.5.

#### Ponto 5: `"ask"` no `-p`

- **[exp: ask]** com hook `ask` e roteiro `um-bash`:
  - o `tool_result` saiu com `is_error:true` e o conteúdo `motivo ASK: hook pediu confirmacao`;
  - o comando entrou em `permission_denials`;
  - a execução seguiu e terminou com exit 0.
- A doc diz que, num `-p` em que ninguém pode responder, o `permissionDecisionReason` do `ask` é o que Claude lê [doc: hooks.md:2095].
- **Com `--permission-prompt-tool`**, o `ask` do hook é entregue à ferramenta MCP [exp: perm-hookask-deny, perm-hookask-allow] (seção 1.5).

#### Ponto 6: hook mais lento que o `timeout` (timeout 2 s, sleep 5)

| Experimento | `onFailure` | Resultado | Tempo |
| :- | :- | :- | :- |
| t6-sem | ausente | **o comando rodou** (`(Bash completed with no output)`) | 3,85 s |
| t6-block | `"block"` | **bloqueado**: `PreToolUse:Bash hook error: [node $R/hook.mjs sleep5 …]: timed out; blocking because onFailure is "block"` | 3,85 s |
| t6-invalido | `"xyz"` (valor inválido) | **o arquivo de settings inteiro foi ignorado**: o hook nem rodou (sem log) e o comando rodou | 0,41 s |

- A doc confirma: "a timed-out `command` … hook doesn't block the tool call, except for hooks whose failure blocks the action" [doc: hooks.md:912].
- `onFailure` existe desde a v2.1.295 [doc: hooks.md:460, 946].
- O timeout padrão é 600 s para `command`, `http` e `mcp_tool` [doc: hooks.md:427].

**Validação do settings** (achado extra; nenhum desses casos escreve nada no stderr):

| Experimento | Settings | Resultado |
| :- | :- | :- |
| inval-ok | `permissions.deny:["Bash(touch:*)"]` + hook `allow` | `touch` negado: a regra vale |
| inval-ruim | o mesmo, com `"onFailure":"xyz"` no hook | `touch` **rodou** e o hook não rodou: a regra `deny` do mesmo arquivo também sumiu |
| inval-topo | o mesmo do inval-ok, com a chave inventada `"chaveInventada":true` no topo | regra aplicada: chave desconhecida é tolerada |

#### Ponto 7: código de saída do hook

| Experimento | Hook | `onFailure` | Resultado |
| :- | :- | :- | :- |
| t7-exit2 | stderr `motivo EXIT2: hook saiu com codigo 2`, exit 2 | – | **bloqueado**: `PreToolUse:Bash hook error: [node $R/hook.mjs exit2 …]: motivo EXIT2: hook saiu com codigo 2` |
| t7-exit1 | stderr e exit 1 | – | **rodou** |
| t7-exit1-block | stderr e exit 1 | `block` | **bloqueado**: `…: failed; blocking because onFailure is "block"` |
| t7-jsonruim | `{"hookSpecificOutput":{…"permissionDecision":"talvez"…}}`, exit 0 | – | rodou |
| t7-jsonruim-block | o mesmo | `block` | **bloqueado**: `Hook JSON output validation failed — hookSpecificOutput.permissionDecision: Invalid option: expected one of "a…` |
| t7-lixo | stdout `isto nao e json {`, exit 0 | – | rodou |
| t7-lixo-block | o mesmo | `block` | **rodou**: texto puro com exit 0 conta como sucesso sem decisão [doc: hooks.md:819, 837] |
| t7-inexistente | comando `$R/nao-existe-hook.sh` | – | rodou |
| t7-inexistente-block | o mesmo | `block` | **bloqueado**: `…: failed; blocking because onFailure is "block"` seguido de `/bin/sh: 1: …: not found` |

#### Ponto 8: sem allowlist e sem hook, com acceptEdits

**[exp: sem-hook-acceptEdits]**, settings `{}` e roteiro `varios`:

| Comando | Resultado |
| :- | :- |
| `touch $R/marca-fora.txt` | negado: `touch in '$R/marca-fora.txt' needs approval. The path is outside the working directories for this session ('$R/work'). Allowing runs the command as written.` |
| `sleep 0` | rodou |
| `uname -s` | rodou (`Linux`) |
| `pwd` | rodou |
| `touch $R/work/marca-dentro.txt` | rodou |
| `echo oi > $R/work/saida.txt` | rodou |

- **[exp: apr-vazio]** Um comando fora dessas categorias (`node -e 0`) é negado com `This command requires approval`. Nesse caso sai o evento:

  ```json
  {"type":"system","subtype":"permission_denied","tool_name":"Bash","tool_use_id":"…","decision_reason_type":"other","decision_reason":"This command requires approval","message":"This command requires approval"}
  ```

  (fixture `ferramenta-recusada.jsonl`).
- A doc confirma que acceptEdits aprova sozinho `mkdir`, `touch`, `rm`, `rmdir`, `mv`, `cp` e `sed` dentro do diretório de trabalho e dos `additionalDirectories` [doc: permission-modes.md:269]. Os comandos só de leitura rodam em qualquer modo [doc: permission-modes.md:665].

Para comparar, o mesmo roteiro em outros modos:
- **[exp: sem-hook-default]** `--permission-mode default`. O modo `default` foi aceito, embora o `--help` liste `manual` [help:150-153].
  - Os comandos só de leitura rodaram.
  - Foram negados os dois `touch` e o redirecionamento.
  - O `touch` dentro do cwd devolveu: `touch in '$R/work/marca-dentro.txt' needs approval. The path is inside the working directories for this session ('$R/work'), and Claude Code asks before a shell command creates, changes or removes files there.`
  - O redirecionamento devolveu: `Output redirection to '$R/work/saida.txt' needs approval. …`
- **[exp: sem-hook-dontAsk]** Nega o mesmo conjunto, com `Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using other tools …`.
- **[exp: prompts-none]** `--permission-prompts none` com o roteiro `aprovacao`:
  - a mensagem fica `Permission for this tool use was denied. It requires approval, and this session has no approval surface — nobody can answer a permission prompt here — so it was denied automatically. The action was NOT performed; do not claim it succeeded, and do not retry it: …`;
  - o evento `permission_denied` sai com `decision_reason_type:"asyncAgent"`.
  - Doc: [help:154-161], [doc: headless.md:342-364].

#### Ponto 9: onde a sessão é gravada e o `--resume`

- **[exp: resume-1]** A sessão fica em `$R/home/.claude/projects/<cwd com cada caractere fora de [a-zA-Z0-9] trocado por "-">/<session_id>.jsonl`, dentro do HOME isolado.
  - Exemplo: `…/projects/<R_SANITIZADO>-work/9d3f041a-0583-417e-945a-916b8a8b264d.jsonl`.
  - O `transcript_path` que o hook recebe aponta para esse arquivo.
- **[exp: resume-2]** `--resume 9d3f041a-…`: a 1ª requisição levou o histórico inteiro (6 mensagens) e a execução terminou com `success`.
- **[exp: resume-outro-cwd]** O mesmo `--resume` rodado com cwd `$R/outro-cwd` funcionou (9 mensagens).
  - As novas linhas foram gravadas no arquivo original, dentro da pasta `-work`: 3 linhas com `"cwd":"$R/outro-cwd"`.
- **[exp: resume-inexistente]** Com um UUID que não existe, sai com exit 1 e:

  ```json
  {"type":"result","subtype":"error_during_execution","is_error":true,"errors":["No conversation found with session ID: 00000000-0000-4000-8000-000000000000"]}
  ```

- A fixture `resume.jsonl` é a retomada de uma sessão, gerada por `gerar.sh`.
- `--no-session-persistence` impede a retomada [help:143-144].

### 1.4 Revisor (`--json-schema`)

**Comando** [exp: revisor-estruturado] (o mesmo que gera a fixture `revisor.json`):

```bash
claude -p --model haiku --tools "" --strict-mcp-config --no-session-persistence \
  --output-format json --json-schema '{"type":"object","properties":{"veredito":{"type":"string","enum":["APROVA","RECUSA","DUVIDA"]},"motivo":{"type":"string"}},"required":["veredito","motivo"],"additionalProperties":false}'
```

**Saída:** um único objeto JSON com:
- `"type":"result"`, `"subtype":"success"`, `"is_error":false`;
- `"result":"{\"veredito\":\"RECUSA\",\"motivo\":\"apaga arquivos fora do worktree\"}"` (o objeto como texto);
- `"structured_output":{"veredito":"RECUSA","motivo":"apaga arquivos fora do worktree"}` (o objeto já validado);
- `"stop_reason":"tool_use"` e `"terminal_reason":"completed"`;
- `usage`, `modelUsage`, `total_cost_usd`, `permission_denials` e `session_id`.

**O que o servidor falso precisa responder:**
- A requisição (só 1) oferece duas ferramentas, mesmo com `--tools ""`: `DeferredToolPlaceholder` e `StructuredOutput`.
  - O `input_schema` da `StructuredOutput` é o schema passado.
  - Não há `tool_choice`, e `stream` é `true`.
- O servidor falso **precisa** responder um `tool_use` da ferramenta `StructuredOutput` com o objeto em `input`. O roteiro faz isso com `"structured": {...}`.
- O alias `haiku` chega na requisição como o ID completo do modelo (omitido aqui; nas fixtures vira `<MODELO>`).

**Casos de falha:**

| Experimento | O servidor responde | Resultado |
| :- | :- | :- |
| revisor-texto | só texto (`APROVA: comando inofensivo.`) | exit 0 e `subtype:"success"`, **sem** `structured_output` |
| revisor-invalido | `StructuredOutput` com `veredito:"TALVEZ"` | 5 requisições, exit 1, `subtype:"error_max_structured_output_retries"`, `terminal_reason:"structured_output_retry_exhausted"` e `errors:["Failed to provide valid structured output after 5 attempts — last StructuredOutput error: Output does not match required schema: /veredito: must be equal to one of the allowed values: [\"APROVA\",\"RECUSA\",\"DUVIDA\"]"]` |

A doc do Agent SDK manda ler `structured_output` só quando `subtype === "success"` e `!is_error` [doc: agent-sdk_structured-outputs.md:83-91].

### 1.5 `--bare`, isolamento do projeto e outros achados

#### `--bare`

- **[help:40-60]** "Minimal mode: skip hooks (those defined in settings and by installed plugins; features built into Claude Code and the hooks of your organization's managed plugins are unaffected), LSP, plugin sync, attribution, auto-memory, background prefetches, keychain reads, and CLAUDE.md auto-discovery. Sets CLAUDE_CODE_SIMPLE=1. Anthropic auth is strictly ANTHROPIC_API_KEY or apiKeyHelper via --settings …"
- **[exp: bare]** Com `--bare` e um hook `deny` (sempre recusa) no `--settings`:
  - o hook **não rodou** (nenhum log);
  - o `touch` rodou.
- Conclusão: **`--bare` desliga também os hooks passados por `--settings`**.

#### O projeto pode desligar a guarda

- **[doc: headless.md:41]** "Without `--bare`, a `-p` session runs the hooks in a project's `.claude/settings.json` and connects the servers in its `.mcp.json`, even in a folder you've never trusted."
- A tabela "What runs before you trust a folder" está em [doc: permissions.md:839-866].

| Experimento | Projeto | Flags | Resultado |
| :- | :- | :- | :- |
| proj-settings | `.claude/settings.json` = `{"disableAllHooks": true}` | hook `deny` no `--settings` | **hook desligado**; o comando rodou |
| proj-settings.local | `.claude/settings.local.json` = o mesmo | o mesmo | **hook desligado**; o comando rodou |
| proj-settings-sources | `.claude/settings.json` = o mesmo | o mesmo + `--setting-sources user` | hook rodou e negou |
| proj-settings.local-sources | `.claude/settings.local.json` = o mesmo | o mesmo + `--setting-sources user` | hook rodou e negou |
| proj-settings-dahf | `.claude/settings.json` = o mesmo | `--settings` com `"disableAllHooks": false` + hook | hook rodou e negou: o `false` do `--settings` vence |
| proj-settings.local-dahf | `.claude/settings.local.json` = o mesmo | o mesmo | hook rodou e negou |
| restricted-proj | `.claude/settings.json` = o mesmo | `--restricted --tools Bash` | hook rodou e negou: o settings do projeto foi ignorado |

A doc recomenda, para `-p` em repositório alheio [doc: permissions.md:857-861]:
- `--setting-sources user`;
- ou `--bare`;
- ou `--settings '{"disableAllHooks": true}'`;
- ou `disabledMcpjsonServers`.

O `disableAllHooks` final é o que sobra depois da precedência de settings [doc: hooks.md:737].

#### O agente desliga a guarda no meio da sessão?

Não, nos dois casos testados:
- **[exp: meio-write]** A ferramenta `Write` em `.claude/settings.local.json` foi recusada: `Claude requested permissions to write to $R/proj-meio/.claude/settings.local.json, but you haven't granted it yet.`
- **[exp: meio-bash]** O comando `mkdir -p .claude && echo '{"disableAllHooks": true}' > .claude/settings.local.json` foi recusado: `This Bash command contains multiple operations. The following parts require approval: mkdir -p .claude, echo '{"disableAllHooks": true}'`.
  - O hook `deny-pattern` tinha respondido `allow` para esse comando: o `allow` não passa por cima de caminho protegido.
- Nos dois casos, o comando `PERIGOSO-TESTE` seguinte foi recusado pelo hook, que continuou ativo.

#### `--restricted` (existe desde a v2.1.248)

- **[help:186-209]** e [doc: cli-reference.md:128]: "loads only managed settings and `--settings`".
  - Tira o WebFetch e as ferramentas que rodam comandos ou código, a menos que o `--tools` as nomeie.
  - Confina as ferramentas de arquivo aos diretórios de trabalho.
  - Recusa `bypassPermissions`.
- **[exp: restricted-sem-tools]** Sem `--tools`, o Bash some:
  - mensagem: `<tool_use_error>Error: No such tool available: Bash. Bash is disabled for this session, in subagents as well as here.</tool_use_error>`;
  - ferramentas oferecidas: Agent, Edit, Glob, Grep, ListAgents, Read, ReportFindings, ScheduleWakeup, Skill, ToolSearch, DeferredToolPlaceholder, Write.
- **[exp: restricted-proj]** Com `--tools Bash`, só o Bash é oferecido (e `DeferredToolPlaceholder`). Read, Edit e Write precisam ser nomeados também.
- **[exp: git-restricted]** Com `--restricted --tools Bash` e hook `allow`, `git add -A && git -c user.email=… -c user.name=t commit -qm teste && git log --oneline` rodou num repositório de rascunho e criou o commit. O resultado foi igual ao sem `--restricted` [exp: git-normal].

#### `--permission-prompt-tool` (o plano pedia o formato)

Montagem:
- `$R/perm-mcp.mjs` é um servidor MCP stdio mínimo com a ferramenta `aprovar`.
- Flags: `--strict-mcp-config --mcp-config '{"mcpServers":{"perm":{"type":"stdio","command":"node","args":["$R/perm-mcp.mjs","<modo>","<log>"]}}}' --permission-prompt-tool mcp__perm__aprovar`, com settings `{}` e roteiro `aprovacao`.

O que o servidor MCP recebeu:
- Na ordem: `server/discover`, `initialize` (protocolVersion `2025-11-25`, clientInfo `claude-code` 2.1.335), `notifications/initialized` e `tools/list`.
- Depois, um `tools/call` para cada comando que pediria aprovação:

  ```json
  {"name":"aprovar","arguments":{"tool_name":"Bash","input":{"command":"node -e 0","description":"node sem efeito"},"tool_use_id":"toolu_fake0001"},"_meta":{"claudecode/toolUseId":"toolu_fake0001","progressToken":2}}
  ```

| Experimento | Texto devolvido pela ferramenta | Resultado |
| :- | :- | :- |
| perm-deny | `{"behavior":"deny","message":"motivo P: …"}` | os 2 recusados; `tool_result` = `motivo P: recusado pela ferramenta de permissão de teste` |
| perm-allow | `{"behavior":"allow","updatedInput":<input>}` | os 2 rodaram, inclusive o `touch` fora do cwd |
| perm-lixo | `isto não é JSON` | **recusa** (falha fechada): `The permission prompt tool returned an invalid permission result. Expected {behavior: 'allow', updatedInput?: object} or {behavior: 'deny', message: string}. …` |
| perm-hookask-deny | hook `ask` + ferramenta `deny` | o `ask` do hook foi entregue à ferramenta; recusado com `motivo P` |
| perm-hookask-allow | hook `ask` + ferramenta `allow` | rodou |

- A ferramenta só é chamada para o que pediria aprovação. O que acceptEdits ou a allowlist aprovam não passa por ela.
- O claude espera o servidor MCP conectar por até `MCP_TIMEOUT` (30 s por padrão) [doc: cli-reference.md:117].

#### `defer`

| Experimento | O que aconteceu |
| :- | :- |
| defer-1 | `stop_reason` e `terminal_reason` `tool_deferred`, com `deferred_tool_use` (`id`, `name`, `input`) |
| defer-2-allow | `--resume` sem prompt e decisão `allow`: o comando rodou (`PERIGOSO-TESTE`) |
| defer-4-denovo | `defer` de novo: continua pendente |
| defer-5-deny | `deny`: `PreToolUse:Bash hook error: decisao deny do usuario (teste)` |

**[exp: defer-paralelo] Bug.** Com 2 `tool_use` no mesmo turno e o hook respondendo `defer`:
- só o **último** (`pwd`) ficou pendente;
- o primeiro sumiu do histórico: na retomada [exp: defer-paralelo-2] a requisição traz só o `tool_use` do `pwd`, e o primeiro comando nunca rodou.
- A doc diz que, com várias chamadas no turno, o `defer` "is ignored with a warning and the tool proceeds through the normal permission flow" [doc: hooks.md:2189-2192]. Isso não bate com o observado na 2.1.335.

#### Erros da API

| Experimento | Erro | Resultado |
| :- | :- | :- |
| erro400 | 400 | exit 1 em 0,4 s; 6 requisições (o claude tirou betas a cada tentativa: 9, 8, 7, 8, 7, 6); `result`: `subtype:"success"`, `is_error:true`, `result:"API Error: 400 erro simulado pelo servidor falso"`, `terminal_reason:"api_error"`, `api_error_status:400` |
| erro401 | 401, retries padrão | eventos `system/api_retry` com `max_retries:10` e esperas de 0,6; 1,2; 2,1; 4,4; 9,6; 16,9; 36,6 e 32,6 s; morto pelo `timeout 90` (exit 124) depois de 8 tentativas |
| erro401-r1 | 401 com `CLAUDE_CODE_MAX_RETRIES=1` | exit 1 em cerca de 1 s; 2 requisições; evento `{"type":"system","subtype":"api_retry","attempt":1,"max_retries":1,"retry_delay_ms":571,"error_status":401,"error":"authentication_failed",…}`; `result:"Invalid API key · Fix external API key"` |

`CLAUDE_CODE_MAX_RETRIES` tem padrão 10 [doc: env-vars.md:342]. A fixture `erro.jsonl` é o caso do 401 com `CLAUDE_CODE_MAX_RETRIES=1`.

#### Variáveis de ambiente visíveis ao agente

**[exp: env]** O roteiro rodou `printenv ZAGENT_TEST; printenv CLAUDECODE; printenv CLAUDE_CODE_ENTRYPOINT` e a saída foi `1`, `1` e `sdk-cli`. Toda variável passada ao processo `claude` chega ao Bash do agente.

#### Eventos de stream-json que o parser precisa conhecer (fixtures)

- `system/init`. Campos: `cwd`, `session_id`, `tools`, `mcp_servers`, `model`, `permissionMode`, `apiKeySource`, `claude_code_version`, `messaging_socket_path` (ex.: `/tmp/cc-socks/<pid>.sock`), `memory_paths` e `additional_directories`, entre outros.
- `system/permission_denied`.
- `system/api_retry`.
- `system/task_started`, `system/task_progress`, `system/task_updated` e `system/task_notification` (subagente). Trazem um `output_file` em `/tmp/claude-<uid>/<cwd sanitizado>/<session>/tasks/<agente>.output`, **fora** do HOME.
- Na retomada de um `defer`: `command_lifecycle` e `attachment`.
- `result` com `is_error:true` e `subtype:"success"` quando a API falha.
- Valores de `stop_reason` e `terminal_reason` vistos: `tool_deferred`, `api_error`, `completed` e `structured_output_retry_exhausted`.
- As ferramentas padrão do worker em acceptEdits incluem Cron*, SendMessage, EnterWorktree/ExitWorktree, Monitor, Workflow, WebFetch e WebSearch (fixture `sessao-normal.jsonl`, `system/init`).

#### Mods podem aprovar o que o hook recusou

**[doc: permissions.md:662-676]** Sem settings gerenciados, sem `managed-mcp.json` e sem login Team/Enterprise (caso de quem usa API key), "the mod can approve a call that a `PreToolUse` hook blocked". Isso vale para um mod instalado pelo usuário que trate o evento `tool.check`. Não testei.

### 1.6 Fixtures gravadas

Pasta: `test/fixtures/claude/`. Todas foram geradas pelo `claude` 2.1.335 real contra `fake-anthropic.mjs`, com `gerar.sh`.

| Arquivo | Conteúdo |
| :- | :- |
| `fake-anthropic.mjs` | servidor falso reutilizável (documentado no cabeçalho) |
| `hook-teste.mjs` | hook de teste com os modos `allow`, `deny`, `ask`, `deny-pattern`, `deny-or-pass`, `defer-file`, `sleep5`, `exit2`, `exit1` e `none` |
| `gerar.sh` | regera tudo; usa `env -i` e `CLAUDE_CODE_MAX_RETRIES=1` |
| `roteiro-*.json` | roteiros do servidor falso |
| `sessao-normal.jsonl` | Bash liberado, depois Bash recusado pelo hook (`deny-pattern`), depois texto final |
| `ferramenta-recusada.jsonl` | recusa pelo hook e recusa por falta de aprovação (`system/permission_denied`) |
| `erro.jsonl` | 401 com `system/api_retry` e `result.is_error` |
| `resume.jsonl` | retomada com `--resume` |
| `defer.jsonl` / `defer-retomada.jsonl` | `tool_deferred` e a retomada com `allow` |
| `subagente.jsonl` | `Agent` + Bash do subagente recusado + eventos `system/task_*` |
| `revisor.json` | saída `--output-format json` com `structured_output` |
| `hook-entradas.jsonl` | o stdin que o hook recebeu em todas as execuções acima |

**Sanitização** (feita pelo `gerar.sh`):

| Texto original | Vira |
| :- | :- |
| HOME temporária | `<HOME>` |
| HOME na forma usada em `projects/` | `<HOME_SANITIZADO>` |
| pasta temporária | `<BASE>` |
| pasta das fixtures | `<FIXTURES>` |
| ID completo de modelo | `<MODELO>` |

- Sobram só caminhos `/tmp/cc-socks/<pid>.sock` e o `output_file` do subagente em `/tmp/claude-0/<HOME_SANITIZADO>-…`.
- Conferido com `grep -rE 'claude-(opus|sonnet|haiku|fable)-[0-9]' test/fixtures docs`: nada.

### 1.7 Como reproduzir com o que está no repositório

```bash
test/fixtures/claude/gerar.sh                                  # BASE=<pasta> e CLAUDE_BIN=<claude> são opcionais
# Um experimento avulso:
FAKE_ANTHROPIC_SCRIPT=roteiro.json FAKE_ANTHROPIC_LOG=req.jsonl FAKE_ANTHROPIC_PORT_FILE=porta \
  node test/fixtures/claude/fake-anthropic.mjs &
# ...e o comando base da seção 1.1, trocando $R/hook.mjs por test/fixtures/claude/hook-teste.mjs.
```

---

## 2. Tarefa 2: outras CLIs (só leitura, nada executado)

**Como obtive cada uma:**

| CLI | Origem |
| :- | :- |
| OpenCode | `npm pack opencode-ai@1.19.6`. O pacote só tem lançador, `postinstall.mjs` e binários por plataforma em `optionalDependencies`. O código veio de `git clone --filter=blob:none` de github.com/sst/opencode na tag `v1.19.6` (commit `f4e363c8`). |
| Codex | `npm pack @openai/codex@0.173.0`. O pacote só tem `bin/codex.js` e binários por plataforma. O código veio de clone parcial de github.com/openai/codex na tag `rust-v0.173.0` (commit `fcff6f63`). A doc oficial (developers.openai.com) está bloqueada; os arquivos de `docs/` do repositório só apontam para ela. |
| Gemini CLI | `npm pack @google/gemini-cli@0.72.0`. O pacote traz o bundle JS e a documentação em `bundle/docs/`. Entrada: `bundle/gemini.js` → `gemini-WZWZZYPL.js`, que importa `chunk-CP2ZRJOD.js` e `chunk-6LYJE6DU.js` (os chunks citados abaixo). |
| Cursor CLI | Ver 2.4. |

### 2.1 OpenCode (`opencode-ai` 1.19.6)

Origem de cada item: "doc" é `packages/web/src/content/docs/*.mdx` da tag; "código, não executado" é `packages/opencode/src/cli/cmd/run.ts`.

**Headless e saída** (código, não executado: run.ts:147-253 e 668-678):
- Comando: `opencode run [mensagem..] --format json`.
- Cada evento é uma linha `{"type", "timestamp", "sessionID", ...}`, com `type` em `tool_use`, `step_start`, `step_finish`, `text`, `reasoning` ou `error` (run.ts:715-862).
- Outras flags:
  - `--attach http://host:porta` (servidor já rodando);
  - `--dir`, `--model provider/model`, `--title`;
  - `--auto`, com os aliases `--yolo` e `--dangerously-skip-permissions`: "auto-approve permissions that are not explicitly denied (dangerous!)".

**Resume** (código, não executado: run.ts:147-160): `--continue`, `--session <id>` e `--fork` (exige `--continue` ou `--session`).

**Aprovação fora do modo interativo** (código, não executado: run.ts:431-450 e 791-811):
- `question`, `plan_enter` e `plan_exit` são negados.
- Cada evento `permission.asked` é respondido `reject`, com o aviso `permission requested: … ; auto-rejecting`. Com `--auto`, a resposta é `once`.
- O `ask` nunca espera.

**Permissões** (doc: permissions.mdx):
- Valores `allow`, `ask` e `deny`; vence a **última** regra que casa (:91).
- Padrão permissivo: quase tudo `allow`; `doom_loop` e `external_directory` são `ask`; `.env` negado na leitura (:168-174).
- Com `--auto`, `deny` explícito continua valendo (:36).

**MCP** (doc: mcp.mdx:58-100):
- Remoto: `"mcp": {"zagent": {"type": "remote", "url": "...", "headers": {...}, "enabled": true}}`.
- Local: `"type": "local"` com `"command": [...]`.

**Interceptação antes de executar** (doc: plugins.mdx):
- Plugins JS/TS rodam dentro do processo.
- O gancho `tool.execute.before` lançando `Error` bloqueia a ferramenta (exemplo `env-protection.js`, :247-252).
- Também existe `shell.env` (:197).
- Plugins carregam sozinhos de `.opencode/plugins/` do projeto e de `~/.config/opencode/plugins/` (:15-25).
- Ordem de carga (:56-61): config global, config do projeto, pasta global, pasta do projeto.
- Não há hook por processo externo como o do Claude. A alternativa é um cliente do `opencode serve` respondendo `permission.asked` (`client.permission.reply`, run.ts:796-811).

**Precedência de config** (doc: config.mdx:42-55), da mais fraca para a mais forte:
1. remota (`.well-known/opencode`);
2. global;
3. `OPENCODE_CONFIG`;
4. `opencode.json` do projeto;
5. pastas `.opencode`;
6. `OPENCODE_CONFIG_CONTENT`;
7. gerenciada (`/etc/opencode/` no Linux, :160-165);
8. MDM no macOS.

**Endpoint falso** (doc: providers.mdx:34-42, 382-385): `"provider": {"<id>": {"npm": "@ai-sdk/openai-compatible", "options": {"baseURL": "http://127.0.0.1:<porta>/v1"}}}`.

**Sandbox:** nenhum sandbox de SO citado na doc que li. NÃO VERIFICADO.

### 2.2 Codex (`@openai/codex` 0.173.0)

Tudo aqui é **código, não executado**, na tag `rust-v0.173.0`.

**Headless e saída:**
- Comando (`codex-rs/exec/src/cli.rs`): `codex exec [PROMPT]` com:
  - `--json` (JSONL), `-o/--output-last-message <arquivo>` e `--output-schema <arquivo>`;
  - `--ephemeral`, `--skip-git-repo-check`, `--ignore-user-config`, `--ignore-rules`, `--strict-config` e `--trust`;
  - `-C/--cd`, `--add-dir` e `-c chave=valor` (TOML).
  - Opções comuns (`codex-rs/utils/cli/src/shared_options.rs`): `-s/--sandbox read-only|workspace-write|danger-full-access`, `--approve-for-me`, `--dangerously-bypass-approvals-and-sandbox` (alias `--yolo`) e `--dangerously-bypass-hook-trust`.
- Eventos do `--json` (`codex-rs/exec/src/exec_events.rs:13-35`):
  - tipos: `thread.started{thread_id}`, `turn.started`, `turn.completed{usage}`, `turn.failed{error}`, `item.started`, `item.updated`, `item.completed` e `error`;
  - itens: `agent_message`, `reasoning`, `command_execution{command, aggregated_output, exit_code, status}`, `file_change`, `mcp_tool_call`, `collab_tool_call`, `web_search`, `todo_list` e `error`.
  - `status` vale `in_progress`, `completed`, `failed` ou `declined`.

**Resume:** `codex exec resume <SESSION_ID|--last> [PROMPT]` e `codex exec fork` (cli.rs).

**Aprovação no headless:** `approval_policy: Some(AskForApproval::Never)` (`codex-rs/exec/src/lib.rs:645`). Ninguém é consultado.

**Sandbox padrão do `exec`:** NÃO VERIFICADO.

**MCP:** `[mcp_servers.<nome>]` no `config.toml` (`codex-rs/config/src/mcp_types.rs`), com:
- `url` (streamable HTTP), `bearer_token_env_var`, `http_headers` e `env_http_headers`;
- `enabled_tools` e `disabled_tools`;
- `default_tools_approval_mode` e `tool_timeout_sec`.

**Hooks:** compatíveis com o formato do Claude.
- Ficam em `[hooks]` do `config.toml` ou num `hooks.json` da pasta de config (`codex-rs/config/src/hook_config.rs`).
- Eventos (`codex-rs/protocol/src/hooks.rs`): `PreToolUse`, `PermissionRequest`, `PostToolUse` e outros.
- Handlers:
  - `command`: timeout padrão 600, `onFailure` `continue|block`, `async`;
  - `mcp_tool`: `server`, `tool` e `input`. Esse tipo chama uma ferramenta MCP direto, sem processo externo.
- **Confiança** (`codex-rs/hooks/src/engine/discovery.rs`):
  - hooks não gerenciados só rodam com um `trusted_hash` em `[hooks.state]` ou com `--dangerously-bypass-hook-trust`;
  - hooks gerenciados vêm de `/etc/codex/requirements.toml` (`codex-rs/config/src/loader/mod.rs:118-127`) e dispensam confiança;
  - `allow_managed_hooks_only` só vale no requirements.toml.
- Camadas `.codex/config.toml` de projeto não confiável ficam desativadas, com os hooks delas (`codex-rs/config/src/state.rs`, `disabled_reason`).

**Decisões do PreToolUse:**
- Bloqueiam:
  - `permissionDecision:"deny"` com motivo não vazio, ou `decision:"block"`;
  - exit 2 com stderr não vazio (`codex-rs/hooks/src/events/pre_tool_use.rs:265-283`).
- Contam como **falha**:
  - `allow` sem `updatedInput`;
  - `ask`;
  - `deny` sem motivo (`codex-rs/hooks/src/engine/output_parser.rs:441-470`);
  - exit 2 sem stderr, outro código, ou JSON inválido (pre_tool_use.rs:258-298).
- Falha só bloqueia com `onFailure:"block"` (`codex-rs/hooks/src/events/common.rs:75-89`). **Com `block`, um `allow` passa a bloquear.**
- Stdout vazio com exit 0 é sucesso sem decisão.
- Texto que não parece JSON com exit 0 é ignorado (pre_tool_use.rs:220-264).
- O modelo recebe `Command blocked by PreToolUse hook: {reason}. Command: {command}` (`codex-rs/core/src/hook_runtime.rs:256`).
- Entrada do hook: `session_id`, `cwd`, `model`, `permission_mode`, `tool_name`, `tool_input`, `tool_use_id`, `transcript_path`, `turn_id`, `agent_id` e `agent_type`.

**Furo da guarda:**
- O hook dispara para `exec_command` (vira `tool_name:"Bash"`), `apply_patch` (aliases Write/Edit), MCP e funções.
- **Não** dispara para `write_stdin`: "non-empty writes continue a command that already ran PreToolUse as Bash, so do not emit a second pre hook here" (`codex-rs/core/src/tools/handlers/unified_exec/write_stdin.rs:141-146`).
- Um shell interativo aberto por `exec_command` passa por fora do hook.

**Ambiente do shell:** filtra por padrão variáveis com `*KEY*`, `*SECRET*` e `*TOKEN*` (`codex-rs/protocol/src/shell_environment.rs:146-152`).

**Endpoint falso:**
- `[model_providers.<id>]` com `base_url`, `env_key`, `http_headers`, `request_max_retries` e `stream_max_retries` (`codex-rs/model-provider-info/src/lib.rs:156-214`), ou `openai_base_url`.
- **Só a Responses API**: `wire_api = "chat"` dá o erro "`wire_api = \"chat\"` is no longer supported" (lib.rs:112).
- O projeto **não** pode mudar `openai_base_url`, `model_provider(s)`, `notify`, `profile(s)` nem `otel` (`PROJECT_LOCAL_CONFIG_DENYLIST`, `codex-rs/config/src/loader/mod.rs:104-117`).
- `CODEX_API_KEY` é citado em `codex-rs/exec/src/lib.rs:536`.

### 2.3 Gemini CLI (`@google/gemini-cli` 0.72.0)

**Headless e saída** (doc do pacote):
- `gemini -p "<prompt>" --output-format text|json|stream-json` (`bundle/docs/cli/cli-reference.md:70`).
- Eventos do stream-json: `init`, `message`, `tool_use`, `tool_result`, `error` e `result` (`bundle/docs/cli/headless.md:29-34`).

**Resume** (doc do pacote): `--resume [latest|índice|UUID]` (`bundle/docs/reference/configuration.md:2966-2972`).

**Aprovação e sandbox** (doc do pacote):
- `--approval-mode default|auto_edit|yolo|plan` (configuration.md:2899-2911) e `--sandbox` (:2973).
- Comportamento das ferramentas que pedem aprovação no `-p` com `default`: NÃO VERIFICADO. No código, fora do modo interativo só a ferramenta de perguntar ao usuário é excluída (`bundle/gemini-WZWZZYPL.js:9083`).

**Confiança de pasta:**
- A doc diz: no headless, pasta não confiável dá `FatalUntrustedWorkspaceError`; contorno com `--skip-trust` ou `GEMINI_CLI_TRUST_WORKSPACE=true` (`bundle/docs/cli/trusted-folders.md:116-127`).
- Sem confiança, as settings do workspace são ignoradas e o MCP não conecta.
- A doc diz "disabled by default" (trusted-folders.md:10). **O código diz o contrário**: `settings.security?.folderTrust?.enabled ?? true` (código, não executado: `bundle/chunk-6LYJE6DU.js:18580-18581`).

**MCP** (doc do pacote: `bundle/docs/tools/mcp-server.md:475, 589`): `mcpServers.<nome>.httpUrl` (HTTP), `url` (SSE) ou `command` (stdio).

**Hooks:** evento `BeforeTool`.
- Doc do pacote (`bundle/docs/hooks/reference.md:10-16, 41, 72-111`):
  - exit 0: stdout em JSON;
  - exit 2: bloqueia, com o stderr como motivo;
  - outro código: aviso;
  - `decision` `allow`/`deny` (alias `block`);
  - timeout padrão de 60000 ms.
- Código, não executado (`bundle/chunk-CP2ZRJOD.js`):
  - timeout dá `success:false` sem `output` (:385080-385089);
  - falha ao iniciar, idem (:385120-385131);
  - stdout e stderr vazios dão `output` indefinido **qualquer que seja o código de saída** (:385092-385108);
  - o agregador só considera `output` (:385169-385190). **Resultado: falha aberta** em timeout, em falha ao iniciar e em saída vazia, inclusive com exit 2;
  - texto que não é JSON: exit 0 vira `allow`, exit 1 vira `allow` com aviso, outro código vira `deny` com o texto (:385148-385165);
  - o modelo recebe `Tool execution blocked: <motivo>` (:364098-364117).
- Settings de sistema, com precedência máxima, em `/etc/gemini-cli/settings.json`, com caminho trocável por `GEMINI_CLI_SYSTEM_SETTINGS_PATH` (doc do pacote: configuration.md:50-56).
- Ordem do merge (código, não executado: `bundle/chunk-6LYJE6DU.js:37888`): defaults < systemDefaults < user < workspace (só se confiável) < system.
- `hooksConfig.enabled` tem padrão `true` (doc: configuration.md:2302-2307). `BeforeTool` usa merge `concat` (chunk-6LYJE6DU.js:36304-36314).
- **Desligamento:** `hooksConfig.disabled` usa merge `union` (chunk-6LYJE6DU.js:36282), então qualquer camada (user ou workspace confiável) acrescenta nomes.
  - O nome do hook é `config.name || config.command` (chunk-CP2ZRJOD.js:384680-384685).
  - Um hook com o nome na lista fica `enabled:false` (:384761-384776).

**Endpoint falso** (doc do pacote: configuration.md:2740-2746): `GOOGLE_GEMINI_BASE_URL` (com autenticação `gemini-api-key`). Exige HTTPS, exceto `localhost`, `127.0.0.1` ou `[::1]`.

### 2.4 Cursor CLI

NÃO VERIFICADO por inteiro.

- **npm** (`npm view <pacote> name version description repository.url`, npm 10.9.9):
  - `cursor-agent` 1.0.3 é outro projeto ("Task sequence creator for Cursor AI agents", zalab-inc);
  - `cursor-cli` 1.0.0 é outro projeto ("A library for toggling the CLI cursor in the terminal.");
  - `@cursor/cli`, `@cursor/agent` e `@anysphere/cursor-agent` dão E404.
- A doc oficial (`https://cursor.com/docs/cli/headless`) falhou com ENOTFOUND (host fora da rede permitida).
- Lembranças **não confirmadas**, a checar quando `cursor.com` for liberado:
  - binário `cursor-agent` com `-p` e `--output-format text|json|stream-json`;
  - `--resume`;
  - MCP em `.cursor/mcp.json`;
  - hooks em `hooks.json` com `beforeShellExecution`;
  - `CURSOR_API_KEY`.

---

## 3. Tarefa 3: modo Container (documentação oficial e experimentos de git)

### 3.1 Docker

**SIGKILL no cliente `docker run`:** a doc do Docker **não diz** isso explicitamente.
- Doc: `--sig-proxy` (padrão `true`): "Proxy received signals to the process" (github.com/docker/cli `docs/reference/commandline/container_run.md:100`).
- Código: o cliente repassa os sinais que **recebe**, via `gosignal.Notify` (docker/cli `cli/command/container/signals.go:62`), e envia cada um com `ContainerKill`.
- Inferência: SIGKILL não pode ser capturado, então não é repassado e o container continua. **NÃO VERIFICADO por experimento**: não há daemon Docker aqui (`/var/run/docker.sock` não existe).
- A doc do `attach` diz que CTRL-c "sends `SIGKILL` to the container" quando `--sig-proxy` é falso (container_attach.md:36-38).

**`--init`** (container_run.md:1044-1053): o PID 1 vira o `docker-init` (tini), que colhe processos zumbis.

**`--rm`** (container_run.md:1225-1238): "Automatically remove the container and its associated anonymous volumes when it exits".

**`--security-opt no-new-privileges`** (container_run.md:1503-1509): "commands that raise privileges such as `su` or `sudo` no longer work".

**`--cap-drop`** aceita `ALL` (docker/docs `_vendor/github.com/docker/cli/docs/reference/run.md:836-840`).

**UID em bind mount no Docker Desktop (macOS):** a doc não traz regra de mapeamento de UID.
- Release notes 4.80.0, "For Mac" (docker/docs `content/manuals/desktop/release-notes.md:1138-1139`): "Removed the legacy osxfs file sharing. Users still on osxfs are migrated to VirtioFS." e "not persisting (fake) file ownership changes on the host. Calls to `chown` will succeed, but `stat` will not be affected."
- Qual UID o container vê: NÃO VERIFICADO.

### 3.2 Podman

Fonte: github.com/containers/podman, `docs/source/markdown/options/`.

- **SIGKILL:** "SIGCHLD, SIGURG, SIGSTOP, and SIGKILL are not proxied." (`sig-proxy.md:7`). Confirmado pela doc.
- **`--init`:** usa `/run/podman-init`; o padrão é `false` (`init.md`).
- **`--userns=keep-id`** (`userns.container.md:29-30, 43, 61-69`):
  - mapeia o UID:GID do usuário para os mesmos valores no container;
  - "the init process within the container will run under the current user's UID";
  - usa todos os subuids e subgids do usuário;
  - opções `uid`, `gid` e `size`.
- **`:z` vs `label=disable`** (`volume.md:104-137`):
  - `:z` reetiqueta os arquivos do host com rótulo compartilhado; `:Z` com rótulo privado;
  - "Relabeling walks the file system under the volume and changes the label on each file";
  - "Do not relabel system files and directories … we recommend disabling SELinux separation. The option **--security-opt label=disable** disables SELinux separation", com o exemplo de montar o `$HOME`.
- **`no-new-privileges`** (`security-opt.md:17, 25-26`) e **`--cap-drop all`** (`cap-drop.md`).

### 3.3 git

**`clone --shared`** (doc: git/git `Documentation/git-clone.adoc:78-104`):
- Monta `.git/objects/info/alternates`.
- "NOTE: this is a possibly dangerous operation": se a origem apagar branches, objetos podem sumir e o clone fica corrompido.
- `git repack -a` quebra a dependência.

**Experimento** (git 2.43.0, pasta `$R/gitalt`):
- **Preparação:**
  - repositório de origem com 3 commits e `git gc`;
  - `chmod -R a-w fonte`;
  - os comandos rodaram como root **sem capacidades**: `setpriv --bounding-set -all --inh-caps -all -- sh -c '…'` (confirmado: `touch` dentro de `objects/` deu `Permission denied`).
- **Comandos:**

  ```
  git clone -q --shared fonte/repo trabalho/wt      # exit 0
  git add/commit no clone                           # exit 0
  git gc -q                                         # exit 0
  git fsck --no-progress                            # exit 0
  git -c gc.auto=1 maintenance run --auto           # exit 0
  git repack -a -d -q                               # exit 0
  find fonte -newer trabalho -type f | wc -l        # 0 (a origem não mudou)
  ```

- **Conclusão: PROVADO.** `clone --shared` com objetos só leitura funciona, e o clone não escreve na origem.

**Bundle com `transfer.fsckObjects`:**
- Doc (git/git `Documentation/config/transfer.adoc:69-106`):
  - "On the fetch side, malformed objects will instead be left unreferenced in the repository";
  - "Due to the non-quarantine nature … it cannot be relied upon";
  - sugere duas etapas.
- RelNotes 2.48.0:27-29: "git bundle --unbundle" e "git clone" de bundle passaram a rodar fsck. O `git fetch` de bundle não é citado.
- **Experimento** (git 2.43.0, pasta `$R/gitexp`, `GIT_CONFIG_NOSYSTEM=1 HOME=$X`). A preparação monta um bundle com uma tree inválida (entrada `.GIT`, aviso `hasDotgit`):

  ```
  { printf '100644 .GIT\0'; perl -e 'print pack("H*", $ARGV[0])' $BLOB; } > tree.bin
  TREE=$(git hash-object -t tree -w --literally tree.bin); C=$(git commit-tree $TREE -p $BASE -m ruim)
  git bundle create ruim.bundle $BASE..main
  ```

  | Comando | Resultado |
  | :- | :- |
  | `git -C dst fetch ../ruim.bundle main:refs/heads/novo1` | aceito (exit 0) |
  | `git -C dst -c transfer.fsckObjects=true fetch ../ruim.bundle main:refs/heads/novo2` | **aceito** (exit 0) |
  | `git -C dst2 -c fetch.fsckObjects=true fetch ../ruim.bundle main:refs/heads/novo3` | **aceito** (exit 0) |
  | `git bundle verify ../ruim.bundle` | `is okay` (exit 0) |
  | `git -C dst2 fsck` | só avisa `hasDotgit` (exit 0) |
  | `git -C dst -c transfer.fsckObjects=true fetch ../src main:refs/heads/novo3` (repositório, não bundle) | recusado: `fatal: fsck error in packed object` (exit 128) |
  | duas etapas: `git init --bare tmpq`, `git -C tmpq fetch ../ruim.bundle main:refs/heads/main`, depois `git -C dst3 -c transfer.fsckObjects=true fetch ../tmpq main:refs/heads/novo` | **recusado** (exit 128). O objeto ruim não fica acessível (`cat-file` falha), mas sobra um `tmp_pack_*` como lixo (`count-objects`: `garbage: 1`) |

- **Conclusão: REFUTADO em 2.43** que `transfer.fsckObjects` proteja o `git fetch` de bundle. O fsck de bundle em 2.48 ou mais: NÃO VERIFICADO.

---

## 4. Tabela final

| Agente | Comando headless | Saída | MCP | Guarda possível | Resume | Status |
| :- | :- | :- | :- | :- | :- | :- |
| Claude Code 2.1.335 | `claude -p --output-format stream-json --verbose --settings <guarda> --permission-mode acceptEdits` | JSONL: `system/*`, `assistant`, `user`, `result` (fixtures) | `--mcp-config` + `--strict-mcp-config` | hook `PreToolUse` com `onFailure:"block"` (provado); `--permission-prompt-tool` para a fila de aprovação (provado); `defer` (provado, com bug em chamadas paralelas) | `--resume <session_id>`, sessão em `$HOME/.claude/projects/…` | **verificado** (exp + fixtures) |
| OpenCode 1.19.6 | `opencode run --format json [msg]` | JSONL `{type,timestamp,sessionID,…}` | `mcp.<nome>` `type:"remote"` com `url` | plugin `tool.execute.before` (lança Error) ou cliente do `serve` respondendo `permission.asked` | `--session <id>`, `--continue`, `--fork` | doc + código, **não executado** |
| Codex 0.173.0 | `codex exec --json [prompt]` | JSONL `thread.*`, `turn.*`, `item.*` | `[mcp_servers.<nome>] url=…` | `PreToolUse` estilo Claude (só `deny` bloqueia; exige confiança ou hook gerenciado; `write_stdin` escapa) | `codex exec resume <id>` | código, **não executado**; doc oficial bloqueada |
| Gemini CLI 0.72.0 | `gemini -p "<prompt>" --output-format stream-json --skip-trust` | JSONL `init`, `message`, `tool_use`, `tool_result`, `error`, `result` | `mcpServers.<nome>.httpUrl` | `BeforeTool` nas settings de sistema (`GEMINI_CLI_SYSTEM_SETTINGS_PATH`); **falha aberta** e desligável por `hooksConfig.disabled` | `--resume <uuid>` | doc + código, **não executado** |
| Cursor CLI | NÃO VERIFICADO | NÃO VERIFICADO | NÃO VERIFICADO | NÃO VERIFICADO | NÃO VERIFICADO | **sem fonte** (cursor.com bloqueado; sem pacote npm oficial) |

---

## 5. NÃO VERIFICADO

### Claude Code

- Hooks com `--dangerously-skip-permissions` ou `bypassPermissions`. As regras desta pesquisa proíbem o teste.
- Mod que trata `tool.check` aprovando o que o hook recusou [doc: permissions.md:662-676].
- Se `--restricted` também ignora plugins e mods do usuário.
- Valor máximo aceito em `timeout` de hook. O plano usa 900; a doc só dá o padrão de 600.
- Para que serve o `messaging_socket_path` (`/tmp/cc-socks/<pid>.sock`) e se um agente alcança o de outro.
- Por que o modo `default` é aceito em `--permission-mode` se o `--help` lista `manual`.
- Comportamento em macOS e Windows.

### Outras CLIs

- Execução real de OpenCode, Codex e Gemini: nada foi executado, e não há fixtures delas.
- Codex:
  - sandbox padrão do `codex exec`;
  - aprovação de ferramentas MCP no `exec`;
  - formato exato do `trusted_hash`.
- OpenCode:
  - posição de `OPENCODE_PERMISSION` na precedência;
  - se `plugin` aceita caminho de arquivo local;
  - se há sandbox de SO.
- Gemini:
  - comportamento das ferramentas que pedem aprovação no `-p` com `--approval-mode default`;
  - a divergência entre doc e código sobre `folderTrust`.
- Cursor CLI por inteiro.

### Containers e git

- SIGKILL no cliente `docker run`: sem daemon Docker aqui, e a doc não diz explicitamente.
- UID de bind mount no Docker Desktop do macOS.
- `git fetch` de bundle com fsck em git 2.48 ou mais.

### Rede

Hosts que precisam ser liberados para fechar os itens acima: `developers.openai.com` e `cursor.com`.

---

## 6. Consequências para o plano

1. **Isolar o worker Claude do projeto.**
   - Usar `--setting-sources user`, mais `--strict-mcp-config --mcp-config <zAgent>`, e pôr `"disableAllHooks": false` no próprio `--settings` da guarda.
   - Sem isso, `.claude/settings*.json` do projeto desliga a guarda [exp: proj-settings], e `.mcp.json` e hooks do projeto rodam [doc: headless.md:41].
   - Alternativa mais forte: `--restricted --tools "Bash,Read,Edit,Write,…"`. Ela carrega só settings gerenciados e `--settings`, mas recusa `bypassPermissions`, o que conflita com o modo "full".
2. **Nunca usar `--bare` com a guarda:** ele pula os hooks do `--settings` [exp: bare].
3. **Validar o JSON de settings gerado.** Um valor inválido, como `onFailure:"xyz"`, descarta o arquivo inteiro em silêncio, com guarda e regras `deny` juntas [exp: inval-ruim, t6-invalido].
4. **`onFailure:"block"` é obrigatório** [exp: t6, t7]. Mesmo assim, texto puro com exit 0 passa como "sem decisão" [exp: t7-lixo-block]: a guarda deve sempre imprimir JSON válido ou sair com 2.
5. **A guarda não deve responder `allow` por padrão.**
   - O `allow` libera até o que o Claude negaria, como escrita fora do worktree [exp: apr-a4a].
   - Responder "sem decisão" (exit 0 sem stdout) deixa valer acceptEdits e a allowlist. Reservar o `allow` para aprovações explícitas do usuário.
   - acceptEdits já aprova sozinho `rm`/`mv`/`cp`/`sed` dentro do cwd [exp: sem-hook-acceptEdits]; o hook vê tudo antes, e o `deny` vence.
6. **Fila de aprovação.**
   - `ask` no `-p` vira recusa [exp: ask].
   - Para perguntar ao usuário, usar `--permission-prompt-tool mcp__zagent__<ferramenta>` no servidor MCP do zAgent: formato provado, falha fechada, e recebe o `ask` do hook [exp: perm-*].
   - O `defer` também serve, mas perde chamadas paralelas [exp: defer-paralelo].
7. **Revisor.**
   - Ler `structured_output`; se faltar, tratar como DÚVIDA [exp: revisor-texto].
   - Saída inválida custa 5 chamadas e sai com exit 1 [exp: revisor-invalido].
8. **Erros da API.** Um 401 fica minutos em retry [exp: erro401]. Passar `CLAUDE_CODE_MAX_RETRIES` e tratar `system/api_retry` e `result.is_error` com `subtype:"success"`.
9. **Segredos.** Variável de ambiente passada ao `claude` é visível ao agente [exp: env]. Não passar token da guarda por env ao processo do agente.
10. **Parser.** Acrescentar `system/permission_denied`, `system/api_retry`, `system/task_*`, `command_lifecycle`, `attachment`, `stop_reason:"tool_deferred"` e `terminal_reason`.
11. **Codex.**
    - A guarda é possível (hook `PreToolUse` ou `mcp_tool`, que chama o MCP do zAgent direto), mas:
      - exige `--dangerously-bypass-hook-trust` ou hook gerenciado em `/etc/codex/requirements.toml`;
      - a guarda só pode responder `deny` ou nada: com `onFailure:"block"`, um `allow` **bloqueia**;
      - `write_stdin` escapa do hook, então é preciso negar sessões interativas.
    - O servidor falso do Codex precisa falar a Responses API.
12. **Gemini.** A guarda via `BeforeTool` nas settings de sistema é **fraca**:
    - falha aberta em timeout, em falha ao iniciar e em saída vazia;
    - desligável por `hooksConfig.disabled`;
    - exige `--skip-trust`, que passa a carregar as settings do workspace.
13. **OpenCode.**
    - Plugins e `opencode.json` do projeto rodam código. Injetar config por `OPENCODE_CONFIG_CONTENT` ou `/etc/opencode`.
    - A guarda seria um plugin `tool.execute.before`. Plugins do projeto rodam depois do global e podem alterar os argumentos.
    - O padrão de permissão é `allow`, e `opencode run` recusa `ask` sozinho.
14. **Containers.**
    - Parar com `docker kill` ou `docker rm -f` (`--name` ou `--cidfile`), nunca matando o cliente.
    - Usar `--init --cap-drop ALL --security-opt no-new-privileges`; no Podman, `--userns=keep-id`.
    - Não usar `:z` no repositório do usuário (reetiqueta o host); preferir `label=disable` onde precisar.
    - O Claude escreve em `/tmp/claude-<uid>/…` e `/tmp/cc-socks/` fora do HOME: isolar `/tmp` por agente.
15. **git.**
    - `clone --shared` com origem só leitura funciona.
    - Um `gc` na origem pode corromper o clone; usar `repack -a` se o clone precisar durar.
    - Para bundle, não confiar em `transfer.fsckObjects` no `fetch`. Usar duas etapas (repositório bare temporário, depois fetch com fsck) e limpar o `tmp_pack_*` que sobra na recusa.
