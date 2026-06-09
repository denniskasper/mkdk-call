import type { Signaling } from './signaling';
import type { IceServerConfig, ServerMessage } from '../shared/messages';

export type QualityPreset = 'auto' | 'saver' | 'hd';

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

  /** Swap the outgoing audio track (device picker mid-call switch). */
  async replaceAudioTrack(track: MediaStreamTrack | null): Promise<void> {
    const sender = this.pc.getSenders().find((s) => s.track?.kind === 'audio');
    if (sender) {
      await sender.replaceTrack(track);
    }
  }

  /**
   * Apply a quality preset to the outgoing video (backlog #6): a bitrate cap
   * and downscale for Saver, a high cap for HD, no caps for Auto. Encodings
   * only exist once negotiation has run — callers re-apply on `connected`.
   */
  async applyQualityPreset(preset: QualityPreset): Promise<void> {
    const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
    if (!sender) return;
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) return;
    for (const enc of params.encodings) {
      if (preset === 'saver') {
        enc.maxBitrate = 300_000;
        enc.scaleResolutionDownBy = 2;
      } else if (preset === 'hd') {
        enc.maxBitrate = 2_500_000;
        delete enc.scaleResolutionDownBy;
      } else {
        delete enc.maxBitrate;
        delete enc.scaleResolutionDownBy;
      }
    }
    try {
      await sender.setParameters(params);
    } catch (err) {
      console.warn('[call] setParameters failed', err);
    }
    // Best-effort capture-side hint; screen-share tracks are left alone.
    const track = sender.track;
    if (track && track.label && !track.label.toLowerCase().includes('screen')) {
      const constraints: MediaTrackConstraints =
        preset === 'saver'
          ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 15 } }
          : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
      await track.applyConstraints(constraints).catch(() => {});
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

  /**
   * Safety number (threat model B): a short code derived from BOTH DTLS
   * certificate fingerprints. Each Peer hashes the sorted pair, so an honest
   * call shows the same code on both screens, while a signaling-server MITM
   * (terminating two different DTLS sessions) produces two different codes.
   * Humans compare verbally — that comparison is the detection.
   */
  async safetyCode(): Promise<SafetyCode | null> {
    let localFp: string | undefined;
    let remoteFp: string | undefined;
    try {
      const stats = await this.pc.getStats();
      // Prefer the certificates the DTLS transport actually negotiated.
      stats.forEach((r: { type?: string; localCertificateId?: string; remoteCertificateId?: string }) => {
        if (r.type === 'transport' && r.localCertificateId && r.remoteCertificateId) {
          localFp ??= (stats.get(r.localCertificateId) as { fingerprint?: string })?.fingerprint;
          remoteFp ??= (stats.get(r.remoteCertificateId) as { fingerprint?: string })?.fingerprint;
        }
      });
    } catch {
      /* fall back to SDP below */
    }
    localFp ??= sdpFingerprint(this.pc.localDescription?.sdp);
    remoteFp ??= sdpFingerprint(this.pc.remoteDescription?.sdp);
    if (!localFp || !remoteFp) return null;

    const canon = [localFp, remoteFp]
      .map((f) => f.replace(/[^0-9a-fA-F]/g, '').toUpperCase())
      .sort()
      .join('|');
    const digest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canon)),
    );
    const emoji = Array.from(digest.slice(0, 6), (b) => SAFETY_EMOJI[b & 63]).join(' ');
    let n = 0n;
    for (const b of digest.slice(6, 12)) n = (n << 8n) | BigInt(b);
    const digits = (n % 1000000000000n).toString().padStart(12, '0');
    return { emoji, digits: `${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8)}` };
  }
}

export interface SafetyCode {
  emoji: string;
  digits: string;
}

function sdpFingerprint(sdp: string | undefined): string | undefined {
  return sdp?.match(/^a=fingerprint:\S+\s+(\S+)/m)?.[1];
}

/** 64 visually distinct emoji (6 bits each) for the verbal comparison. */
const SAFETY_EMOJI = [
  '🐶', '🐱', '🦊', '🐻', '🐼', '🦁', '🐯', '🐮',
  '🐷', '🐸', '🐵', '🐔', '🐧', '🦆', '🦉', '🐴',
  '🦄', '🐝', '🦋', '🐢', '🐙', '🦀', '🐠', '🐳',
  '🌵', '🌳', '🍀', '🌻', '🌹', '🍄', '🌍', '🌙',
  '⭐', '⚡', '🔥', '🌈', '❄️', '☂️', '🍎', '🍌',
  '🍇', '🍓', '🍒', '🥕', '🌽', '🍕', '🎂', '☕',
  '⚽', '🏀', '🎲', '🎸', '🎺', '🥁', '🚗', '🚲',
  '✈️', '🚀', '⚓', '🔑', '🔔', '🎁', '📌', '✂️',
];
