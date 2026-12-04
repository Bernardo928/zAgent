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
- Todo caractere dos desenhos ocupa exatamente 1 coluna. Isso foi conferido com a tabela East Asian Width do Unicode (seção 8.4).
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
8. **Texto de fora é dado, não interface.** Tudo que vem de um agente ou do git passa pelo `sanitize` (`src/core/util/sanitize.ts`) antes de ir à tela (seção 8.5).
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

#### Alto contraste (`alto-contraste`): preto, branco e amarelo (texto com 7:1 ou mais)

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
| border | `#FFFFFF` | 21,00 (só bg) | 231 `#FFFFFF` | 21,00 (só bg) | brightblack (90) | nada |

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
5. **Nível 1 com tabela explícita.** Cada papel usa a cor da coluna 16 (uma tabela comum mais 3 papéis por tema: `accent`, `accent2`, `interrupted`), não `rgbTo16`. `bg`, `surface` e `selection` não pintam fundo. `surface` vira inverso e `selection` vira negrito.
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

```text
+-- 60 colunas animação -------------------------------------+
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

```text
+-- 110 colunas animação --------------------------------------------------------------------------------------+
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

```text
+-- 110 colunas janela inteira do tmux, layout largo ----------------------------------------------------------+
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

```text
+-- 60 colunas catálogo de estados, compacto ----------------+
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

```text
+-- 110 colunas catálogo de estados, largo --------------------------------------------------------------------+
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

```text
+-- 60 colunas janela Agentes, layout estreito --------------+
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

```text
+-- 60 colunas pouca altura: os outros cards em 1 linha -----+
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

```text
+-- 110 colunas monitor sozinho com 110 colunas ---------------------------------------------------------------+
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

```text
+-- 60 colunas vazio, carregando e erro ---------------------+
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

```text
+-- 110 colunas vazio, carregando e erro ----------------------------------------------------------------------+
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

```text
+-- 60 colunas barras por estado ----------------------------+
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

```text
+-- 46 colunas painel do layout largo ---------+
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

```text
+-- 60 colunas nome, tarefa e erro --------------------------+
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
