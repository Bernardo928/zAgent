# zAgent

O zAgent põe o **Claude Code** ou o **OpenCode** no terminal com um painel ao lado para cada agente
paralelo. Você conversa com o agente principal como sempre. Quando pede trabalho em paralelo ("use 3
agentes: um na API, um no front, um nos testes"), cada agente roda no próprio `git worktree` e vira um
card no monitor. Lá você acompanha comandos, arquivos, erros, custo e resultado, aprova comandos
perigosos, vê o diff e junta a branch quando quiser.

```
 z  zagent 1/2  ▸1 ✓1                        ! 1 aprovação
❯ ▸ api  RODANDO  2:51                            ! aprovar
  │   Bash npm run build
  │ pedido git push origin zagent/api
  │ ! Esperando você aprovar. Tecle a.
  ✓ front  PRONTO  6:40
  │ +42 -7 em 3 arquivos                           US$ 0,21
 a aprovar (1)  s parar  d diff  enter abrir        ? ajuda
```

## O que a v0.2 faz

- **Vários projetos numa sessão do tmux.** Um processo (o hub) serve todos. Em tela larga, cada projeto é
  uma aba com o agente, um terminal seu e o monitor. Em tela estreita (celular), cada projeto tem a aba
  `Trabalho·<projeto>` e uma aba `Agentes` mostra o monitor do projeto em foco (`[` e `]` trocam).
- **Guarda de comandos** nos agentes paralelos: cada comando de shell é classificado antes de rodar
  (seguro, perigoso ou catastrófico). Veja [Guarda de comandos](#guarda-de-comandos).
- **Fila de aprovações** global (tecla `a`), com os caracteres invisíveis do comando à mostra, o motivo
  do revisor de comandos e o prazo.
- **Diff** (`d`), **juntar com prévia** (`M`), **apagar** (`D`) e **limpeza** (`C`) de worktrees e branches,
  sempre com confirmação proporcional ao que se perde.
- **Histórico** em `.zagent/state/`: ao reabrir, agentes que rodavam aparecem como **INTERROMPIDO** e
  `r` os retoma pela sessão salva.
- **Coordenação:** etapas com dependência, quadro de mensagens entre agentes (`b`) e integração dos
  prontos numa branch nova com um revisor que roda build e testes (`i`).
- **Temas:** Portal, Aurora, Nebulosa, Grafite e Alto contraste, para o portal, o monitor e as abas.
  Funciona em 24 bits, 256 cores, 16 cores e sem cor (`NO_COLOR=1`). Com `TERM=dumb` ou locale sem
  UTF-8, os símbolos viram ASCII.

## Instalar

Requisitos: Node 20+, git, **tmux 3.2+** e pelo menos um agente instalado e logado:

- Claude Code: `npm install -g @anthropic-ai/claude-code`
- OpenCode: `npm install -g opencode-ai`

```bash
git clone <este repositório> && cd zAgent
npm install
npm run build
npm link            # deixa o comando `zagent` disponível
```

**Android (Termux / proot-distro):** funciona com o Node da distro dentro do proot
(`node -p process.platform` precisa responder `linux`). O app desktop é pulado sozinho.

**Sem tmux (Windows):** rode `zagent monitor` num terminal e `zagent claude` (ou `zagent opencode`) em
outro, na mesma pasta.

## Uso

```bash
cd ~/meu-projeto
zagent                       # portal, escolha do agente e a sessão do tmux
zagent open ~/outro-projeto  # abre outro projeto numa aba nova da sessão que já roda
zagent clean                 # lista worktrees e branches zagent/* (simulação)
zagent clean --yes           # apaga as já juntadas e limpas
zagent clean --yes --force   # apaga também as não juntadas (nunca as de agente rodando)
zagent help                  # todas as opções
```

Opções úteis: `--agent claude|opencode` (pula o menu), `--model <modelo>` (dos paralelos, por exemplo
`sonnet`), `--max <n>`, `--layout wide|narrow`, `--no-intro`, `--no-terminal`,
`--permission safe|standard|full`. Uma flag vale só até fechar o zAgent; as configurações mostram
`(nesta sessão: …)` ao lado do campo.

- **Portal:** qualquer tecla pula a animação. `↑↓` escolhem, `enter` abre. "Cor do portal" troca o tema
  com prévia ao vivo. "Configurações" abre a tela de configurações.
- **`/exit` no agente principal** fecha só a aba daquele projeto. Os agentes dele param e ficam
  INTERROMPIDO. Fechar a última aba encerra o zAgent.
- **`q` no monitor** sai do zAgent. Se algo se perde (agentes rodando, aprovações pendentes), ele
  pergunta antes. Para sair sem parar nada, desanexe do tmux: `Ctrl+b d`.

### Teclas do monitor

| Tecla | Ação |
|---|---|
| `↑ ↓` `k j` `tab` | escolher agente (`g` `G` primeiro e último) |
| `enter` | abrir ou fechar o detalhe |
| `s` | parar (ou cancelar, se na fila) |
| `m` | mensagem para agente pronto, com erro ou parado (continua a sessão) |
| `r` | retomar agente interrompido |
| `n` | novo agente |
| `x` | arquivar o card (worktree e branch ficam) |
| `d` | diff da branch do agente |
| `M` | juntar na branch do projeto, com prévia (sem push) |
| `D` | apagar worktree e branch |
| `C` | limpeza de worktrees e branches |
| `i` | integrar os prontos numa branch nova, com revisor |
| `a` | aprovações de comandos (todas as abas) |
| `b` | quadro de mensagens |
| `o` | abrir projeto; `[` `]` projeto anterior e próximo |
| `,` | configurações |
| `?` | ajuda da tela atual |
| `q` | sair; `Ctrl+C` sempre pede confirmação |

Maiúsculas mexem no git ou apagam e sempre confirmam. `esc` volta e nunca confirma nada. Para trabalho
não juntado, a confirmação pede que você digite o nome do agente.

## Configurações

Ficam em `~/.zagent/settings.json` e se editam pela tecla `,` no monitor (ou pelo portal). Cada mudança
grava na hora. Seções: **Agentes** (quais aparecem no menu, agente principal padrão, agente dos
paralelos, modelos), **Comandos** (política da guarda, prazo para aprovar de 1 a 60 min, comandos dos
paralelos), **Limite** (agentes ao mesmo tempo, de 1 a 12, somando todos os projetos), **Aparência**
(tema) e **Abas** (layout).

Ficam só no arquivo: `guard.reviewer` (agente, modelo e prazo do revisor de comandos), `workers.isolate`,
`ui.intro` e `ui.terminalPane`.

**Migração do v1:** um `settings.json` da v0.1 (sem `version`) é convertido na primeira leitura:
`mainAgent`, `workerAgent`, `workerModel`, `maxConcurrent` e `isolate` mudam de lugar;
`workerPermission` vira a política (`safe` → sem comandos, `standard` → revisão por agente,
`full` → sim automático). Campo inválido volta ao padrão, e a tela de configurações avisa qual era o
valor antigo.

## Guarda de comandos

Cada comando de shell de um agente paralelo passa por um classificador antes de rodar. No Claude Code,
por um hook do zAgent. No OpenCode, por um plugin do zAgent. O classificador desembrulha `sudo`, `env`,
`xargs`, `sh -c`, `eval`, `find -exec`, `git -C` e semelhantes, e dá um nível:

| Nível | Exemplos | O que acontece |
|---|---|---|
| seguro | `npm test`, `git status`, ler e editar no worktree | roda |
| perigoso | `git push`, `curl … \| sh`, apagar fora do worktree, `sudo` | depende da política |
| catastrófico | `rm -rf ~`, apagar o disco, fork bomb | sempre vai para a sua aprovação |

Políticas (Configurações › Comandos):

- **Revisão por agente** (padrão): um revisor de comandos (o modelo `haiku`, por padrão) aprova ou
  recusa cada comando perigoso. Na dúvida, pergunta a você. Ele gasta um pouco do seu plano. A resposta
  fica em cache por 10 minutos para o mesmo agente e o mesmo comando. Ele nunca decide comandos
  catastróficos.
- **Perguntar:** você aprova cada comando perigoso na fila (`a`).
- **Sim automático:** o perigoso roda sozinho; o catastrófico continua indo para você.

Na **fila de aprovações** (`a`), o comando aparece inteiro, com caracteres invisíveis e de controle
(bidi, zero-width, escapes) mostrados como `\u{…}`. Um comando cortado só pode ser aprovado depois de
visto inteiro. Catastrófico pede que você digite `aprovar`. Sem resposta no prazo (10 min por padrão),
o comando é recusado e o agente recebe o motivo. Sem conexão com o hub, todo comando perigoso é recusado.

Toda decisão vai para a **auditoria** em `<projeto>/.zagent/state/guard.jsonl`.

### Limites honestos

A guarda no modo Terminal **evita acidentes; ela não segura um agente mal-intencionado.** Os agentes
rodam como você, na sua máquina. Exemplos do que ela não pega:

- **Comando inofensivo que roda código que o agente escreveu.** O agente muda o script `test` do
  `package.json` (ou um `Makefile`, um hook do git) e depois roda `npm test`, que é "seguro".
- **O classificador não lê o disco.** Ele não segue symlinks, não lê o conteúdo de scripts e não
  conhece os aliases do seu git (`git p` pode ser um push).
- **O código do agente roda na sua máquina depois do merge.** Depois de juntar, o seu próximo
  `npm install` ou `npm test` roda o que o agente escreveu. Leia o diff com `d` antes de juntar com `M`.
- **OpenCode:** plugins do próprio projeto rodam junto com o do zAgent e podem alterar o comando depois
  da checagem.
- **Mods e configurações do usuário** (hooks ou permissões no seu `~/.claude`, por exemplo) podem
  aprovar o que o hook do zAgent recusou.
- O worktree isola **arquivos**. Ele não isola banco de dados, portas, rede nem serviços externos. Use
  bancos de teste.
- O worktree sai do último commit: mudanças não commitadas na sua pasta não chegam aos agentes.
- Projeto sem git: os agentes trabalham direto na pasta (o card mostra `sem isolamento`).
- Os agentes rodam como o seu usuário, então conseguem ler os arquivos 0600 de `~/.zagent/run/`
  (tokens do MCP). O token que aprova comandos não é entregue aos agentes por padrão: as decisões só
  saem da TUI pelo socket de controle. Mas um agente que roda código seu (`node x.js`) consegue
  chegar a ele (lendo o token do `zagent main` e abrindo um projeto para pegar o token do novo
  monitor) e aprovar os próprios comandos. Só o modo **Container** (v0.3) fecha essa brecha, porque
  tira dos agentes o acesso a `~/.zagent/run`, ao tmux e ao hub. Ele não roda no Termux: lá, a proteção
  que vale é pôr os comandos dos paralelos em nenhum (Configurações › Comandos). Sem shell, o agente
  não roda código próprio, mas também não roda testes. Veja [docs/modo-container.md](docs/modo-container.md).
- Na política `Sim automático`, a guarda decide pela pasta que o agente diz estar, não pela pasta
  real depois de um `cd`; nos testes nenhum caso real escapou, mas a garantia é só dos testes.
- O histórico `.zagent/state` de um repositório clonado não é confiável: o zAgent só usa registros que
  passam na checagem (caminho real dentro de `.zagent`, sem symlink, branch `zagent/*`, ids de sessão
  no formato esperado), mas não abra projetos de origem duvidosa achando que o histórico é seguro.
- Merges e commits automáticos do zAgent rodam sem os hooks do repositório (`core.hooksPath=/dev/null`,
  `--no-verify`): seus hooks de pre-commit não rodam nesses commits.
- OpenCode recém-instalado: na primeira execução, dois agentes em paralelo disputam a criação do banco
  local do opencode e um deles pode falhar (`Failed query: CREATE TABLE`). Rode `opencode models` uma
  vez antes de usar com o zAgent.

O que ajuda de verdade: worktree por agente (padrão), ler o diff antes de juntar, `Perguntar` em
projetos sensíveis e `--permission safe` (sem shell) quando o agente só precisa ler e editar.

## Ignorar `.zagent/` nas ferramentas do projeto

Os worktrees ficam em `.zagent/worktrees/` dentro do projeto. Sem ignorar a pasta, o test runner e o
linter do projeto principal acham os arquivos dos agentes em dobro. O zAgent já põe `.zagent/` no
`.git/info/exclude`, mas as ferramentas abaixo não leem esse arquivo:

```js
// jest.config.js
module.exports = { testPathIgnorePatterns: ['/node_modules/', '<rootDir>/.zagent/'], modulePathIgnorePatterns: ['<rootDir>/.zagent/'] };
```

```ts
// vitest.config.ts
import { configDefaults, defineConfig } from 'vitest/config';
export default defineConfig({ test: { exclude: [...configDefaults.exclude, '.zagent/**'] } });
```

```js
// eslint.config.js (flat config)
export default [{ ignores: ['.zagent/**'] } /* , ...o resto */];
// .eslintignore (config antiga): uma linha com  .zagent/
```

## Modo Container (v0.3)

Opcional: os agentes paralelos rodam num container Docker ou Podman, sem acesso ao token do hub, ao
tmux nem à sua pasta pessoal. Também no app desktop. A rede pode ficar só com a API do modelo (Docker
Engine no Linux). Como ligar, a rede e os limites: [docs/modo-container.md](docs/modo-container.md).

## Ainda não feito

- Agentes **Codex CLI**, **Gemini CLI**, **Cursor CLI** e um agente **personalizado**.

O **app desktop** (Electron, `npm start`) não ganhou as novidades da v0.2 (abas, fila de aprovações,
coordenação). Da v0.3, ganhou o modo Container.

## Testes

```bash
npm run typecheck
npm test              # unitários (esbuild + node --test), sem rede e sem tokens
npm run test:e2e      # e2e com um claude falso, sem tokens; mostra passou, PULADO ou FALHOU
```

Um e2e que não acha a ferramenta (tmux, opencode, Electron, tela) sai com código 77 e aparece como
PULADO. Com o Claude Code de verdade (gasta tokens): `./test/cli-real.sh` e `xvfb-run node test/real.mjs`.

## Estrutura

```
src/core/hub/                 hub: projetos, API da TUI (HubApi), socket de controle
src/core/orchestrator/        worktrees, agentes, etapas, quadro, integração
src/core/guard/               guarda de comandos: classificador, políticas, revisor, fila
src/core/settings/            configurações v2 (esquema, migração do v1, gravação)
src/core/store/               histórico em .zagent/state
src/core/backends/            adaptadores do Claude Code e do OpenCode
src/core/mcp/                 servidor MCP local (127.0.0.1 + token)
src/cli/index.ts              comandos da CLI e a sessão do tmux
src/cli/intro.ts, intro/      portal
src/cli/monitor/              monitor e telas (aprovações, diff, juntar, apagar, limpeza, projetos)
src/cli/settings/screen.ts    tela de configurações
src/cli/tui/                  temas, cores, base de tela e peças comuns
src/desktop/                  app desktop (congelado)
docs/design-tui.md            design da TUI
```
