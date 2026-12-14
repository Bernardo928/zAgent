# Modo Container (v0.3)

Os agentes paralelos rodam num container Docker (ou Podman) em vez do seu terminal. Lá dentro eles não
enxergam o token do hub, o socket de controle, o tmux nem a sua pasta pessoal, e o trabalho volta para a
branch do agente por um bundle git conferido, sem hooks.

## Ligar

1. Monte a imagem (uma vez):

   ```sh
   docker build -t zagent-sandbox --build-arg USER_UID="$(id -u)" --build-arg USER_GID="$(id -g)" sandbox
   ```

2. Em Configurações, "Onde os paralelos rodam" = Container (ou `workers.target: "container"`).
   `workers.image` troca o nome da imagem.

3. Login das CLIs por variável de ambiente no hub (por exemplo `CLAUDE_CODE_OAUTH_TOKEN` ou
   `ANTHROPIC_API_KEY`). As credenciais de `~/.claude` não entram no container; as variáveis passam só pelo
   nome (`-e NOME`).

Sem Docker, o agente falha com o motivo. Ele nunca volta a rodar no terminal sozinho.

## Como funciona

- O HEAD do worktree entra por `git bundle` em `/zagent/in` (só leitura); o container clona em `/work`.
- Ao sair (ou no `docker stop`), o `run.sh` commita o que sobrou e grava `/zagent/out/work.bundle`.
- O host confere o pacote com `git index-pack --strict` e só avança a branch (`merge --ff-only`) sem hooks.
- Rede: bridge, nunca `--network host`. O MCP do hub atende o container só nas rotas `/agent/<id>`.
- Flags: `--cap-drop ALL`, `--security-opt no-new-privileges`, `--pids-limit 2048`, usuário sem root.

## Limites conhecidos

- O app desktop ainda usa o Terminal; o modo Container vale para o hub da CLI.
- Se o hub cair, um container pode ficar rodando: `docker ps --filter label=zagent=1`.
- Os volumes de HOME (`zagent-home-*`, um por projeto) ficam; veja com `docker volume ls --filter name=zagent-home-` e apague com `docker volume rm`.
- Podman e Docker Desktop não foram testados. Não roda no Termux.
- A restrição de rede de saída (fase 2) ainda não existe.
