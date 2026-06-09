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

export async function getLocalMedia(prefs: DevicePrefs = {}): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('This browser cannot access a camera or microphone.');
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: withDevice(AUDIO_BASE, prefs.micId),
      video: withDevice(VIDEO_BASE, prefs.camId),
    });
  } catch (err) {
    // A remembered device may be unplugged — fall back to the defaults.
    if (prefs.micId || prefs.camId) {
      return navigator.mediaDevices.getUserMedia({ audio: AUDIO_BASE, video: VIDEO_BASE });
    }
    throw err;
  }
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
