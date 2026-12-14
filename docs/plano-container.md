# Plano do modo Container

Status: plano, sem código. Base: branch `ccr-af61cab5-azs535` (v0.2), 14/12/2026.

## O problema

No modo Terminal os agentes paralelos rodam como o seu usuário. Um agente que roda código próprio
(`node x.js`, ou `npm test` depois de mudar o script) consegue aprovar os próprios comandos:

1. lê o token restrito em `~/.zagent/run/hub-<id>.main.token` (0600, mas é do mesmo usuário);
2. com ele chama `openProject` numa pasta nova (o escopo `main` permite: `src/core/hub/control.ts`);
3. o hub abre a aba do projeto e grava o token de escopo total do monitor novo em
   `~/.zagent/run/tok-<aleatório>` (`oneTimeToken` em `src/cli/index.ts`) até o monitor ler;
4. o agente lê esse arquivo antes do monitor e chama `answerApproval`.

Outro caminho com o mesmo pré-requisito: `tmux send-keys` no painel do monitor, de dentro de um script
(o classificador pega `tmux send-keys` digitado direto, mas não dentro do código do agente).

Fechar só essa rota não adianta: o pré-requisito dos dois caminhos é rodar código próprio, e com isso o
agente já faz o que quer sem pedir aprovação (README, "Limites honestos"). A aprovação só vem de você
de verdade quando o agente não enxerga o que é seu: `~/.zagent/run`, o socket do tmux e o processo do
hub. Isso pede isolamento do sistema, não um ajuste no hub.

## Fase 1: alvo de execução Container

`ExecutionTarget` (`src/core/backends/types.ts`) já prevê o container. Um `ContainerTarget` ao lado do
`TerminalTarget` (`src/core/exec/terminal.ts`):

1. **Execução:** `docker run --rm --init --name zagent-<agente> --cap-drop ALL
   --security-opt no-new-privileges --user <uid>:<gid>`, imagem de `sandbox/Dockerfile`. Podman sem
   root com `--userns=keep-id`. Parar com `docker kill`/`docker rm -f` pelo nome, nunca matando o
   cliente (`docs/pesquisa.md`, item 14).
2. **O que entra:** só o código do projeto e a CLI do agente. Fica fora: `$HOME`, `~/.ssh`,
   `~/.claude`, `~/.zagent`, o socket do tmux e o `docker.sock`. O login vai por variável na hora de
   rodar (as `authEnv` do backend), nunca na imagem. O agente consegue ler a própria chave: isso não
   muda.
3. **Git:** o agente trabalha num clone dentro do container, não no worktree montado. Montar o `.git`
   do projeto deixaria o agente plantar um hook ou uma config que roda na sua máquina no próximo
   comando git. No fim, o hub puxa o trabalho por `git bundle`, com `transfer.fsckObjects`, para a
   branch `zagent/<nome>`, sem ler config nem hooks do container.
4. **MCP:** hoje o host MCP escuta só em `127.0.0.1` (`src/core/mcp/server.ts`). Ele passa a escutar
   também no gateway da rede do container, com o token só daquele agente. Esse token chama
   `aprovar` (pede aprovação) e o quadro; não chega ao socket de controle. Nada de `--network host`,
   que expõe os serviços locais da máquina.
5. **Hook da guarda:** vai na imagem ou montado só leitura. Dentro do container ele continua evitando
   acidentes; a fronteira de segurança passa a ser o container.
6. **Sem queda silenciosa:** com o Container escolhido e sem Docker/Podman, o agente não roda e o card
   diz por quê. Nunca volta sozinho para o modo Terminal.
7. **Configuração:** `workers.target: 'terminal' | 'container'` em `src/core/settings/schema.ts`, com
   migração (padrão `terminal`).

### Teste

Um agente falso (como `scripts/fake-claude.mjs`) tenta ler `~/.zagent/run/hub-*.main.token`, conectar
no socket de controle e rodar `tmux list-panes`. No alvo Terminal o teste falha (ele consegue); no alvo
Container passa (as três tentativas falham). Roda no CI só onde houver Docker.

## Fase 2: rede

Liberar só a API do modelo (proxy com lista de hosts, ou rede interna + proxy de saída), para o agente
não mandar o código do projeto para fora.

## O que continua aberto

- O código que o agente escreve roda na sua máquina depois de juntar. Ler o diff (`d`) antes do `M`
  continua obrigatório.
- O agente principal continua no host: ele é a sua sessão.

## Termux

Não há Docker nem outro usuário no Termux sem root, então lá a brecha continua. O `proot` não é
fronteira de segurança. O que protege de verdade: pôr os comandos dos paralelos em nenhum
(Configurações › Comandos, `workers.commands: "none"`). Sem shell, o agente não roda código próprio e
não chega ao token. O custo é que ele também não roda testes.
