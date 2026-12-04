// Configurações v2: validação campo a campo, migração do v1 e gravação.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_SETTINGS, validateSettings } from '../../src/core/settings/schema';
import { loadSettings, saveSettings } from '../../src/core/settings/store';

const tmp = () => mkdtempSync(join(tmpdir(), 'zagent-settings-'));
const posix = process.platform !== 'win32';

test('sem arquivo: padrão, sem aviso', () => {
  const r = loadSettings(tmp());
  assert.deepEqual(r.settings, DEFAULT_SETTINGS);
  assert.deepEqual(r.warnings, []);
});

test('campo inválido volta ao padrão e gera aviso; o resto fica', () => {
  const r = validateSettings({
    ...DEFAULT_SETTINGS,
    workers: { commands: 'tudo', maxConcurrent: 99, isolate: false },
    guard: { ...DEFAULT_SETTINGS.guard, approvalTimeoutSec: 5 },
    ui: 'x',
  });
  assert.equal(r.settings.workers.commands, 'guarded');
  assert.equal(r.settings.workers.maxConcurrent, 4);
  assert.equal(r.settings.workers.isolate, false);
  assert.equal(r.settings.guard.approvalTimeoutSec, 600);
  assert.deepEqual(r.settings.ui, DEFAULT_SETTINGS.ui);
  assert.equal(r.warnings.length, 4);
  assert.ok(r.warnings.some((w) => w.startsWith('workers.maxConcurrent')));
});

test('modelo com caractere de shell e agente desconhecido saem', () => {
  const r = validateSettings({
    ...DEFAULT_SETTINGS,
    agents: { ...DEFAULT_SETTINGS.agents, models: { claude: { worker: 'sonnet; rm -rf /' }, outro: { main: 'x' } } },
  });
  assert.equal(r.settings.agents.models.claude?.worker, undefined);
  assert.ok(!('outro' in r.settings.agents.models));
  assert.ok(r.warnings.length >= 2);
});

test('defaultWorker de agente desativado vira "same"', () => {
  const r = validateSettings({ ...DEFAULT_SETTINGS, agents: { ...DEFAULT_SETTINGS.agents, enabled: ['claude'], defaultWorker: 'opencode' } });
  assert.equal(r.settings.agents.defaultWorker, 'same');
  assert.equal(r.warnings.length, 1);
});

test('migra o v1, guarda cópia e grava v2', { skip: !posix }, () => {
  const home = tmp();
  const v1 = { workspace: '/x', mainAgent: 'opencode', workerAgent: 'claude', workerModel: 'sonnet', workerPermission: 'safe', maxConcurrent: 6, isolate: true };
  writeFileSync(join(home, 'settings.json'), JSON.stringify(v1));
  const r = loadSettings(home);
  assert.equal(r.settings.agents.defaultMain, 'opencode');
  assert.equal(r.settings.agents.defaultWorker, 'claude');
  assert.deepEqual(r.settings.agents.models.claude, { worker: 'sonnet' });
  assert.equal(r.settings.workers.commands, 'none');
  assert.equal(r.settings.workers.maxConcurrent, 6);
  assert.ok(!('workspace' in r.settings));
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'settings.v1.json'), 'utf8')), v1);
  assert.equal(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).version, 2);
  assert.equal(statSync(join(home, 'settings.json')).mode & 0o777, 0o600);
  // Segunda leitura: já é v2, sem aviso.
  assert.deepEqual(loadSettings(home).warnings, []);
});

test('workerPermission full → política auto; standard → revisão', () => {
  for (const [perm, policy] of [['full', 'auto'], ['standard', 'review']] as const) {
    const home = tmp();
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ workerPermission: perm }));
    assert.equal(loadSettings(home).settings.guard.policy, policy);
  }
});

test('saveSettings valida, grava 0600 em pasta 0700 e não deixa .tmp', { skip: !posix }, () => {
  const home = join(tmp(), 'novo');
  const r = saveSettings({ ...DEFAULT_SETTINGS, ui: { ...DEFAULT_SETTINGS.ui, theme: 'ok-1' } }, home);
  assert.equal(r.settings.ui.theme, 'ok-1');
  assert.equal(statSync(home).mode & 0o777, 0o700);
  assert.equal(statSync(join(home, 'settings.json')).mode & 0o777, 0o600);
  assert.deepEqual(loadSettings(home).settings, r.settings);
  assert.ok(!existsSync(join(home, 'settings.json.tmp')));
});

test('JSON quebrado: padrão com aviso', () => {
  const home = tmp();
  writeFileSync(join(home, 'settings.json'), '{');
  const r = loadSettings(home);
  assert.deepEqual(r.settings, DEFAULT_SETTINGS);
  assert.equal(r.warnings.length, 1);
});
