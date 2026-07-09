import type { Signaling } from './signaling';
import type { IceServerConfig, ServerMessage } from '../shared/messages';

export type QualityPreset = 'auto' | 'saver' | 'hd';

export interface CallOptions {
  /** Perfect-negotiation role (impolite = first joiner). */
  polite: boolean;
  iceServers: IceServerConfig[];
  signaling: Signaling;
  onRemoteStream: (stream: MediaStream) => void;
  /** The other Peer's Screen Share track (fixed slot 2, ADR-0007). Fires on
   * (re)arrival; mute/unmute on the track signal share stop/restart. */
  onScreenTrack?: (track: MediaStreamTrack) => void;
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
  private lastPreset: QualityPreset = 'auto';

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
      // Fixed slots (ADR-0007): the second video m-line is the Screen Share;
      // voice + camera accumulate in the remote stream as before.
      const video = this.videoTransceivers();
      if (ev.track.kind === 'video' && video.length > 1 && ev.transceiver === video[1]) {
        opts.onScreenTrack?.(ev.track);
        return;
      }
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
    // Fixed slots (ADR-0007): the camera slot must exist even for an
    // audio-only Peer, so the *second* video slot is unambiguously the
    // screen. addTrack above reuses a transceiver from a remote offer;
    // only create the trackless slot when no video m-line exists at all.
    if (this.videoTransceivers().length === 0) {
      this.pc.addTransceiver('video');
    }
  }

  /** Video transceivers in m-line order: [0] = camera, [1] = screen. */
  private videoTransceivers(): RTCRtpTransceiver[] {
    return this.pc.getTransceivers().filter((t) => t.receiver.track.kind === 'video');
  }

  /** A Screen Share is being sent right now (drives the bitrate split). */
  private get sharing(): boolean {
    return !!this.videoTransceivers()[1]?.sender.track;
  }

  /**
   * Start/stop sending the screen on the fixed second video slot (ADR-0007).
   * The slot is created by whoever shares first and reused in both directions;
   * stopping sends nothing (receiver sees the track mute) but keeps receiving.
   * Callers re-apply the quality preset afterwards for the bitrate split.
   */
  async setScreenTrack(track: MediaStreamTrack | null): Promise<void> {
    const video = this.videoTransceivers();
    const screen = video[1];
    if (track) {
      track.contentHint = 'detail'; // text legibility over motion
      if (screen) {
        await screen.sender.replaceTrack(track);
        screen.direction = 'sendrecv';
      } else if (video[0]) {
        this.pc.addTransceiver(track, { direction: 'sendrecv' });
      }
      // No camera slot yet means no negotiation yet — the caller re-attaches
      // the share once the connection is set up.
    } else if (screen) {
      await screen.sender.replaceTrack(null);
      screen.direction = 'recvonly';
    }
  }

  /** Route an inbound signaling message (description or candidate) into the pc. */
  async handleSignal(msg: ServerMessage): Promise<void> {
    try {
      if (msg.type === 'description') {
        const description = msg.description;
        const offerCollision =
          description.type === 'offer' && (this.makingOffer || this.pc.signalingState !== 'stable');
        this.ignoreOffer = !this.opts.polite && offerCollision;
        if (this.ignoreOffer) return;

        await this.pc.setRemoteDescription(description);
        await this.flushCandidates();

        if (description.type === 'offer') {
          await this.pc.setLocalDescription();
          if (this.pc.localDescription) {
            this.opts.signaling.send({
              type: 'description',
              description: this.pc.localDescription,
            });
          }
        } else {
          // Renegotiation settled (e.g. a share slot appeared) — encodings for
          // new senders exist only now, so re-apply the bitrate policy.
          void this.applyQualityPreset(this.lastPreset);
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
   * Swap the outgoing *camera* track without renegotiation (replaceTrack) —
   * device switches and Background Blur. Sharing never touches this slot.
   */
  async replaceVideoTrack(track: MediaStreamTrack | null): Promise<void> {
    const camera = this.videoTransceivers()[0];
    if (camera) {
      await camera.sender.replaceTrack(track);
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
   * only exist once negotiation has run — callers re-apply on `connected`,
   * and the Call re-applies after each renegotiation (share start/stop).
   *
   * While a Screen Share is active the split changes (backlog #11): the
   * camera self-caps to thumbnail quality — it is only displayed as a PiP —
   * so the screen gets the bandwidth; Saver additionally caps the screen.
   */
  async applyQualityPreset(preset: QualityPreset): Promise<void> {
    this.lastPreset = preset;
    const [camera, screen] = this.videoTransceivers();
    const sharing = this.sharing;

    if (camera?.sender.track) {
      await setEncodings(camera.sender, (enc) => {
        if (sharing) {
          enc.maxBitrate = 200_000;
          enc.scaleResolutionDownBy = 2;
        } else if (preset === 'saver') {
          enc.maxBitrate = 300_000;
          enc.scaleResolutionDownBy = 2;
        } else if (preset === 'hd') {
          enc.maxBitrate = 2_500_000;
          delete enc.scaleResolutionDownBy;
        } else {
          delete enc.maxBitrate;
          delete enc.scaleResolutionDownBy;
        }
      });
      // Best-effort capture-side hint. The camera slot never carries a
      // screen (ADR-0007); with blur the track is a canvas capture where
      // constraints are a no-op — the source hint is applied in main.ts.
      const constraints: MediaTrackConstraints =
        preset === 'saver'
          ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 15 } }
          : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
      await camera.sender.track.applyConstraints(constraints).catch(() => {});
    }

    if (screen?.sender.track) {
      await setEncodings(screen.sender, (enc) => {
        if (preset === 'saver') enc.maxBitrate = 1_000_000;
        else delete enc.maxBitrate;
      });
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
      stats.forEach(
        (r: { type?: string; localCertificateId?: string; remoteCertificateId?: string }) => {
          if (r.type === 'transport' && r.localCertificateId && r.remoteCertificateId) {
            localFp ??= (stats.get(r.localCertificateId) as { fingerprint?: string })?.fingerprint;
            remoteFp ??= (stats.get(r.remoteCertificateId) as { fingerprint?: string })
              ?.fingerprint;
          }
        },
      );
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

/** Mutate a sender's encodings (no-op until negotiation has created them). */
async function setEncodings(
  sender: RTCRtpSender,
  mutate: (enc: RTCRtpEncodingParameters) => void,
): Promise<void> {
  const params = sender.getParameters();
  if (!params.encodings || params.encodings.length === 0) return;
  for (const enc of params.encodings) mutate(enc);
  try {
    await sender.setParameters(params);
  } catch (err) {
    console.warn('[call] setParameters failed', err);
  }
}

/** 64 visually distinct emoji (6 bits each) for the verbal comparison. */
const SAFETY_EMOJI = [
  '🐶',
  '🐱',
  '🦊',
  '🐻',
  '🐼',
  '🦁',
  '🐯',
  '🐮',
  '🐷',
  '🐸',
  '🐵',
  '🐔',
  '🐧',
  '🦆',
  '🦉',
  '🐴',
  '🦄',
  '🐝',
  '🦋',
  '🐢',
  '🐙',
  '🦀',
  '🐠',
  '🐳',
  '🌵',
  '🌳',
  '🍀',
  '🌻',
  '🌹',
  '🍄',
  '🌍',
  '🌙',
  '⭐',
  '⚡',
  '🔥',
  '🌈',
  '❄️',
  '☂️',
  '🍎',
  '🍌',
  '🍇',
  '🍓',
  '🍒',
  '🥕',
  '🌽',
  '🍕',
  '🎂',
  '☕',
  '⚽',
  '🏀',
  '🎲',
  '🎸',
  '🎺',
  '🥁',
  '🚗',
  '🚲',
  '✈️',
  '🚀',
  '⚓',
  '🔑',
  '🔔',
  '🎁',
  '📌',
  '✂️',
];
