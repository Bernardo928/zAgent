// HubApi no mesmo processo: Windows sem tmux (`zagent monitor` roda hub e TUI juntos) e testes.
import { Hub, type HubOptions } from './hub';

export type LocalHubApi = Hub;

/** Cria e inicia um hub no próprio processo. */
export async function startLocalHub(opts: HubOptions = {}): Promise<LocalHubApi> {
  const hub = new Hub(opts);
  await hub.start();
  return hub;
}
