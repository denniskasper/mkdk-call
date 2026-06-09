import type { Signaling } from './signaling';
import type { IceServerConfig, ServerMessage } from '../shared/messages';

export interface CallOptions {
  /** Perfect-negotiation role (impolite = first joiner). */
  polite: boolean;
  iceServers: IceServerConfig[];
  signaling: Signaling;
  onRemoteStream: (stream: MediaStream) => void;
  onConnectionState: (state: RTCPeerConnectionState) => void;
  /** Debug: force traffic through TURN to validate the relay (Tier-2 test). */
  iceTransportPolicy?: RTCIceTransportPolicy;
}

/**
 * One RTCPeerConnection driven by the WebRTC "perfect negotiation" pattern.
 * Handles glare and mid-call renegotiation (e.g. screen-share track swaps)
 * symmetrically: the impolite peer wins offer collisions, the polite peer rolls
 * back. ICE candidates that arrive before the remote description are queued.
 */
export class Call {
  readonly pc: RTCPeerConnection;
  private makingOffer = false;
  private ignoreOffer = false;
  private readonly remoteStream = new MediaStream();
  private readonly pendingCandidates: RTCIceCandidateInit[] = [];
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(private readonly opts: CallOptions) {
    this.pc = new RTCPeerConnection({
      iceServers: opts.iceServers as RTCIceServer[],
      iceTransportPolicy: opts.iceTransportPolicy,
    });

    this.pc.addEventListener('negotiationneeded', () => {
      void this.onNegotiationNeeded();
    });

    this.pc.addEventListener('icecandidate', ({ candidate }) => {
      if (candidate) {
        opts.signaling.send({ type: 'candidate', candidate: candidate.toJSON() });
      }
    });

    this.pc.addEventListener('track', (ev: RTCTrackEvent) => {
      this.remoteStream.addTrack(ev.track);
      opts.onRemoteStream(this.remoteStream);
    });

    this.pc.addEventListener('connectionstatechange', () => {
      const state = this.pc.connectionState;
      opts.onConnectionState(state);
      if (state === 'connected') {
        this.clearRestartTimer();
      } else if (state === 'failed') {
        this.restartIceIfImpolite();
      } else if (state === 'disconnected') {
        // 'disconnected' frequently self-heals; only restart if it persists.
        this.clearRestartTimer();
        this.restartTimer = setTimeout(() => {
          if (this.pc.connectionState === 'disconnected') this.restartIceIfImpolite();
        }, 3000);
      }
    });
  }

  private async onNegotiationNeeded(): Promise<void> {
    try {
      this.makingOffer = true;
      await this.pc.setLocalDescription();
      if (this.pc.localDescription) {
        this.opts.signaling.send({ type: 'description', description: this.pc.localDescription });
      }
    } catch (err) {
      console.error('[call] negotiation failed', err);
    } finally {
      this.makingOffer = false;
    }
  }

  /** Add local media; triggers negotiation (an offer) automatically. */
  addStream(stream: MediaStream): void {
    for (const track of stream.getTracks()) {
      this.pc.addTrack(track, stream);
    }
  }

  /** Route an inbound signaling message (description or candidate) into the pc. */
  async handleSignal(msg: ServerMessage): Promise<void> {
    try {
      if (msg.type === 'description') {
        const description = msg.description;
        const offerCollision =
          description.type === 'offer' &&
          (this.makingOffer || this.pc.signalingState !== 'stable');
        this.ignoreOffer = !this.opts.polite && offerCollision;
        if (this.ignoreOffer) return;

        await this.pc.setRemoteDescription(description);
        await this.flushCandidates();

        if (description.type === 'offer') {
          await this.pc.setLocalDescription();
          if (this.pc.localDescription) {
            this.opts.signaling.send({ type: 'description', description: this.pc.localDescription });
          }
        }
      } else if (msg.type === 'candidate' && msg.candidate) {
        if (!this.pc.remoteDescription) {
          this.pendingCandidates.push(msg.candidate);
        } else {
          await this.addCandidate(msg.candidate);
        }
      }
    } catch (err) {
      console.error('[call] failed to handle signal', err);
    }
  }

  private async flushCandidates(): Promise<void> {
    const queued = this.pendingCandidates.splice(0);
    for (const candidate of queued) {
      await this.addCandidate(candidate);
    }
  }

  private async addCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    try {
      await this.pc.addIceCandidate(candidate);
    } catch (err) {
      if (!this.ignoreOffer) throw err;
    }
  }

  /**
   * Swap the outgoing video track without a full renegotiation when possible
   * (replaceTrack). Used for screen share and camera toggle. Phase 3.
   */
  async replaceVideoTrack(track: MediaStreamTrack | null): Promise<void> {
    const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
    if (sender) {
      await sender.replaceTrack(track);
    }
  }

  /**
   * Auto-reconnect after a network blip. Only the impolite peer initiates the
   * ICE restart (one initiator avoids duplicate offers); restartIce() triggers
   * negotiationneeded, which sends a fresh offer through the same path.
   */
  private restartIceIfImpolite(): void {
    if (this.closed || this.opts.polite) return;
    this.pc.restartIce();
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  close(): void {
    this.closed = true;
    this.clearRestartTimer();
    for (const sender of this.pc.getSenders()) {
      sender.track?.stop();
    }
    this.pc.close();
  }
}
