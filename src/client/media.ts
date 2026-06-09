/** getUserMedia / getDisplayMedia / device-selection helpers. */

export interface DevicePrefs {
  micId?: string;
  camId?: string;
}

const AUDIO_BASE: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};
const VIDEO_BASE: MediaTrackConstraints = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  facingMode: 'user',
};

function withDevice(base: MediaTrackConstraints, deviceId?: string): MediaTrackConstraints {
  return deviceId ? { ...base, deviceId: { exact: deviceId } } : base;
}

/** Why media could not be acquired — drives the Pre-join guidance. */
export type MediaFailure = 'denied' | 'none' | 'in-use' | 'unknown';

export class MediaAccessError extends Error {
  constructor(public readonly reason: MediaFailure) {
    super(`media unavailable: ${reason}`);
  }
}

export function classifyMediaError(err: unknown): MediaFailure {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'denied';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return 'none';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return 'in-use';
  }
  return 'unknown';
}

export interface AcquiredMedia {
  stream: MediaStream;
  audio: boolean;
  video: boolean;
}

/**
 * Acquire mic+camera, degrading gracefully: a missing/busy camera falls back to
 * audio-only (and vice versa) instead of failing the whole call. Throws
 * MediaAccessError only when nothing usable could be acquired.
 */
export async function acquireLocalMedia(prefs: DevicePrefs = {}): Promise<AcquiredMedia> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new MediaAccessError('unknown');
  }
  const attempts: { audio: boolean; video: boolean; c: MediaStreamConstraints }[] = [
    {
      audio: true,
      video: true,
      c: { audio: withDevice(AUDIO_BASE, prefs.micId), video: withDevice(VIDEO_BASE, prefs.camId) },
    },
    // Remembered devices may be unplugged — same combo on defaults.
    ...(prefs.micId || prefs.camId
      ? [{ audio: true, video: true, c: { audio: AUDIO_BASE, video: VIDEO_BASE } }]
      : []),
    { audio: true, video: false, c: { audio: AUDIO_BASE } },
    { audio: false, video: true, c: { video: VIDEO_BASE } },
  ];
  let firstFailure: MediaFailure | null = null;
  for (const attempt of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(attempt.c);
      return { stream, audio: attempt.audio, video: attempt.video };
    } catch (err) {
      // Keep trying the narrower tiers even after a denial: blocking ONLY the
      // camera in the browser denies the combined request, but the audio-only
      // attempt still succeeds — the call must remain joinable without video.
      firstFailure ??= classifyMediaError(err);
    }
  }
  throw new MediaAccessError(firstFailure ?? 'unknown');
}

/** Acquire a single replacement track for a specific device. */
export async function getTrack(
  kind: 'audio' | 'video',
  deviceId: string,
): Promise<MediaStreamTrack> {
  const constraints =
    kind === 'audio'
      ? { audio: withDevice(AUDIO_BASE, deviceId) }
      : { video: withDevice(VIDEO_BASE, deviceId) };
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  return kind === 'audio' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
}

export interface DeviceLists {
  mics: MediaDeviceInfo[];
  cams: MediaDeviceInfo[];
  speakers: MediaDeviceInfo[];
}

/** Labels are only populated once a getUserMedia permission has been granted. */
export async function listDevices(): Promise<DeviceLists> {
  const all = await navigator.mediaDevices.enumerateDevices();
  return {
    mics: all.filter((d) => d.kind === 'audioinput'),
    cams: all.filter((d) => d.kind === 'videoinput'),
    speakers: all.filter((d) => d.kind === 'audiooutput'),
  };
}

/** Output (speaker) selection — unsupported on iOS Safari. */
export function supportsSpeakerSelection(): boolean {
  return 'setSinkId' in HTMLMediaElement.prototype;
}

/** Screen share is desktop-only (no getDisplayMedia on iOS Safari). */
export function supportsScreenShare(): boolean {
  return typeof navigator.mediaDevices?.getDisplayMedia === 'function';
}

export async function getScreenShare(): Promise<MediaStream> {
  return navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
}
