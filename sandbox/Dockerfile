# Imagem do modo Container do zAgent: os agentes (Claude Code, opencode, Codex
# e Gemini CLI) rodam aqui dentro como usuário comum, isolados do host.
#
# Nenhum segredo entra na imagem. Chaves e logins chegam só na hora de rodar
# (variável de ambiente ou volume), nunca por ARG, ENV ou COPY: ARG e ENV
# ficam gravados no histórico da imagem.
#
# Build, com o UID/GID do host para os arquivos do volume saírem com o seu dono:
#   docker build -t zagent-sandbox \
#     --build-arg USER_UID="$(id -u)" --build-arg USER_GID="$(id -g)" sandbox
# Fixar a versão de uma CLI:  --build-arg CODEX_VERSION=0.173.0
# Pular uma CLI:              --build-arg SKIP_GEMINI=1
# "latest" fica no cache de camadas: para atualizar, fixe a versão ou use --no-cache.
# Ao rodar, use "docker run --init": o init repassa sinais e recolhe os processos
# órfãos que as CLIs deixam.

# Tag fixa: Node 22.23.5 sobre Debian 12 (bookworm), variante slim. Para travar
# também o conteúdo (a tag é reconstruída com correções do Debian), acrescente
# @sha256:<digest> e atualize de propósito.
FROM node:22.23.5-bookworm-slim

# Ferramentas que os agentes chamam: git, ripgrep (rg) e python3, mais os
# certificados para HTTPS. Sem pacotes "recomendados" e sem as listas do apt.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates git python3 ripgrep \
 && rm -rf /var/lib/apt/lists/*

# CLIs globais, do root, em /usr/local: o usuário roda, mas não altera.
# Uma camada por CLI, cada ARG logo antes do seu RUN: mudar a versão de uma
# não reinstala as anteriores. Os scripts de instalação ficam ligados porque
# Claude Code e opencode põem o binário nativo da plataforma no postinstall.
ARG CLAUDE_VERSION=latest
ARG SKIP_CLAUDE=0
RUN test "$SKIP_CLAUDE" = 1 || { npm install -g --no-audit --no-fund "@anthropic-ai/claude-code@$CLAUDE_VERSION" && npm cache clean --force; }

ARG OPENCODE_VERSION=latest
ARG SKIP_OPENCODE=0
RUN test "$SKIP_OPENCODE" = 1 || { npm install -g --no-audit --no-fund "opencode-ai@$OPENCODE_VERSION" && npm cache clean --force; }

ARG CODEX_VERSION=latest
ARG SKIP_CODEX=0
RUN test "$SKIP_CODEX" = 1 || { npm install -g --no-audit --no-fund "@openai/codex@$CODEX_VERSION" && npm cache clean --force; }

# As dependências nativas opcionais do Gemini (node-pty, keytar) podem não
# compilar sem toolchain: o npm segue sem elas e a CLI roda sem PTY.
ARG GEMINI_VERSION=latest
ARG SKIP_GEMINI=0
RUN test "$SKIP_GEMINI" = 1 || { npm install -g --no-audit --no-fund "@google/gemini-cli@$GEMINI_VERSION" && npm cache clean --force; }

# Usuário comum "zagent". A imagem do node já traz o usuário "node" com
# UID/GID 1000; ele sai para o UID pedido ter um dono só. --non-unique aceita
# IDs que já existem na imagem (ex.: GID 20 do macOS, que aqui é "dialout").
# UID/GID 0 é recusado: o zagent nunca pode ser root.
# Vem depois das CLIs: trocar o UID não reinstala nada.
ARG USER_UID=1000
ARG USER_GID=1000
RUN set -eu; \
    for id in "$USER_UID" "$USER_GID"; do \
      case "$id" in ''|*[!0-9]*) echo "UID/GID inválido: '$id'" >&2; exit 1 ;; esac; \
      [ "$id" -ne 0 ] || { echo 'zagent não pode ter UID/GID 0 (root)' >&2; exit 1; }; \
    done; \
    userdel --remove node; \
    groupadd --non-unique --gid "$USER_GID" zagent; \
    useradd --non-unique --uid "$USER_UID" --gid zagent \
      --create-home --home-dir /home/zagent --shell /bin/bash zagent; \
    install -d -o zagent -g zagent -m 0700 /work

# /work: o clone do projeto no modo Container do zAgent (volume anônimo por agente, herda este dono).
# O zAgent monta só /zagent/in (só leitura), /zagent/out e o volume do $HOME; nada do seu $HOME.

# As CLIs guardam config e login em $HOME: monte um volume aqui para persistir.
# O Claude Code não tenta se atualizar: /usr/local é do root e a versão é a do build.
ENV HOME=/home/zagent \
    DISABLE_AUTOUPDATER=1
WORKDIR /home/zagent
USER zagent

# Entrypoint neutro: sai o docker-entrypoint.sh do node, que põe "node" na
# frente quando o 1º argumento começa com "-" ou não é um comando. O comando
# vem inteiro do docker run.
ENTRYPOINT []
CMD ["bash"]
