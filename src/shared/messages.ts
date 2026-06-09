/**
 * The signaling message contract — the swappable seam from ADR-0001.
 * JSON over a single WebSocket per Peer. The server is a dumb relay between the
 * two Peers in a room and never inspects the WebRTC payloads.
 *
 * `description` carries both offers and answers (distinguished by
 * `description.type`), matching the WebRTC "perfect negotiation" pattern.
 */

export type CallId = string;

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** Client → Server */
export type ClientMessage =
  | { type: 'join'; callId: CallId; passphrase?: string }
  | { type: 'description'; description: RTCSessionDescriptionInit }
  | { type: 'candidate'; candidate: RTCIceCandidateInit | null }
  | { type: 'bye' };

/** Server → Client */
export type ServerMessage =
  | { type: 'joined'; polite: boolean; iceServers: IceServerConfig[] }
  | { type: 'peer-joined' }
  | { type: 'peer-left' }
  | { type: 'full' }
  // reasons: 'invalid-call-id' | 'passphrase-required' (ADR-0005 gate)
  | { type: 'error'; reason: string }
  | { type: 'description'; description: RTCSessionDescriptionInit }
  | { type: 'candidate'; candidate: RTCIceCandidateInit | null };

/** Messages relayed verbatim to the other Peer (everything that isn't control). */
export const RELAY_TYPES = new Set(['description', 'candidate']);

/** Call IDs are client-generated, high-entropy, URL-safe tokens. */
export const CALL_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
