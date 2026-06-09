import type { ClientMessage, ServerMessage } from '../shared/messages';

type MessageHandler = (msg: ServerMessage) => void;

/**
 * Thin typed WebSocket client for the signaling contract. One connection per
 * Peer, kept open for the whole call (the server pings to keep it alive).
 */
export class Signaling {
  private readonly ws: WebSocket;
  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly closeHandlers = new Set<() => void>();
  readonly ready: Promise<void>;

  constructor(path = '/ws') {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    this.ws = new WebSocket(`${proto}//${location.host}${path}`);

    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true });
      this.ws.addEventListener(
        'error',
        () => reject(new Error('Could not reach the signaling server.')),
        { once: true },
      );
    });

    this.ws.addEventListener('message', (ev: MessageEvent) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(ev.data as string) as ServerMessage;
      } catch {
        return;
      }
      for (const handler of this.messageHandlers) handler(msg);
    });

    this.ws.addEventListener('close', () => {
      for (const handler of this.closeHandlers) handler();
    });
  }

  onMessage(handler: MessageHandler): void {
    this.messageHandlers.add(handler);
  }

  onClose(handler: () => void): void {
    this.closeHandlers.add(handler);
  }

  send(msg: ClientMessage): void {
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  close(): void {
    this.ws.close();
  }
}
