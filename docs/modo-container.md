# Modo Container (v0.3)

Os agentes paralelos rodam num container Docker (ou Podman) em vez do seu terminal. Lá dentro eles não
enxergam o token do hub, o socket de controle, o tmux nem a sua pasta pessoal, e o trabalho volta para a
branch do agente por um bundle git conferido, sem hooks.

O modo é opcional. Com o padrão (Terminal), nada muda.

## Ligar

1. Monte a imagem (uma vez):

   ```sh
   docker build -t zagent-sandbox --build-arg USER_UID="$(id -u)" --build-arg USER_GID="$(id -g)" sandbox
   ```

   Com Podman, troque `docker` por `podman` e rode o zAgent com `ZAGENT_CONTAINER_RUNTIME=podman`.

2. Escolha "Onde os paralelos rodam" = Container:
   - no hub da CLI: Configurações, ou `workers.target: "container"` no `settings.json`;
   - no app desktop: Configurações › Onde os paralelos rodam. Ao salvar, o app confere se o Docker e a
     imagem estão prontos e avisa o que falta.

   Outra imagem: `workers.image` na CLI, ou `workerImage` no `settings.json` do app desktop (na pasta de
   dados do app).

3. Login das CLIs por variável de ambiente no hub ou no app (por exemplo `CLAUDE_CODE_OAUTH_TOKEN` ou
   `ANTHROPIC_API_KEY`). As credenciais de `~/.claude` não entram no container; as variáveis passam só
   pelo nome (`-e NOME`).

Sem Docker, o agente falha com o motivo. Ele nunca volta a rodar no terminal sozinho.

## Rede do container

"Rede do container" nas Configurações (CLI e desktop), ou `workers.network`:

- **Aberta** (`open`, padrão): a rede padrão do Docker, com internet. O agente pode baixar pacotes e
  falar com qualquer site.
- **Só a API** (`api`): o container entra numa rede interna do Docker (`zagent-egress`, criada com
  `--internal`, sem rota para fora). A única saída é um proxy do zAgent no gateway dessa rede, que só
  abre túneis HTTPS (`CONNECT`) para:
  - `api.anthropic.com`;
  - o host de `ANTHROPIC_BASE_URL` e de `OPENAI_BASE_URL`, se estiverem definidas no hub;
  - os hosts de `workers.allowHosts` (`workerAllowHosts` no app desktop): `"host"` vale para a porta
    443, `"host:porta"` para outra porta. Até 20.

  O resto é recusado (403) e aparece no log. No container, `HTTPS_PROXY` e `HTTP_PROXY` apontam para o
  proxy e `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` desliga a telemetria do Claude Code.

Limites do modo Só a API:

- Funciona só com o **Docker Engine no Linux, com root**. Com Podman, Docker Desktop ou Docker sem root
  o agente não roda e diz o motivo, em vez de rodar sem a proteção.
- Um programa que ignora `HTTPS_PROXY` não consegue sair (não há rota), mas também não funciona.
  `npm install`, `pip install` e afins falham, a menos que você libere os hosts do registro.
- O login por OAuth pode precisar de outros hosts para renovar o token. Se o agente falhar no login,
  use `ANTHROPIC_API_KEY` ou libere o host que aparecer no log.
- O container ainda alcança o **host** pelo gateway da rede (`172.x.0.1`). Um serviço seu que escuta em
  `0.0.0.0` (um banco, um servidor de desenvolvimento) fica ao alcance do agente. Faça esses serviços
  escutarem em `127.0.0.1`.
- O proxy filtra pelo nome do host, não pelo conteúdo: dentro de um túnel liberado o agente pode mandar
  o que quiser para aquele host.

## Containers e volumes que sobram

Cada container leva o rótulo `zagent.owner=<máquina>:<pid do hub>`. Ao preparar o próximo agente, o
zAgent apaga sozinho os containers cujo hub já morreu.

Para ver e apagar à mão:

```sh
zagent containers                  # lista containers e volumes do zAgent
zagent containers --yes            # apaga os órfãos
zagent containers --yes --volumes  # também apaga os volumes de HOME sem uso (zagent-home-*)
```

Órfão é o container cujo hub já morreu, ou o sem dono (aberto pela 0.3.0, que não punha o rótulo).
Feche os agentes da 0.3.0 antes do `--yes`.

Os volumes `zagent-home-*` (um por projeto) guardam o `$HOME` do container entre um agente e outro.
Apagar faz o próximo agente começar com o `$HOME` vazio.

## Como funciona

- O HEAD do worktree entra por `git bundle` em `/zagent/in` (só leitura); o container clona em `/work`.
- Ao sair (ou no `docker stop`), o `run.sh` commita o que sobrou e grava `/zagent/out/work.bundle`.
- O host confere o pacote com `git index-pack --strict` e só avança a branch (`merge --ff-only`) sem hooks.
- Rede: nunca `--network host`. O MCP do hub atende o container só nas rotas `/agent/<id>`, com o token
  de cada agente. No Docker Engine ele escuta no gateway da rede `bridge`. No Podman sem root ele escuta
  no IP do host da rota padrão (é para lá que o Podman leva `host.containers.internal`), então essas
  rotas ficam visíveis na sua rede local, ainda protegidas pelo token de cada agente.
- Flags: `--cap-drop ALL`, `--security-opt no-new-privileges`, `--pids-limit 2048`, `--init`, usuário
  sem root.

## Testado

- Docker Engine no Linux: isolamento, importação do trabalho, órfãos e a rede Só a API (CI, job
  `container`).
- Podman sem root no Linux: isolamento, importação e órfãos (CI, job `container-podman`).
- Docker Desktop (macOS e Windows) não foi testado. Não roda no Termux.
