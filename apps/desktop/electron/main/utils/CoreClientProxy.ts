import { IpcClient } from './IpcClient';
import type { WsClient } from './WsClient';
import type { SendOutcome } from './runRequests';

export interface ICoreClient {
  init(
    listeners: Record<string, (response: any) => void>,
    onDisconnect?: () => void,
    onReconnect?: () => void
  ): Promise<void>;
  /** 'queued' when not connected: the message goes out once it is. */
  send(event: string, payload: any): SendOutcome;
}

// Wraps the static IpcClient in the ICoreClient interface
const localClient: ICoreClient = {
  init: (listeners, onDisconnect, onReconnect) => IpcClient.init(listeners, onDisconnect, onReconnect),
  send: (event, payload) => IpcClient.send(event, payload),
};

let active: ICoreClient = localClient;
let activeWsClient: WsClient | null = null;

export const CoreClientProxy = {
  send(event: string, payload: any): SendOutcome {
    return active.send(event, payload);
  },

  /** True while the Desktop works against a remote Core or Server (the local IPC
   *  connection stays open for local-only requests). */
  isRemote(): boolean {
    return active !== localClient;
  },

  async switchToLocal(
    listeners: Record<string, (response: any) => void>,
    onDisconnect?: () => void,
    onReconnect?: () => void
  ): Promise<void> {
    if (activeWsClient) {
      activeWsClient.disconnect();
      activeWsClient = null;
    }
    active = localClient;
    await active.init(listeners, onDisconnect, onReconnect);
  },

  async switchToRemote(
    wsClient: WsClient,
    listeners: Record<string, (response: any) => void>,
    onDisconnect?: () => void,
    onReconnect?: () => void
  ): Promise<void> {
    if (activeWsClient) {
      activeWsClient.disconnect();
      activeWsClient = null;
    }
    // Init before swapping active — if it throws, active stays on local IPC
    await wsClient.init(listeners, onDisconnect, onReconnect);
    activeWsClient = wsClient;
    active = wsClient;
  },
};
