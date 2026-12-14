# Mudanças

## 0.3.1

- **App desktop no modo Container.** Configurações › Onde os paralelos rodam = Container. Ao salvar, o app
  confere o Docker e a imagem e avisa o que falta. Agentes já rodando continuam onde começaram.
- **Rede "Só a API"** (opcional, `workers.network: "api"`): o container fica numa rede interna do Docker sem
  rota para fora e só sai por um proxy do zAgent para `api.anthropic.com`, os hosts das `*_BASE_URL` e
  `workers.allowHosts`. Só no Docker Engine do Linux com root; nos outros runtimes o agente não roda e diz
  o motivo. Limites em [docs/modo-container.md](docs/modo-container.md).
- **Containers órfãos:** cada container leva o dono (`máquina:pid`); o zAgent apaga sozinho os de hubs que
  morreram. Novo comando `zagent containers [--yes] [--volumes]` para ver e apagar órfãos e os volumes de
  `$HOME`.
- **Correção:** com Docker Desktop ou Podman, o MCP do hub não aceitava o endereço do container
  (`host.docker.internal`, `host.containers.internal`). Agora aceita.
- **CI:** os testes do modo Container também rodam com o Podman.

## 0.3.0

- **Modo Container** (opcional, `workers.target: "container"`) para os agentes paralelos no hub da CLI:
  imagem `sandbox/`, trabalho de volta por bundle git conferido, sem hooks, sem `$HOME`, sem token do hub,
  sem tmux. Sem Docker, o agente falha com o motivo e não volta para o terminal.
- Plano em [docs/plano-container.md](docs/plano-container.md).
