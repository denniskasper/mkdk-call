import type { WebSocket } from 'ws';

/**
 * In-memory room registry. A room is keyed by Call ID and holds at most two
 * Peers. There is no persistence — rooms exist only while at least one Peer is
 * connected. The server never inspects SDP; it only pairs Peers and relays.
 */

export const MAX_PEERS = 2;

export interface Peer {
  ws: WebSocket;
  /** Perfect-negotiation role: the first Peer to join is impolite (false). */
  polite: boolean;
}

export type JoinResult = { ok: true; peer: Peer } | { ok: false; reason: 'full' };

export class Rooms {
  private readonly rooms = new Map<string, Set<Peer>>();

  join(callId: string, ws: WebSocket): JoinResult {
    let room = this.rooms.get(callId);
    if (!room) {
      room = new Set<Peer>();
      this.rooms.set(callId, room);
    }
    if (room.size >= MAX_PEERS) {
      return { ok: false, reason: 'full' };
    }
    // First Peer in the room is impolite (polite=false); the second is polite.
    const peer: Peer = { ws, polite: room.size > 0 };
    room.add(peer);
    return { ok: true, peer };
  }

  /** The other Peer sharing this room, if one is present. */
  other(callId: string, peer: Peer): Peer | undefined {
    const room = this.rooms.get(callId);
    if (!room) return undefined;
    for (const candidate of room) {
      if (candidate !== peer) return candidate;
    }
    return undefined;
  }

  /** Remove a Peer; returns the Peer left behind (to notify), if any. */
  leave(callId: string, peer: Peer): Peer | undefined {
    const room = this.rooms.get(callId);
    if (!room) return undefined;
    const remaining = this.other(callId, peer);
    room.delete(peer);
    if (room.size === 0) {
      this.rooms.delete(callId);
    }
    return remaining;
  }

  size(callId: string): number {
    return this.rooms.get(callId)?.size ?? 0;
  }

  get roomCount(): number {
    return this.rooms.size;
  }
}
