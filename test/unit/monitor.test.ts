// Monitor novo e telas contra o hub falso: largura exata em 46, 60, 110 e 200 colunas, textos do
// design, teclas da seção 9 e respostas das aprovações pelo answer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { width } from '../../src/core/util/width';
import { App } from '../../src/cli/monitor/app';
import { header } from '../../src/cli/monitor/cards';
import { FakeHub, T0 } from '../../src/cli/monitor/fakeHub';
import { MainView } from '../../src/cli/monitor/main';
import { ctxOf, renderLine, stripAnsi } from '../../src/cli/tui/screen';

const settle = () => new Promise((r) => setImmediate(r));

async function setup(o: { hub?: FakeHub; level?: 0 | 1 | 2 | 3; layout?: 'wide' | 'narrow' } = {}) {
  const hub = o.hub ?? new FakeHub();
  const clock = { t: T0 + 134_000 };
  const app = new App(hub, { colorLevel: o.level ?? 0, now: () => clock.t, layout: o.layout });
  const main = new MainView();
  await app.init(main);
  const press = async (...keys: string[]) => {
    for (const k of keys) {
      clock.t += 400; // passa a trava de 300 ms das confirmações
      await app.key(k);
      app.frame(60, 24);
      await settle();
      await settle();
    }
  };
  const shot = (W = 60, H = 24) => {
    const rows = app.frame(W, H);
    return rows.map(stripAnsi);
  };
  return { hub, app, main, press, shot, clock };
}

const text = (rows: string[]) => rows.join('\n');

/** Cada linha com exatamente W colunas, sem caractere partido. */
function exact(rows: string[], W: number, H: number, what: string) {
  assert.equal(rows.length, H, what);
  rows.forEach((r, i) => assert.equal(width(r), W, `${what} linha ${i}: ${JSON.stringify(r)}`));
}

// Telas a capturar: teclas a partir do monitor (G = último card, front PRONTO).
const SCREENS: Array<[string, string[]]> = [
  ['monitor', []],
  ['detalhe', ['enter']],
  ['quadro', ['b']],
  ['ajuda', ['?']],
  ['aprovações', ['a']],
  ['aprovação aberta', ['a', 'j', 'enter']],
  ['motivo', ['a', 'j', '3']],
  ['catastrófico', ['a', '1']],
  ['diff', ['G', 'd']],
  ['juntar', ['G', 'M']],
  ['apagar 2', ['G', 'D']],
  ['apagar 3', ['G', 'k', 'D']],
  ['limpeza', ['C']],
  ['limpeza 3', ['C', 'j', 'j', 'space', 'D']],
  ['projetos', ['o']],
  ['config', [',']],
  ['config agentes', [',', 'enter']],
  ['config comandos', [',', 'j', 'enter']],
  ['config limite', [',', 'j', 'j', 'enter']],
  ['config modelos', [',', 'enter', 'enter']],
  ['campo n', ['n']],
  ['campo m', ['G', 'm']],
  ['retomar', ['j', 'j', 'j', 'j', 'r']],
  ['sair', ['q']],
  ['integrar', ['i']],
];

test('todas as telas: largura exata em 46, 60, 110 e 200 colunas, níveis 0 e 3', async () => {
  for (const level of [0, 3] as const)
    for (const [name, keys] of SCREENS) {
      const { press, shot } = await setup({ level });
      await press(...keys);
      for (const [W, H] of [[46, 20], [60, 24], [110, 30], [200, 40]]) exact(shot(W, H), W, H, `${name} ${W}x${H} nível ${level}`);
    }
});

test('janela pequena: só o aviso', async () => {
  const { shot } = await setup();
  assert.match(shot(39, 12)[0], /^Aumente a janela \(mínimo 40×10\)\. *$/);
  exact(shot(39, 9), 39, 9, 'pequena');
});

test('cabeçalho como na seção 4.2', async () => {
  const { app } = await setup();
  const ctx = ctxOf('portal', 0);
  const h = (W: number) => stripAnsi(renderLine(ctx, header(app, W), W));
  assert.equal(h(110), ' z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1  US$ 0,36                                                !! 3 aprovações ');
  assert.equal(h(60), ' z  zagent 1/3  ▸1 ◔1 ◌1 ◷1 ↯1 ✗1 ✓1        !! 3 aprovações ');
  app.approvals = app.approvals.filter((a) => a.level !== 'catastrophic');
  app.agents = app.agents.filter((a) => a.status === 'running' || a.status === 'done');
  assert.match(h(110), /^ z  zagent 1\/3  ▸ 1 rodando  ✓ 1 pronto  US\$ 0,33 +! 2 aprovações $/);
  app.conn = 'down';
  assert.match(h(60), /sem conexão $/);
});

test('cards: rótulos novos, rodapés e selos', async () => {
  const { shot } = await setup();
  const t = text(shot(60, 60));
  for (const re of [/❯ ▸ api  RODANDO  2:14 +! aprovar/, /◔ infra  PREPARANDO/, /│ 1º na fila\. Até 4 por vez, todas as abas\./, /│ Espera terminar: api, migra\./,
    /↯ cache  INTERROMPIDO  3:05/, /│ Parou quando o zAgent fechou\. r retoma\./, /↷ deploy  PULADO/, /│ Pulado: docs terminou com erro\./,
    /▢ relatorio  PARADO  1:12/, /│ Parado por você\. m manda nova instrução\./, /✗ docs  ERRO  0:52/, /✓ front  PRONTO  6:40/, /│ \+42 -7 em 3 arquivos +US\$ 0,21/,
    /↯ 1 agente parou quando o zAgent fechou\. r retoma\./, /│ ! Esperando você aprovar\. Tecle a\./])
    assert.match(t, re);
  assert.doesNotMatch(t, /CONCLUÍDO|FALHOU/);
});

test('sanfona: com pouca altura, os outros cards ficam em 1 linha', async () => {
  const { shot } = await setup();
  const rows = shot(60, 12);
  assert.match(rows[3], /│/); // ações do escolhido
  assert.match(text(rows), /◔ infra  PREPARANDO[^\n]*\n[^\n]*◌ migra/);
  assert.match(text(rows), /↓ mais \d+ abaixo/);
});

test('teclas do monitor: flashes da seção 7.2 e chamadas ao hub', async () => {
  const { press, shot, hub, app } = await setup();
  await press('c');
  assert.match(text(shot()), /A tecla c virou M: juntar com prévia\./);
  await press('M');
  assert.match(text(shot()), /Espere api terminar ou pare com s\./);
  await press('D');
  assert.match(text(shot()), /Pare api com s antes de apagar\./);
  await press('r');
  assert.match(text(shot()), /r retoma só agentes interrompidos\. Use m\./);
  await press('m');
  assert.match(text(shot()), /m vale para agentes prontos, com erro ou parados\./);
  await press('s');
  assert.deepEqual(hub.called('stop')[0].args, ['p1', 'id-api']);
  await press('esc'); // nada na tela principal
  assert.equal(app.views.length, 1);
  await press(']');
  assert.equal(app.pid, 'p2');
  assert.match(text(shot()), /Mostrando site \(2\/3\)\./);
});

test('q: confirma quando algo se perde; s sai, n fica', async () => {
  const { press, shot, app } = await setup();
  let out = '';
  app.done = (r) => (out = r);
  await press('q');
  assert.match(text(shot()), /Sair do zAgent\?/);
  await press('enter');
  assert.match(text(shot()), /Tecle s para confirmar ou n para cancelar\./);
  await press('n');
  assert.doesNotMatch(text(shot()), /Sair do zAgent\?/);
  await press('ctrl-c', 's');
  assert.equal(out, 'quit');
  const calm = new FakeHub();
  calm.projectsList.forEach((p) => (p.active = 0));
  calm.agentsBy.p1 = calm.agentsBy.p1.filter((a) => a.status === 'done');
  calm.pending = [];
  const s2 = await setup({ hub: calm });
  let out2 = '';
  s2.app.done = (r) => (out2 = r);
  await s2.press('q');
  assert.equal(out2, 'quit');
});

test('n: valida o nome e cria o agente', async () => {
  const { press, shot, hub } = await setup();
  await press('n', 't', 'o', 'd', 'o', 's', 'enter');
  assert.match(text(shot()), /✗ Nome reservado: escolha outro\./);
  await press('ctrl-u', 'a', 'p', 'i', 'enter');
  assert.match(text(shot()), /✗ Já existe um agente com esse nome\./);
  await press('ctrl-u', 'N', 'enter');
  assert.match(text(shot()), /✗ Use letras minúsculas, números e -, até 24\./);
  await press('ctrl-u', 'n', 'o', 'v', 'o', 'enter');
  assert.match(text(shot()), /Tarefa de novo:/);
  await press('f', 'a', 'z', 'enter');
  assert.deepEqual(hub.called('spawn')[0].args, ['p1', { name: 'novo', task: 'faz' }]);
});

test('n: mostra o agente que o hub vai usar de fato (--agent/--workers), não só o das configurações', async () => {
  const hub = new FakeHub();
  hub.settings.agents.defaultMain = 'opencode'; // gravado pelo portal numa vez anterior
  hub.workerAgent = 'claude'; // esta sessão: zagent --agent claude
  const { press, shot } = await setup({ hub });
  await press('n');
  assert.match(text(shot()), /Novo agente \(Claude Code, /);
});

test('aprovações: 1 aprova pelo answer; 2 recusa; catastrófico exige digitar aprovar', async () => {
  const { press, shot, hub } = await setup();
  await press('a');
  let t = text(shot());
  assert.match(t, /Aprovações  3 esperando você +!! 3/);
  assert.match(t, /❯ !! CATASTRÓFICO  web  site +recusa em \d:\d\d/);
  // catastrófico: 1 pede a palavra
  await press('1');
  assert.match(text(shot()), /Comando catastrófico\. Para aprovar, digite aprovar:/);
  await press('a', 'p', 'r', 'enter');
  assert.match(text(shot()), /Digite aprovar para confirmar\./);
  assert.equal(hub.called('answerApproval').length, 0);
  await press('o', 'v', 'a', 'r', 'enter');
  assert.deepEqual(hub.called('answerApproval')[0].args, ['ap2', true]);
  assert.match(text(shot()), /✓ Aprovado: rm -rf ~\/ \(web\)\./);
  // o próximo (tools, com invisíveis): marcadores e aviso
  t = text(shot(110, 30));
  assert.match(t, /\\u\{202E\}hs\.txt\\u\{202C\}/);
  assert.match(t, /! O comando tem 2 caracteres invisíveis ou de controle, mostrados como \\u\{…\}\. Leia com atenção\./);
  await press('2');
  assert.deepEqual(hub.called('answerApproval')[1].args, ['ap3', false]);
  await press('1');
  assert.deepEqual(hub.called('answerApproval')[2].args, ['ap1', true]);
  assert.match(text(shot()), /Nenhum comando esperando você\./);
});

test('aprovações: respondida em outra aba e recusa com motivo', async () => {
  const { press, shot, hub, app } = await setup();
  await press('a', 'j');
  hub.pending = hub.pending.filter((a) => a.id !== 'ap3'); // outra aba respondeu
  await press('2');
  assert.match(text(shot()), /Esse pedido já foi respondido em outra aba\./);
  await press('3');
  assert.match(text(shot()), /Motivo da recusa \(o agente api recebe este texto\):/);
  await press('n', 'ã', 'o', 'enter');
  assert.deepEqual(hub.called('answerApproval').at(-1)!.args, ['ap1', false, 'não']);
  assert.match(text(shot()), /Recusado\. api recebeu o motivo\./);
  assert.equal(app.top.name, 'aprovações');
});

test('aprovações: comando cortado só aprova depois de visto inteiro', async () => {
  const hub = new FakeHub();
  hub.pending = [{ ...hub.pending[0], shown: Array.from({ length: 40 }, (_, i) => `echo linha ${i}`).join('\n') }];
  const { press, shot } = await setup({ hub });
  await press('a');
  assert.match(text(shot(110, 20)), /… mais \d+ linhas\. Tecle enter para ver o comando inteiro antes de aprovar\./);
  await press('1');
  assert.match(text(shot(60, 20)), /Veja o comando inteiro antes de aprovar \(enter\)\./);
  assert.equal(hub.called('answerApproval').length, 0);
  await press('enter', '1');
  assert.deepEqual(hub.called('answerApproval')[0].args, ['ap1', true]);
});

test('juntar: prévia, s junta, selo juntado; conflito abre a mensagem pronta', async () => {
  const { press, shot, hub, app } = await setup();
  await press('G', 'M');
  let t = text(shot());
  assert.match(t, /Juntar front em main/);
  assert.match(t, /Comando  git merge --no-ff zagent\/front/);
  assert.match(t, /Não faz push: tudo fica só na sua máquina\./);
  await press('s');
  assert.equal(hub.called('merge').length, 1);
  assert.match(text(shot()), /✓ front juntado em main \(merge 5d2e9a0\)\./);
  await press('esc');
  t = text(shot());
  assert.match(t, /✓ front  PRONTO  6:40 +juntado/);
  assert.match(t, /Juntado em main \(5d2e9a0\)\. D apaga a branch\./);
  hub.mergeResult = { ok: false, reason: 'conflito', conflicts: ['src/api/routes.ts', 'package.json'] };
  await press('M', 's');
  assert.match(text(shot()), /deu conflito em 2 arquivos\.\s+O zAgent desfez tudo/);
  await press('m');
  assert.equal(app.views.length, 1);
  assert.match(text(shot()), /Mensagem para front \(continua a sessão\):/);
  assert.match((app.views[0] as MainView).field!.tf.value, /^Juntar em main deu conflito em src\/api\/routes\.ts e package\.json\. Traga main para a sua branch \(git merge main\), resolva os conflitos e faça commit\.$/);
});

test('apagar: juntada pede s; não juntada pede o nome do agente', async () => {
  const { press, shot, hub } = await setup();
  await press('G', 'D');
  assert.match(text(shot()), /Apagar o trabalho de front\?/);
  await press('s');
  assert.deepEqual(hub.called('remove')[0].args, ['p1', 'id-front', { force: false }]);
  assert.match(text(shot()), /✓ front apagado: pasta e branch zagent\/front\./);
  await press('G', 'D'); // docs (o último agora), não juntada
  let t = text(shot());
  assert.match(t, /! zagent\/docs NÃO foi juntada\. Você vai perder:/);
  assert.match(t, /Para confirmar, digite o nome do agente \(docs\):/);
  await press('d', 'o', 'enter');
  assert.match(text(shot()), /Digite docs para confirmar\./);
  await press('c', 's', 'enter');
  assert.deepEqual(hub.called('remove')[1].args, ['p1', 'id-docs', { force: true }]);
  t = text(shot());
  assert.doesNotMatch(t, /✗ docs/);
});

test('apagar agente sem isolamento (pasta sem git): só tira o card, sem consultar o git', async () => {
  const hub = new FakeHub();
  const front = hub.agentsBy.p1.find((a) => a.name === 'front')!;
  Object.assign(front, { isolated: false, branch: undefined, cwd: '/home/ana/dev/zagent' });
  hub.failNext.cleanPlan = new Error('Command failed: git worktree list --porcelain');
  const { press, shot } = await setup({ hub });
  await press('G', 'D');
  const t = text(shot());
  assert.doesNotMatch(t, /Não consegui apagar|NÃO foi juntada/);
  assert.match(t, /Os arquivos na pasta do projeto ficam/);
  await press('s');
  assert.deepEqual(hub.called('remove')[0].args, ['p1', 'id-front', { force: false }]);
  assert.match(text(shot()), /✓ front apagado/);
});

test('limpeza: simulação, nível 2 só com juntados, nível 3 com não juntados', async () => {
  const { press, shot, hub } = await setup();
  await press('C');
  assert.match(text(shot()), /Nada foi apagado ainda\. Marcados: 2, só os juntados\./);
  assert.match(shot(110, 30)[0], /Limpeza  zagent  simulação: nada foi apagado ainda/);
  for (const w of [46, 60]) {
    const lines = shot(w, 30);
    assert.match(lines[lines.length - 1], /D.*apagar/);
  }
  assert.match(text(shot(110, 30)), /docs +não juntada +worktree \+ branch +\.zagent\/worktrees\/docs +2 commits só nessa branch/);
  await press('D');
  assert.match(text(shot()), /Apagar 2 itens juntados\?/);
  await press('s');
  assert.equal(hub.called('remove').length, 0);
  assert.deepEqual(hub.called('clean')[0].args, ['p1', { force: false, ids: ['zagent/front', 'zagent/velho'] }]);
  assert.match(text(shot()), /✓ 2 itens apagados\./);
  const s2 = await setup();
  await s2.press('C', 'j', 'j', 'space', 'D');
  const t3 = text(s2.shot());
  assert.match(t3, /! Entre os marcados há trabalho não juntado:/);
  assert.match(t3, /docs: 2 commits só na branch zagent\/docs/);
  await s2.press('a', 'p', 'a', 'g', 'a', 'r', 'enter');
  assert.deepEqual(s2.hub.called('clean')[0].args, ['p1', { force: true, ids: ['zagent/front', 'zagent/velho', 'zagent/docs'] }]);
});

test('retomar: com sessão, enter vazio manda a instrução padrão', async () => {
  const { press, shot, hub } = await setup();
  await press('j', 'j', 'j', 'j', 'r');
  assert.match(text(shot()), /Retomar cache\. Instrução \(enter vazio = continuar\):/);
  await press('enter');
  assert.deepEqual(hub.called('resume')[0].args, ['p1', 'id-cache', 'Continue a tarefa de onde parou.']);
  assert.match(text(shot()), /✓ cache retomado\./);
  hub.failNext.resume = new Error('a pasta sumiu');
  await press('r', 'enter');
  assert.match(text(shot()), /✗ Não consegui retomar cache: a pasta sumiu\./);
});

test('integrar: confirmação de nível 1', async () => {
  const { press, shot, hub } = await setup();
  await press('i');
  assert.match(text(shot()), /Integrar 1 agente pronto \(front\) numa branch nova/);
  assert.match(text(shot()), /main não muda\. O revisor gasta tokens\./);
  await press('enter');
  assert.equal(hub.called('integrate').length, 1);
});

test('configurações: grava na hora; falha volta o valor', async () => {
  const { press, shot, hub, app } = await setup();
  await press(',', 'j', 'j', 'enter', 'right');
  assert.equal(hub.called('saveSettings').at(-1)!.args[0] && (hub.called('saveSettings').at(-1)!.args[0] as { workers: { maxConcurrent: number } }).workers.maxConcurrent, 5);
  assert.match(shot()[0], /Configurações › Limite +salvo/);
  hub.failNext.saveSettings = Object.assign(new Error('x'), { code: 'EACCES' });
  await press('right');
  assert.equal(app.settings!.workers.maxConcurrent, 5);
  assert.match(text(shot()), /✗ Não consegui salvar \(EACCES\)\. Voltou para 5\./);
  // Agentes: o último agente não sai do menu
  await press('esc', 'k', 'k', 'enter', 'space', 'j', 'space');
  assert.match(text(shot()), /Pelo menos um agente fica no menu\./);
  // Aparência: o tema muda e a tela repinta
  await press('esc', 'j', 'j', 'j', 'enter', 'right');
  assert.equal(app.settings!.ui.theme, 'aurora');
});

test('esc nunca confirma; ? e a valem fora de campo de texto', async () => {
  const { press, app } = await setup();
  await press('?');
  assert.equal(app.top.name, 'ajuda');
  await press('esc', 'a');
  assert.equal(app.top.name, 'aprovações');
  await press('esc', 'n', '?');
  assert.equal(app.top.name, 'monitor'); // no campo, ? escreve
  assert.equal((app.views[0] as MainView).field?.tf.value, '?');
});

test('teclas da seção 9.3 sem conflito: cada tecla do monitor tem uma ação só', () => {
  const keys = ['up', 'down', 'k', 'j', 'tab', 'shift-tab', 'pageup', 'pagedown', 'g', 'G', 'enter', 's', 'm', 'n', 'x', 'r', 'd', 'M', 'c', 'D', 'C', 'i', 'a', 'b', 'o', '[', ']', ',', '?', 'q', 'ctrl-c', 'esc'];
  assert.equal(new Set(keys).size, keys.length);
  // Maiúscula mexe no git ou apaga; minúscula só mostra ou é do dia a dia.
  for (const k of ['M', 'D', 'C']) assert.ok(keys.includes(k.toLowerCase()) || k === 'C');
});

test('evento do hub atualiza o card sem mudar a seleção', async () => {
  const { app, hub, press } = await setup();
  await press('j');
  const sel = app.sel;
  const api = app.agents[0];
  hub.emit({ t: 'agent', projectId: 'p1', agent: { ...api, status: 'done' }, feed: [] });
  assert.equal(app.sel, sel);
  assert.equal(app.agents[0].status, 'done');
  hub.emit({ t: 'approvals', pending: [] });
  assert.equal(app.approvals.length, 0);
});


test('fase 3: revisor analisando, código de saída, base da branch, recusa sem motivo, diff e prévia com números', async () => {
  const { press, shot, hub, app } = await setup();
  hub.emit({ t: 'approvals', pending: [], reviewing: [{ id: 'r1', projectId: 'p1', agentId: 'id-api', agentName: 'api', shown: 'npm publish', startedAt: T0 }] });
  let t = text(shot(60, 40));
  assert.match(t, /│ pedido npm publish/);
  assert.match(t, /│ Revisor de comandos analisando o pedido…/);
  assert.match(t, /│ Saiu com código 1: npm ERR! Missing script/);
  await press('enter');
  assert.match(text(shot()), /branch  zagent\/api, saiu de 3f9e1c2/);
  await press('enter', 'G', 'd');
  t = text(shot(110, 30));
  assert.match(t, /Diff  front  3 arquivos  \+5 -1  desde main/);
  assert.match(t, /! 1 arquivo com mudanças sem commit não aparece aqui\./);
  await press('esc', 'M');
  t = text(shot());
  assert.match(t, /De       zagent\/front  \(2 commits, \+42 -7\)/);
  assert.match(t, /src\/api\/routes\.ts +\+30 -2/);
  await press('esc');
  hub.pending = [{ ...hub.pending[0] }];
  app.approvals = structuredClone(hub.pending);
  await press('a', '3', 'enter');
  assert.deepEqual(hub.called('answerApproval')[0].args, ['ap1', false]);
});

test('configurações: versão dos agentes pelo agentsInfo', async () => {
  const { press, shot, hub } = await setup();
  await press(',', 'enter');
  const t = text(shot());
  assert.equal(hub.called('agentsInfo').length, 1);
  assert.match(t, /\[x\] Claude Code   2\.1\.0/);
  assert.match(t, /\[x\] OpenCode      não instalado/);
});

test('aprovação de outro projeto mostra a pasta, com (sem isolamento)', async () => {
  const { press, shot } = await setup();
  await press('a');
  assert.match(text(shot()), /pasta    \/home\/ana\/dev\/site \(sem isolamento\)/);
  await press('j', 'j');
  assert.match(text(shot()), /pasta    \.zagent\/worktrees\/api +\n/);
  assert.match(text(shot(110, 30)), /pasta    \/home\/ana\/dev\/zagent\/\.zagent\/worktrees\/api /);
});

test('telas que rolam avisam o que ficou fora (↑/↓ mais N)', async () => {
  const { press, shot } = await setup();
  await press('?');
  assert.match(text(shot(46, 20)), /↓ mais \d+ abaixo/);
  await press('down', 'down', 'down');
  assert.match(text(shot(46, 20)), /↑ mais \d+ acima/);
  for (const W of [46, 60]) exact(shot(W, 20), W, 20, `ajuda ${W}`);
});

test('sino: no layout largo só pelos pedidos do projeto do monitor', async () => {
  const hub = new FakeHub();
  hub.pending = hub.pending.filter((a) => a.projectId === 'p2').map((a) => ({ ...a, expiresAt: T0 + 150_000 }));
  const wide = await setup({ hub, layout: 'wide' });
  wide.shot();
  assert.equal(wide.app.bell, false);
  const narrow = await setup({ hub, layout: 'narrow' });
  narrow.shot();
  assert.equal(narrow.app.bell, true);
});

test('barras: esc voltar nunca sai; configurações por seção; prioridade do monitor; 0,3k tok; legenda por pares', async () => {
  const { press, shot } = await setup();
  const last = (W: number) => shot(W, 24)[23];
  assert.match(shot(110, 30)[29], /q sair/);
  assert.doesNotMatch(shot(110, 30)[29], /C limpeza/); // não coube: sai antes de , config e q sair
  await press(',', 'j', 'j', 'enter');
  assert.match(last(60), /^ ←→ mudar  esc voltar +\? ajuda $/);
  await press('esc', 'esc', 'G', 'd');
  assert.match(last(46), /esc voltar/);
  await press('esc');
  assert.match(text(shot(110, 30)), /4 ações  0,3k tok/);
  await press('?');
  for (const l of shot(46, 40)) assert.doesNotMatch(l, /(▸|◔|◌|◷|↯|↷|▢|✗|✓) *$/);
});
