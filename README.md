# zAgent

App desktop com um **Claude Code principal** já aberto. Quando você pede para usar vários agentes
("use 3 agentes: um na API, um no front, um nos testes"), cada agente abre num **card ao lado**,
onde dá para acompanhar tudo ao vivo: comandos, arquivos editados, erros, bloqueios, custo e resultado.

```
┌──────────────────────────────┬──────────────────────────────┐
│ Claude Code (principal)      │ ● api        rodando  1m12s  │
│                              │   Bash  npm test             │
│ > use 2 agentes para...      │   Edit  src/routes/users.ts  │
│                              ├──────────────────────────────┤
│                              │ ● front      concluído       │
│                              │   1 file changed, 6 ins(+)   │
└──────────────────────────────┴──────────────────────────────┘
```

## Duas versões

- **Desktop** (Electron): `npm start`
- **CLI** (terminal, via tmux): `zagent`, com o Claude à esquerda e o monitor de agentes à direita

Os dois usam o mesmo orquestrador, o mesmo servidor MCP e as mesmas regras de segurança.

## Como funciona

1. O terminal da esquerda é o `claude` normal, num PTY real. Ele roda com um servidor MCP local do
   zAgent (`spawn_agents`, `wait_agents`, `agent_status`, `agent_log`, `message_agent`, `stop_agent`)
   e com uma instrução para usar essas ferramentas em vez dos subagentes internos, que ficam invisíveis.
2. Cada agente paralelo é um processo `claude -p --output-format stream-json` separado. O zAgent lê
   esse stream e desenha o card.
3. **Cada agente roda num `git worktree` com branch própria** (`zagent/<nome>-<id>`, em `.zagent/worktrees/`).
   Os agentes não pisam uns nos outros, e a sua `main` só muda quando você fizer merge.
4. Quando terminam, o Claude principal recebe o resumo de cada um (resultado, diff, commits) e
   **pergunta antes de fazer merge**.

## Coordenação entre agentes

Peça em linguagem normal, por exemplo: *"um agente cria a API; depois dele, outro faz o front; em paralelo, outro escreve a documentação; no fim junte e revise"*. O agente principal usa três recursos:

- **Etapas com dependência:** um agente pode esperar outros (`after`). Enquanto espera, o card mostra **ESPERANDO**. Quando as etapas anteriores terminam, o zAgent junta as branches delas no worktree dele, e ele começa já com aquele código e com o resultado delas na tarefa. Se uma etapa falhar, quem depende dela é **pulado**. Dependência circular ou inexistente é recusada logo no pedido.
- **Quadro de mensagens:** cada agente tem um endpoint MCP só dele, com o próprio token. Por ele, o agente lê e publica avisos (`board_read` / `board_post`), por exemplo "mudei a rota para /v2/users". As mensagens aparecem nos cards (`msg`). O agente principal também pode mandar aviso para um agente que está rodando. Os agentes leem o quadro quando decidem ler (são instruídos a ler no começo e no fim); ele não interrompe ninguém.
- **Juntar + verificar** (`integrate_agents`, ou a tecla `i` no monitor): junta as branches concluídas numa branch nova `zagent/integracao-…`. Branch com conflito fica de fora e é listada, em vez de sobrescrever trabalho. Depois abre um agente **revisor** nessa branch, que roda build e testes e corrige só problemas de integração. A `main` nunca é tocada: o merge final é seu.
- O zAgent commita sozinho o que um agente deixou sem commit, para que a branch dele carregue todo o trabalho.

## Rodar

Requisitos: Node 20+, git e o [Claude Code](https://code.claude.com) instalado e logado (`claude` no PATH).

```bash
npm install
npm start
```

Na primeira vez, o `claude` pode mostrar as telas de boas-vindas e de "confiar nesta pasta". Elas
aparecem no terminal da esquerda, normalmente.

- **Windows/macOS:** o `node-pty` já vem pré-compilado.
- **Linux:** o `npm install` compila o `node-pty` (precisa de `make`, `g++` e `python3`).

### CLI

```bash
npm install
npm run build
npm link            # deixa o comando `zagent` disponível no terminal
cd ~/meu-projeto
zagent              # ou: zagent --model sonnet --max 3
```

- **Abertura:** um portal animado em azul, roxo e branco, seguido da pergunta *"Qual modelo escolher?"*, com **Claude Code** e **OpenCode**. Use `←→` (ou `1`/`2`) e `enter`. Qualquer tecla pula a animação. A escolha fica salva; `--agent claude|opencode` pula a tela e `--no-intro` pula só a animação.
- **OpenCode:** se você escolher OpenCode, o agente principal **e os agentes paralelos** rodam no OpenCode, cada um no próprio worktree, ao mesmo tempo. O zAgent passa uma config própria para cada um (`OPENCODE_CONFIG`) sem alterar a sua: permissões com a mesma lista de bloqueio e as instruções de agente paralelo. O modelo dos agentes usa o formato do OpenCode (`--model anthropic/claude-sonnet-5-5`); sem `--model`, vale o padrão da sua config do OpenCode. Para misturar, use `--workers claude` ou `--workers opencode`.
- **`/exit` no agente principal fecha o zAgent inteiro**, e os agentes que estiverem rodando são parados. Na saída, o portal se fecha: a espiral acelera, encolhe até um clarão e aparece "até a próxima" (qualquer tecla pula; `--no-intro` desliga as duas animações). Se você só desanexar do tmux (`Ctrl+B d`), o zAgent continua rodando e mostra como voltar.
- Precisa do **tmux** (`brew install tmux` / `apt install tmux`). O mouse funciona: clique para trocar de painel e arraste a borda para redimensionar.
- **Android (Termux / proot-distro):** só a CLI funciona. O Electron não existe para Android, então o `npm install` pula o app desktop sozinho. Dentro do proot (Debian/Ubuntu), use o Node da distro, não o do Termux: `node -p process.platform` precisa responder `linux`.
- **Sem tmux (Windows):** rode `zagent monitor` num terminal e `zagent claude` em outro, na mesma pasta. No Windows Terminal, `Alt+Shift+D` divide a janela.
- **Seu terminal:** além do agente e do monitor, abre um terminal normal na pasta do projeto, para você rodar comandos. Em tela larga fica tudo numa tela: agente em cima, terminal embaixo, monitor à direita. Em tela estreita, como no celular, vira duas abas na barra de baixo: **Trabalho** (agente + terminal) e **Agentes** (monitor). Toque na aba para trocar. Use `--layout wide|narrow` para forçar um dos dois e `--no-terminal` para não abrir o terminal. Um `exit` no terminal só fecha esse painel.
- **Teclas do monitor:** `↑↓` escolhe o agente · `enter` abre o log completo · `s` para · `m` manda mensagem · `n` abre um agente na mão · `x` fecha o card · `c` mostra o comando de merge · `q` sai (para os agentes e fecha a sessão).
- O monitor toca o sino do terminal quando um agente termina ou falha.
- `zagent help` lista todas as opções. O padrão fica em `~/.zagent/settings.json`.

### Desktop

Clique no caminho no topo para trocar a pasta do projeto. Use `Ctrl+B` para mostrar ou ocultar o painel de agentes.

## Segurança: o que protege e o que não protege

Configurações → Permissões dos agentes:

| Modo | O que o agente pode fazer |
|---|---|
| Seguro | Ler e editar arquivos. Não roda comandos (nem testes): o Bash fica desligado. |
| **Padrão** | Editar e rodar comandos, menos os bloqueados: `git push`, `reset --hard`, `clean`, `rebase`, `rm -rf`, `sudo`, `DROP`/`TRUNCATE`, `prisma migrate reset`… |
| Total | `--dangerously-skip-permissions`. Só use em projeto descartável. No app desktop, liga só depois de uma confirmação. |

Seja realista sobre esses limites:
- O bloqueio de comandos compara padrões de texto. É uma rede de segurança, **não uma garantia**:
  `bash -c "..."` ou um script podem contornar. A proteção de verdade é o worktree isolado.
- O worktree isola **arquivos**. Ele **não isola banco de dados, portas nem serviços externos**. Dois
  agentes rodando migrações no mesmo banco ainda se atropelam. Use bancos de teste.
- O worktree é criado a partir do último commit. **Mudanças não commitadas na sua pasta não vão para os agentes.**
- Se o projeto não for um repositório git, os agentes rodam na mesma pasta, e o card mostra "sem isolamento".
  Num repositório git sem nenhum commit, o agente **não começa** (não dá para criar o worktree): faça o primeiro commit.
- Os agentes Claude rodam isolados das configurações do projeto: `--setting-sources user` e `--strict-mcp-config`
  (um `.claude/settings.json` ou `.mcp.json` do repositório não muda as regras nem liga servidores MCP).
- Parar um agente para também o que ele abriu (servidores, testes): cada agente roda num grupo de processos próprio.
- O texto que os agentes escrevem passa por um filtro antes de ir para a tela (sem sequências de escape do terminal).
- O servidor MCP local só aceita `127.0.0.1`/`localhost` na própria porta, com o token da sessão, corpo de até 1 MB.

## Testes

```bash
npm test                      # testes unitários (esbuild + node --test), sem rede e sem tokens
npm run test:e2e              # compila e roda os e2e abaixo com um claude falso; sem tokens
```

O `test:e2e` roda, nesta ordem, e mostra um resumo (passou, PULADO ou FALHOU):
- `test/cli-e2e.mjs`: CLI no tmux (cards, estados, arquivos com token, saída pelo `zagent claude`);
- `test/coord-e2e.mjs`: etapas, quadro, integração com conflito e revisor;
- `test/opencode-e2e.mjs`: agentes no OpenCode com provedor falso; **pula** sem o `opencode` instalado;
- `test/e2e.mjs`: app desktop. No Linux sem tela roda dentro do `xvfb-run`; **pula** sem Electron ou sem tela.

Um teste que falta ferramenta (tmux, opencode, Electron, tela) sai com código 77 e aparece como PULADO.
No Electron 45 o binário é baixado no primeiro uso; para baixar antes: `node node_modules/electron/install.js`.

Com o Claude Code de verdade (gastam tokens, fora do `test:e2e`):

```bash
xvfb-run node test/real.mjs
./test/cli-real.sh
```

## Ainda não tem

- Instalador (.exe/.dmg) e pacote no npm. Por enquanto é pelo código-fonte.
- Persistência dos cards depois de fechar o app (os worktrees e as branches ficam salvos no git).
- Botão de merge na interface. O merge é feito pelo Claude principal, com a sua confirmação, ou por você.
- Vários projetos ou abas ao mesmo tempo.

## Estrutura

```
src/core/types.ts                      tipos compartilhados (agentes, feed, configurações)
src/core/orchestrator/orchestrator.ts  cria worktrees, roda os agentes, aplica os eventos de cada CLI
src/core/orchestrator/prompts.ts       instruções do agente principal, dos paralelos e do revisor
src/core/mcp/server.ts                 servidor MCP local (127.0.0.1 + token aleatório)
src/core/orchestrator/git.ts           worktrees, merges, commit automático e diff
src/core/backends/types.ts             contratos: AgentBackend (cada CLI) e ExecutionTarget (onde roda)
src/core/backends/claude.ts            adaptador do Claude Code (comandos e leitura do stream-json)
src/core/backends/opencode.ts          adaptador do OpenCode
src/core/backends/resolveBin.ts        acha o executável de cada CLI no Windows/macOS/Linux
src/core/exec/terminal.ts              roda cada agente como processo local, no próprio worktree
src/core/util/                         arquivos com token, filtro de texto e largura no terminal
src/desktop/main.ts                    app desktop: janela, PTY do Claude principal, IPC
src/desktop/renderer/                  interface do desktop (xterm.js + cards)
src/cli/index.ts                       CLI: comandos, sessão tmux, ligação monitor ↔ agente principal
src/cli/monitor.ts                     monitor de agentes no terminal (TUI)
src/cli/intro.ts                       abertura com o portal animado e escolha do agente principal
```
