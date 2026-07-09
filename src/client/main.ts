import './style.css';

import { Signaling } from './signaling';
import { Call, type QualityPreset, type SafetyCode } from './call';
import {
  acquireLocalMedia,
  getScreenShare,
  getTrack,
  listDevices,
  MediaAccessError,
  supportsScreenShare,
  supportsSpeakerSelection,
  type MediaFailure,
} from './media';
import { primeRing, ringPeerJoined, stopRing } from './ring';
import { CALL_ID_RE, type IceServerConfig, type ServerMessage } from '../shared/messages';
// Type-only: the blur module (WASM + model) is lazy-loaded on first enable.
import type { BlurPipeline } from './blur';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const ui = {
  app: el('app'),
  themeToggle: el<HTMLButtonElement>('themeToggle'),
  landing: el('landing'),
  createCall: el<HTMLButtonElement>('createCall'),
  prejoin: el('prejoin'),
  previewVideo: el<HTMLVideoElement>('previewVideo'),
  previewOff: el('previewOff'),
  previewOffText: el('previewOffText'),
  retryCamera: el<HTMLButtonElement>('retryCamera'),
  mediaError: el('mediaError'),
  mediaErrorTitle: el('mediaErrorTitle'),
  mediaErrorText: el('mediaErrorText'),
  retryMedia: el<HTMLButtonElement>('retryMedia'),
  preMic: el<HTMLButtonElement>('preMic'),
  preCam: el<HTMLButtonElement>('preCam'),
  passRow: el('passRow'),
  passInput: el<HTMLInputElement>('passInput'),
  passToggle: el<HTMLButtonElement>('passToggle'),
  joinCall: el<HTMLButtonElement>('joinCall'),
  call: el('call'),
  stage: el('stage'),
  remoteVideo: el<HTMLVideoElement>('remoteVideo'),
  remoteScreen: el<HTMLVideoElement>('remoteScreen'),
  localVideo: el<HTMLVideoElement>('localVideo'),
  status: el('status'),
  statusText: document.querySelector('#status .status-text') as HTMLElement,
  waiting: el('waiting'),
  callLink: el<HTMLInputElement>('callLink'),
  copyLink: el<HTMLButtonElement>('copyLink'),
  toggleMic: el<HTMLButtonElement>('toggleMic'),
  toggleCam: el<HTMLButtonElement>('toggleCam'),
  shareScreen: el<HTMLButtonElement>('shareScreen'),
  settingsBtn: el<HTMLButtonElement>('settingsBtn'),
  settingsPanel: el('settingsPanel'),
  verifyChip: el<HTMLButtonElement>('verifyChip'),
  verifyChipText: el('verifyChipText'),
  verifyOverlay: el('verifyOverlay'),
  verifyEmoji: el('verifyEmoji'),
  verifyDigits: el('verifyDigits'),
  verifyMatch: el<HTMLButtonElement>('verifyMatch'),
  verifyClose: el<HTMLButtonElement>('verifyClose'),
  statsPanel: el('statsPanel'),
  statBitrate: el('statBitrate'),
  statData: el('statData'),
  statRtt: el('statRtt'),
  statLoss: el('statLoss'),
  statPath: el('statPath'),
  hangup: el<HTMLButtonElement>('hangup'),
  toast: el('toast'),
  appVersion: el('appVersion'),
};

// Semver from package.json, injected at build time.
ui.appVersion.textContent = `v${__APP_VERSION__}`;

function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function lsSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

// ── State ───────────────────────────────────────────────────────────────────
let signaling: Signaling | null = null;
let call: Call | null = null;
let localStream: MediaStream | null = null;
let localMediaPromise: Promise<MediaStream> | null = null;
let peerConfig: { polite: boolean; iceServers: IceServerConfig[] } | null = null;
let signalChain: Promise<void> = Promise.resolve();
let pendingCallId: string | null = null;
// Passphrase (ADR-0005): from the Call Link, the Pre-join field, or localStorage.
let linkPassphrase: string | null = null;
let attemptedPassphrase: string | undefined;
let screenStream: MediaStream | null = null;
// Background Blur (backlog #10): while active, localStream carries the
// processed canvas track and the raw camera lives inside the pipeline.
let blurPipeline: BlurPipeline | null = null;
let rawCameraTrack: MediaStreamTrack | null = null;
let blurBusy = false;
let idleTimer: number | undefined;
let safety: SafetyCode | null = null;
// When this Peer entered Waiting — gates the open-tab ring (backlog #7).
let waitingSince = 0;

// Debug flag (?relay): force ICE through TURN to validate the relay path.
const FORCE_RELAY = new URLSearchParams(location.search).has('relay');

// ── Theme ─────────────────────────────────────────────────────────────────────
ui.themeToggle.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('mkdk-theme', next);
  } catch {
    /* private mode — fall back to system */
  }
});

// ── Screens ───────────────────────────────────────────────────────────────────
function showScreen(name: 'landing' | 'prejoin' | 'call'): void {
  ui.landing.classList.toggle('is-hidden', name !== 'landing');
  ui.prejoin.classList.toggle('is-hidden', name !== 'prejoin');
  ui.call.classList.toggle('is-hidden', name !== 'call');
  ui.app.dataset.screen = name;
}

// ── Status / toast ──────────────────────────────────────────────────────────────
const STATUS_TEXT: Record<string, string> = {
  new: 'Connecting',
  connecting: 'Connecting',
  connected: 'Connected',
  disconnected: 'Reconnecting',
  failed: 'Connection lost',
  closed: 'Ended',
};

function setStatus(state: string): void {
  ui.status.dataset.state = state;
  ui.statusText.textContent = STATUS_TEXT[state] ?? state;
}

let toastTimer: number | undefined;
function toast(message: string): void {
  ui.toast.textContent = message;
  ui.toast.classList.remove('is-hidden');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => ui.toast.classList.add('is-hidden'), 4000);
}

// ── Mic / camera (shared by Pre-join and in-call) ─────────────────────────────
function syncMicButtons(muted: boolean): void {
  ui.toggleMic.setAttribute('aria-pressed', String(muted));
  ui.preMic.setAttribute('aria-pressed', String(muted));
}
function syncCamButtons(off: boolean): void {
  ui.toggleCam.setAttribute('aria-pressed', String(off));
  ui.preCam.setAttribute('aria-pressed', String(off));
  ui.previewOff.classList.toggle('is-hidden', !off);
}
function toggleMic(): void {
  const track = localStream?.getAudioTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  syncMicButtons(!track.enabled);
}
function toggleCam(): void {
  const track = localStream?.getVideoTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  // With blur on, also stop the raw camera (light off) and the per-frame work.
  blurPipeline?.setEnabled(track.enabled);
  syncCamButtons(!track.enabled);
}

// ── Media ───────────────────────────────────────────────────────────────────────
function ensureLocalMedia(): Promise<MediaStream> {
  if (localStream) return Promise.resolve(localStream);
  if (!localMediaPromise) {
    localMediaPromise = acquireLocalMedia({
      micId: lsGet('mkdk-mic') ?? undefined,
      camId: lsGet('mkdk-cam') ?? undefined,
    }).then(
      (acquired) => {
        localStream = acquired.stream;
        return acquired.stream;
      },
      (err: unknown) => {
        localMediaPromise = null; // allow a retry to re-prompt
        throw err;
      },
    );
  }
  return localMediaPromise;
}

// ── Device pickers (backlog #4) ──────────────────────────────────────────────
// Two control sets share the same classes (Pre-join inline + in-call popover).
const micSelects = [...document.querySelectorAll<HTMLSelectElement>('select.mic-select')];
const camSelects = [...document.querySelectorAll<HTMLSelectElement>('select.cam-select')];
const spkSelects = [...document.querySelectorAll<HTMLSelectElement>('select.spk-select')];

function fillSelects(
  selects: HTMLSelectElement[],
  devices: MediaDeviceInfo[],
  fallbackLabel: string,
  selectedId: string | undefined,
): void {
  for (const sel of selects) {
    sel.innerHTML = '';
    // An empty dropdown is a silent failure — say it and disable the control.
    if (devices.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = `No ${fallbackLabel.toLowerCase()} found`;
      opt.disabled = true;
      opt.selected = true;
      sel.append(opt);
      sel.disabled = true;
      continue;
    }
    sel.disabled = false;
    devices.forEach((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `${fallbackLabel} ${i + 1}`;
      sel.append(opt);
    });
    if (selectedId) sel.value = selectedId;
  }
}

function currentTrackDeviceId(kind: 'audio' | 'video'): string | undefined {
  // With blur on, the stream's video track is a canvas capture (its deviceId
  // is a meaningless generated hash) — the real camera is the pipeline's source.
  const track =
    kind === 'audio'
      ? localStream?.getAudioTracks()[0]
      : (rawCameraTrack ?? localStream?.getVideoTracks()[0]);
  return track?.getSettings().deviceId;
}

async function populateDeviceSelects(): Promise<void> {
  if (!supportsSpeakerSelection()) {
    for (const row of document.querySelectorAll('.spk-setting')) row.classList.add('is-hidden');
  }
  let lists;
  try {
    lists = await listDevices();
  } catch {
    return;
  }
  fillSelects(
    micSelects,
    lists.mics,
    'Microphone',
    currentTrackDeviceId('audio') ?? lsGet('mkdk-mic') ?? undefined,
  );
  fillSelects(
    camSelects,
    lists.cams,
    'Camera',
    currentTrackDeviceId('video') ?? lsGet('mkdk-cam') ?? undefined,
  );
  fillSelects(spkSelects, lists.speakers, 'Speaker', lsGet('mkdk-spk') ?? undefined);
}

async function switchMic(deviceId: string): Promise<void> {
  if (!localStream || !deviceId) return;
  try {
    const next = await getTrack('audio', deviceId);
    const old = localStream.getAudioTracks()[0];
    next.enabled = old?.enabled ?? true; // a muted mic stays muted across the switch
    if (old) {
      localStream.removeTrack(old);
      old.stop();
    }
    localStream.addTrack(next);
    await call?.replaceAudioTrack(next);
    lsSet('mkdk-mic', deviceId);
  } catch {
    toast('Could not switch the microphone.');
  }
}

async function switchCam(deviceId: string): Promise<void> {
  if (!localStream || !deviceId) return;
  try {
    const next = await getTrack('video', deviceId);
    if (blurPipeline && rawCameraTrack) {
      // Blur on: the new camera just becomes the pipeline's source — the
      // outgoing canvas track is unchanged, nothing to replace.
      next.enabled = rawCameraTrack.enabled;
      rawCameraTrack.stop();
      rawCameraTrack = next;
      blurPipeline.setSource(next);
    } else {
      const old = localStream.getVideoTracks()[0];
      next.enabled = old?.enabled ?? true;
      if (old) {
        localStream.removeTrack(old);
        old.stop();
      }
      localStream.addTrack(next);
      // The camera slot is untouched by sharing (ADR-0007) — always swap.
      await call?.replaceVideoTrack(next);
    }
    lsSet('mkdk-cam', deviceId);
  } catch {
    toast('Could not switch the camera.');
  }
}

async function applySpeaker(deviceId: string): Promise<void> {
  if (!deviceId || !supportsSpeakerSelection()) return;
  try {
    await ui.remoteVideo.setSinkId(deviceId);
    lsSet('mkdk-spk', deviceId);
  } catch {
    toast('Could not switch the speaker.');
  }
}

for (const sel of micSelects)
  sel.addEventListener('change', () => {
    void switchMic(sel.value);
    for (const other of micSelects) other.value = sel.value;
  });
for (const sel of camSelects)
  sel.addEventListener('change', () => {
    void switchCam(sel.value);
    for (const other of camSelects) other.value = sel.value;
  });
for (const sel of spkSelects)
  sel.addEventListener('change', () => {
    void applySpeaker(sel.value);
    for (const other of spkSelects) other.value = sel.value;
  });
navigator.mediaDevices?.addEventListener?.('devicechange', () => void populateDeviceSelects());

// ── Quality presets (backlog #6) ─────────────────────────────────────────────
const qualityButtons = [...document.querySelectorAll<HTMLButtonElement>('.quality-seg button')];

function currentQuality(): QualityPreset {
  const q = lsGet('mkdk-quality');
  return q === 'saver' || q === 'hd' ? q : 'auto';
}
function syncQualityUI(q: QualityPreset): void {
  for (const btn of qualityButtons) {
    btn.setAttribute('aria-checked', String(btn.dataset.quality === q));
  }
}
/** Capture-side preset hint (mirrors call.ts). With blur on it must target the
 * pipeline's *source* camera — the outgoing canvas track has no camera. */
function captureHint(q: QualityPreset): MediaTrackConstraints {
  return q === 'saver'
    ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 15 } }
    : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
}
function setQuality(q: QualityPreset): void {
  lsSet('mkdk-quality', q);
  syncQualityUI(q);
  void call?.applyQualityPreset(q);
  void blurPipeline?.applySourceConstraints(captureHint(q));
}
for (const btn of qualityButtons) {
  btn.addEventListener('click', () => setQuality((btn.dataset.quality as QualityPreset) ?? 'auto'));
}
syncQualityUI(currentQuality());

// ── Background Blur (backlog #10, ADR-0006) ─────────────────────────────────
const blurButtons = [...document.querySelectorAll<HTMLButtonElement>('.blur-seg button')];

function syncBlurUI(on: boolean): void {
  for (const btn of blurButtons) {
    btn.setAttribute('aria-checked', String((btn.dataset.blur === 'on') === on));
  }
}

async function enableBlur(): Promise<void> {
  if (blurBusy || blurPipeline) return;
  const raw = localStream?.getVideoTracks()[0];
  if (!localStream || !raw) {
    syncBlurUI(false);
    toast('Background blur needs a working camera.');
    return;
  }
  blurBusy = true;
  syncBlurUI(true);
  try {
    const { BlurPipeline } = await import('./blur');
    const pipeline = await BlurPipeline.create(raw, { onFailure: onBlurFailure });
    // Media may have been torn down or swapped while the model loaded.
    if (!localStream || localStream.getVideoTracks()[0] !== raw) {
      pipeline.stop();
      syncBlurUI(false);
      return;
    }
    const processed = pipeline.track;
    processed.enabled = raw.enabled;
    pipeline.setEnabled(raw.enabled); // a camera that is off stays off
    localStream.removeTrack(raw);
    localStream.addTrack(processed);
    rawCameraTrack = raw;
    blurPipeline = pipeline;
    await call?.replaceVideoTrack(processed);
    void pipeline.applySourceConstraints(captureHint(currentQuality()));
    lsSet('mkdk-blur', '1');
    syncBlurUI(true);
  } catch (err) {
    console.warn('[main] background blur unavailable', err);
    lsSet('mkdk-blur', '0'); // do not retry a device that cannot do it
    syncBlurUI(false);
    toast('Background blur is not available on this device.');
  } finally {
    blurBusy = false;
  }
}

async function disableBlur(): Promise<void> {
  lsSet('mkdk-blur', '0');
  if (blurBusy || !blurPipeline || !rawCameraTrack || !localStream) {
    syncBlurUI(!!blurPipeline);
    return;
  }
  const pipeline = blurPipeline;
  const raw = rawCameraTrack;
  blurPipeline = null;
  rawCameraTrack = null;
  const processed = localStream.getVideoTracks()[0];
  if (processed) localStream.removeTrack(processed);
  localStream.addTrack(raw); // enabled-state (camera off) carries over
  await call?.replaceVideoTrack(raw);
  pipeline.stop(); // also stops the canvas capture track
  syncBlurUI(false);
}

/**
 * Fail-closed (grill 2026-07-08): if the pipeline dies mid-Call, the outgoing
 * video goes OFF — never silently back to the raw camera, which would expose
 * exactly what blur was hiding. The stored preference stays "on" so the next
 * session tries again (and reverts with a notice if the device cannot).
 */
function onBlurFailure(): void {
  const pipeline = blurPipeline;
  const raw = rawCameraTrack;
  blurPipeline = null;
  rawCameraTrack = null;
  if (!pipeline) return;
  const processed = localStream?.getVideoTracks()[0];
  if (processed && localStream) {
    localStream.removeTrack(processed);
    processed.stop();
  }
  pipeline.stop();
  if (raw && localStream) {
    raw.enabled = false;
    localStream.addTrack(raw);
    void call?.replaceVideoTrack(raw);
  }
  syncCamButtons(true);
  syncBlurUI(false);
  toast('Background blur stopped — your camera has been turned off.');
}

/** Drop the pipeline without touching the stored preference (hang up, retry). */
function teardownBlur(): void {
  blurPipeline?.stop();
  blurPipeline = null;
  rawCameraTrack?.stop();
  rawCameraTrack = null;
  syncBlurUI(false);
}

for (const btn of blurButtons) {
  btn.addEventListener('click', () => {
    void (btn.dataset.blur === 'on' ? enableBlur() : disableBlur());
  });
}
// Page-local handle for the e2e tests (like __pc).
(window as Window & { __blurOn?: () => boolean }).__blurOn = () => !!blurPipeline;

// ── Idle auto-hide of in-call chrome ──────────────────────────────────────────
function panelOpen(panel: HTMLElement): boolean {
  return !panel.classList.contains('is-hidden');
}

function poke(): void {
  ui.stage.classList.remove('idle');
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => {
    // Keep chrome visible while a panel is open.
    if (panelOpen(ui.settingsPanel) || panelOpen(ui.statsPanel)) {
      poke();
      return;
    }
    ui.stage.classList.add('idle');
  }, 3500);
}

// ── Pre-join ─────────────────────────────────────────────────────────────────
const MEDIA_ERROR_COPY: Record<MediaFailure, [title: string, text: string]> = {
  denied: [
    'Access is blocked',
    'Your browser is blocking the microphone and camera. Click the camera icon in the address bar (or open the site settings), allow access, then try again.',
  ],
  none: [
    'No camera or microphone found',
    'Connect a camera or a microphone, then try again. A headset or webcam plugged in now will be picked up.',
  ],
  'in-use': [
    'Camera or microphone is busy',
    'Another app seems to be using your camera or microphone. Close that app, then try again.',
  ],
  unknown: [
    'Camera & microphone unavailable',
    'Something went wrong while starting your camera and microphone. Try again — or try a different browser.',
  ],
};

function setMediaError(reason: MediaFailure | null): void {
  if (!reason) {
    ui.mediaError.classList.add('is-hidden');
    return;
  }
  const [title, text] = MEDIA_ERROR_COPY[reason];
  ui.mediaErrorTitle.textContent = title;
  ui.mediaErrorText.textContent = text;
  ui.mediaError.classList.remove('is-hidden');
}

/** Acquire media for the Pre-join preview; gates Join on having something usable. */
let mediaInitInFlight = false;
async function initPreJoinMedia(): Promise<void> {
  if (mediaInitInFlight) return;
  mediaInitInFlight = true;
  setMediaError(null);
  ui.joinCall.disabled = true;
  try {
    const stream = await ensureLocalMedia();
    const hasAudio = stream.getAudioTracks().length > 0;
    const hasVideo = stream.getVideoTracks().length > 0;
    ui.previewVideo.srcObject = stream;
    void ui.previewVideo.play().catch(() => {});
    for (const btn of [ui.preMic, ui.toggleMic]) btn.disabled = !hasAudio;
    for (const btn of [ui.preCam, ui.toggleCam]) btn.disabled = !hasVideo;
    ui.retryCamera.classList.toggle('is-hidden', hasVideo);
    syncMicButtons(hasAudio ? !(stream.getAudioTracks()[0]?.enabled ?? true) : true);
    if (hasVideo) {
      ui.previewOffText.textContent = 'Camera is off';
      syncCamButtons(!(stream.getVideoTracks()[0]?.enabled ?? true));
    } else {
      // Audio-only fallback: joinable, but make the camera situation explicit.
      ui.previewOffText.textContent =
        'No camera available (missing or blocked) — you can join with your microphone.';
      ui.previewOff.classList.remove('is-hidden');
      ui.preCam.setAttribute('aria-pressed', 'true');
      ui.toggleCam.setAttribute('aria-pressed', 'true');
    }
    if (!hasAudio) toast('No microphone found — the other person will not hear you.');
    // A remembered Background Blur re-arms once a camera is live (backlog #10).
    if (hasVideo && lsGet('mkdk-blur') === '1') void enableBlur();
    ui.joinCall.disabled = false;
  } catch (err) {
    setMediaError(err instanceof MediaAccessError ? err.reason : 'unknown');
  } finally {
    mediaInitInFlight = false;
    // Populate pickers regardless — without permission the labels are generic.
    void populateDeviceSelects();
  }
}

/** Stop whatever we hold and re-run detection (Try again / auto-recovery). */
function retryMedia(): void {
  if (mediaInitInFlight) return;
  teardownBlur(); // holds the raw camera while active — release it too
  for (const track of localStream?.getTracks() ?? []) track.stop();
  localStream = null;
  localMediaPromise = null;
  void initPreJoinMedia();
}

/** Media is missing something a recovery attempt could fix. */
function mediaDegraded(): boolean {
  return (
    !localStream ||
    localStream.getVideoTracks().length === 0 ||
    localStream.getAudioTracks().length === 0
  );
}

// Auto-recovery: while Pre-join shows a degraded state, re-detect when a device
// appears (camera plugged in), a permission is flipped, or the window regains
// focus after the user visited the browser's settings.
let recoverThrottle = 0;
function maybeRecoverMedia(): void {
  const prejoinVisible = !ui.prejoin.classList.contains('is-hidden');
  if (!prejoinVisible || !mediaDegraded()) return;
  const now = Date.now();
  if (now - recoverThrottle < 1000) return;
  recoverThrottle = now;
  retryMedia();
}
navigator.mediaDevices?.addEventListener?.('devicechange', maybeRecoverMedia);
window.addEventListener('focus', maybeRecoverMedia);
for (const name of ['camera', 'microphone'] as const) {
  // Permissions API change events — exact signal for the permission toggles.
  navigator.permissions
    ?.query({ name: name as PermissionName })
    .then((status) => {
      status.addEventListener('change', () => {
        if (status.state === 'granted') maybeRecoverMedia();
      });
    })
    .catch(() => {
      /* not queryable in this browser */
    });
}

async function goPreJoin(callId: string): Promise<void> {
  pendingCallId = callId;
  showScreen('prejoin');
  await initPreJoinMedia();
}

// ── Call lifecycle ────────────────────────────────────────────────────────────
function startPeerConnection(): void {
  if (call || !signaling || !peerConfig) return;
  call = new Call({
    polite: peerConfig.polite,
    iceServers: peerConfig.iceServers,
    iceTransportPolicy: FORCE_RELAY ? 'relay' : undefined,
    signaling,
    onRemoteStream: (stream) => {
      ui.remoteVideo.srcObject = stream;
      ui.stage.classList.add('has-remote');
      void ui.remoteVideo.play().catch(() => {});
      // Face thumbnail during a remote share: hide it while the other Peer
      // sends no camera at all (audio-only, or camera slot inactive). A
      // *disabled* camera still sends black frames — same as the main view.
      const cam = stream.getVideoTracks()[0];
      const syncCam = () => ui.stage.classList.toggle('no-remote-cam', !cam || cam.muted);
      if (cam) {
        cam.onmute = syncCam;
        cam.onunmute = syncCam;
      }
      syncCam();
    },
    onScreenTrack: (track) => {
      // The other Peer's Screen Share (fixed slot 2, ADR-0007). The track
      // object is stable across share stop/restart — mute/unmute drives the
      // layout; assignment (not addEventListener) keeps listeners single.
      ui.remoteScreen.srcObject = new MediaStream([track]);
      void ui.remoteScreen.play().catch(() => {});
      const syncScreen = () => {
        ui.stage.classList.toggle('has-screen', !track.muted);
        if (!track.muted) void ui.remoteScreen.play().catch(() => {});
      };
      track.onmute = syncScreen;
      track.onunmute = syncScreen;
      syncScreen();
    },
    onConnectionState: (state) => {
      setStatus(state);
      // Encodings exist only after negotiation — (re)apply the preset here.
      if (state === 'connected') {
        void call?.applyQualityPreset(currentQuality());
        void call?.safetyCode().then((code) => {
          safety = code;
          if (code) ui.verifyChip.classList.remove('is-hidden');
        });
      }
    },
  });
  // Page-local handle for the force-relay check and the e2e tests.
  (window as Window & { __pc?: RTCPeerConnection }).__pc = call.pc;
  setStatus('connecting');
  void ensureLocalMedia().then(async (stream) => {
    call?.addStream(stream);
    // A share started while Waiting (or surviving a rejoin) attaches now.
    const screenTrack = screenStream?.getVideoTracks()[0];
    if (screenTrack) await call?.setScreenTrack(screenTrack);
    await call?.applyQualityPreset(currentQuality());
  });
}

function queueSignal(msg: ServerMessage): void {
  signalChain = signalChain
    .then(() => call?.handleSignal(msg))
    .catch((err: unknown) => console.error('[main] signal handling failed', err));
}

async function enterCall(callId: string): Promise<void> {
  if (!localStream) return; // Join is gated on usable media
  showScreen('call');
  ui.stage.classList.remove('has-remote');
  ui.localVideo.srcObject = localStream;
  void ui.localVideo.play().catch(() => {});
  const storedSpeaker = lsGet('mkdk-spk');
  if (storedSpeaker) void applySpeaker(storedSpeaker);
  setStatus('new');
  poke();

  signaling = new Signaling();
  signaling.onMessage(handleServerMessage);
  signaling.onClose(() => {
    if (call) setStatus('disconnected');
  });

  try {
    await signaling.ready;
  } catch {
    toast('Could not reach the server. Check your connection.');
    setStatus('failed');
    return;
  }
  attemptedPassphrase = resolvePassphrase();
  signaling.send({ type: 'join', callId, passphrase: attemptedPassphrase });
}

function resolvePassphrase(): string | undefined {
  const typed = ui.passInput.value.trim();
  if (typed) return typed;
  if (linkPassphrase) return linkPassphrase;
  try {
    return localStorage.getItem('mkdk-pass') ?? undefined;
  } catch {
    return undefined;
  }
}

/** The server demands a Passphrase — back to Pre-join with the field revealed. */
function requirePassphrase(): void {
  signaling?.close();
  signaling = null;
  showScreen('prejoin');
  ui.passRow.classList.remove('is-hidden');
  ui.passInput.focus();
  toast('This server requires a passphrase.');
}

function handleServerMessage(msg: ServerMessage): void {
  switch (msg.type) {
    case 'joined':
      peerConfig = { polite: msg.polite, iceServers: msg.iceServers };
      // The accepted Passphrase: remember it and carry it in the Call Link so
      // the invited Peer keeps the zero-friction "just open the link" flow.
      if (attemptedPassphrase) {
        try {
          localStorage.setItem('mkdk-pass', attemptedPassphrase);
        } catch {
          /* private mode */
        }
        if (pendingCallId) {
          history.replaceState(
            null,
            '',
            `${location.pathname}${location.search}${callHash(pendingCallId, attemptedPassphrase)}`,
          );
        }
      }
      ui.callLink.value = location.href;
      ui.waiting.classList.remove('is-hidden');
      waitingSince = Date.now();
      break;
    case 'peer-joined':
      // Ring only a Peer who was genuinely Waiting. A Peer joining an occupied
      // room also gets 'peer-joined', but within the same server tick as
      // 'joined' — the grace period filters that case without a server change.
      if (!ui.waiting.classList.contains('is-hidden') && Date.now() - waitingSince > 1000) {
        ringPeerJoined();
      }
      ui.waiting.classList.add('is-hidden');
      startPeerConnection();
      break;
    case 'peer-left':
      call?.close();
      call = null;
      stopRing(); // a still-flashing "joined" alert is stale now
      resetVerify(); // a new peer means a new DTLS session — new code
      ui.remoteVideo.srcObject = null;
      ui.remoteScreen.srcObject = null;
      ui.stage.classList.remove('has-remote', 'has-screen', 'no-remote-cam');
      setStatus('new');
      ui.waiting.classList.remove('is-hidden');
      waitingSince = Date.now(); // back to Waiting — a rejoin rings again
      toast('The other person left the call.');
      break;
    case 'full':
      toast('This call already has two people.');
      resetToLanding();
      break;
    case 'description':
    case 'candidate':
      queueSignal(msg);
      break;
    case 'error':
      if (msg.reason === 'passphrase-required') {
        requirePassphrase();
        break;
      }
      toast(`Could not join the call (${msg.reason}).`);
      resetToLanding();
      break;
  }
}

// ── Teardown ─────────────────────────────────────────────────────────────────
function hangUp(): void {
  signaling?.send({ type: 'bye' });
  resetToLanding();
}

function resetToLanding(): void {
  if (screenStream) {
    for (const track of screenStream.getTracks()) track.stop();
    screenStream = null;
  }
  call?.close();
  call = null;
  signaling?.close();
  signaling = null;
  teardownBlur();
  for (const track of localStream?.getTracks() ?? []) track.stop();
  localStream = null;
  localMediaPromise = null;
  peerConfig = null;
  pendingCallId = null;
  waitingSince = 0;
  stopRing();
  linkPassphrase = null;
  attemptedPassphrase = undefined;
  ui.passRow.classList.add('is-hidden');
  ui.passInput.type = 'password';
  ui.passToggle.setAttribute('aria-pressed', 'false');
  ui.settingsPanel.classList.add('is-hidden');
  ui.settingsBtn.setAttribute('aria-expanded', 'false');
  ui.statsPanel.classList.add('is-hidden');
  ui.status.setAttribute('aria-expanded', 'false');
  stopStatsPolling();
  resetVerify();
  setMediaError(null);
  ui.joinCall.disabled = false;
  ui.previewOffText.textContent = 'Camera is off';
  ui.retryCamera.classList.add('is-hidden');
  for (const btn of [ui.preMic, ui.toggleMic, ui.preCam, ui.toggleCam]) btn.disabled = false;
  signalChain = Promise.resolve();
  window.clearTimeout(idleTimer);

  ui.remoteVideo.srcObject = null;
  ui.remoteScreen.srcObject = null;
  ui.localVideo.srcObject = null;
  ui.previewVideo.srcObject = null;
  ui.stage.classList.remove('has-remote', 'has-screen', 'no-remote-cam', 'idle');
  ui.waiting.classList.add('is-hidden');
  syncMicButtons(false);
  syncCamButtons(false);
  ui.shareScreen.setAttribute('aria-pressed', 'false');
  history.replaceState(null, '', location.pathname);
  showScreen('landing');
  setStatus('new');
}

// ── Screen share (backlog #11, ADR-0007) ────────────────────────────────────
// The screen travels on its own fixed slot; the camera keeps flowing — the
// other Peer sees screen AND face. Re-applying the preset engages/lifts the
// share-time bitrate split (camera thumbnails itself, screen gets the bits).
async function startScreenShare(): Promise<void> {
  let stream: MediaStream;
  try {
    stream = await getScreenShare();
  } catch {
    return; // user dismissed the picker
  }
  screenStream = stream;
  const screenTrack = stream.getVideoTracks()[0];
  await call?.setScreenTrack(screenTrack);
  await call?.applyQualityPreset(currentQuality());
  ui.shareScreen.setAttribute('aria-pressed', 'true');
  screenTrack.addEventListener('ended', () => void stopScreenShare(), { once: true });
}

async function stopScreenShare(): Promise<void> {
  if (!screenStream) return;
  for (const track of screenStream.getTracks()) track.stop();
  screenStream = null;
  await call?.setScreenTrack(null);
  await call?.applyQualityPreset(currentQuality());
  ui.shareScreen.setAttribute('aria-pressed', 'false');
}

// ── Wire up ───────────────────────────────────────────────────────────────────
ui.createCall.addEventListener('click', () => {
  const callId = generateCallId();
  // Mint the link complete: a Passphrase this device already knows goes into
  // the URL right away, so copying from the address bar in Pre-join (before
  // Join appends it) also yields a working link.
  history.replaceState(null, '', callHash(callId, lsGet('mkdk-pass')));
  void goPreJoin(callId);
});

ui.joinCall.addEventListener('click', () => {
  if (!pendingCallId) return;
  primeRing(); // the Join click is the gesture that unlocks audio + notifications
  void enterCall(pendingCallId);
});

ui.retryMedia.addEventListener('click', retryMedia);
ui.retryCamera.addEventListener('click', retryMedia);

ui.passToggle.addEventListener('click', () => {
  const show = ui.passInput.type === 'password';
  ui.passInput.type = show ? 'text' : 'password';
  ui.passToggle.setAttribute('aria-pressed', String(show));
  ui.passToggle.setAttribute('aria-label', show ? 'Hide passphrase' : 'Show passphrase');
  ui.passInput.focus();
});

ui.toggleMic.addEventListener('click', toggleMic);
ui.preMic.addEventListener('click', toggleMic);
ui.toggleCam.addEventListener('click', toggleCam);
ui.preCam.addEventListener('click', toggleCam);

if (!supportsScreenShare()) {
  ui.shareScreen.classList.add('is-hidden');
}
ui.shareScreen.addEventListener('click', () => {
  void (screenStream ? stopScreenShare() : startScreenShare());
});

// ── In-call settings popover ─────────────────────────────────────────────────
ui.settingsBtn.addEventListener('click', () => {
  const open = !panelOpen(ui.settingsPanel);
  ui.settingsPanel.classList.toggle('is-hidden', !open);
  ui.settingsBtn.setAttribute('aria-expanded', String(open));
  if (open) void populateDeviceSelects();
});

// ── Safety-number verification (threat model B) ─────────────────────────────
function resetVerify(): void {
  safety = null;
  ui.verifyChip.classList.add('is-hidden');
  delete ui.verifyChip.dataset.verified;
  ui.verifyChipText.textContent = 'Verify';
  ui.verifyOverlay.classList.add('is-hidden');
}

ui.verifyChip.addEventListener('click', () => {
  if (!safety) return;
  ui.verifyEmoji.textContent = safety.emoji;
  ui.verifyDigits.textContent = safety.digits;
  ui.verifyOverlay.classList.remove('is-hidden');
});
ui.verifyClose.addEventListener('click', () => ui.verifyOverlay.classList.add('is-hidden'));
ui.verifyMatch.addEventListener('click', () => {
  ui.verifyChip.dataset.verified = 'true';
  ui.verifyChipText.textContent = 'Verified';
  ui.verifyOverlay.classList.add('is-hidden');
});

// ── Stats panel (backlog #5): tap the status pill ───────────────────────────
let statsTimer: number | undefined;
let lastSample: { bytes: number; t: number } | null = null;

ui.status.addEventListener('click', () => {
  const open = !panelOpen(ui.statsPanel);
  ui.statsPanel.classList.toggle('is-hidden', !open);
  ui.status.setAttribute('aria-expanded', String(open));
  if (open) {
    lastSample = null;
    void pollStats();
    statsTimer = window.setInterval(() => void pollStats(), 2000);
  } else {
    stopStatsPolling();
  }
});

function stopStatsPolling(): void {
  window.clearInterval(statsTimer);
  statsTimer = undefined;
}

function fmtBitrate(bps: number): string {
  return bps >= 1_000_000
    ? `${(bps / 1_000_000).toFixed(1)} Mbit/s`
    : `${Math.round(bps / 1000)} kbit/s`;
}

interface StatsRec {
  type: string;
  state?: string;
  nominated?: boolean;
  bytesSent?: number;
  bytesReceived?: number;
  currentRoundTripTime?: number;
  localCandidateId?: string;
  packetsLost?: number;
  packetsReceived?: number;
  candidateType?: string;
}

async function pollStats(): Promise<void> {
  const pc = call?.pc;
  if (!pc || pc.connectionState === 'closed') return;
  let stats: RTCStatsReport;
  try {
    stats = await pc.getStats();
  } catch {
    return;
  }
  let pair: StatsRec | null = null;
  let lost = 0;
  let received = 0;
  stats.forEach((r: StatsRec) => {
    if (r.type === 'candidate-pair' && r.state === 'succeeded' && (r.nominated || !pair)) {
      pair = r;
    }
    if (r.type === 'inbound-rtp') {
      lost += r.packetsLost ?? 0;
      received += r.packetsReceived ?? 0;
    }
  });
  // TS narrows `pair` to null here (mutation happens inside the forEach closure).
  const p = pair as StatsRec | null;
  const bytes = (p?.bytesSent ?? 0) + (p?.bytesReceived ?? 0);
  const now = Date.now();
  if (lastSample && now > lastSample.t) {
    const bps = ((bytes - lastSample.bytes) * 8000) / (now - lastSample.t);
    ui.statBitrate.textContent = fmtBitrate(Math.max(0, bps));
  }
  lastSample = { bytes, t: now };
  ui.statData.textContent = `${(bytes / 1_000_000).toFixed(1)} MB`;
  ui.statRtt.textContent =
    p?.currentRoundTripTime != null ? `${Math.round(p.currentRoundTripTime * 1000)} ms` : '—';
  const total = lost + received;
  ui.statLoss.textContent = total > 0 ? `${((100 * lost) / total).toFixed(1)} %` : '—';
  const local = p?.localCandidateId ? (stats.get(p.localCandidateId) as StatsRec) : undefined;
  ui.statPath.textContent = local
    ? local.candidateType === 'relay'
      ? 'Relayed (TURN)'
      : 'Direct (P2P)'
    : '—';
}

ui.hangup.addEventListener('click', hangUp);

ui.copyLink.addEventListener('click', () => {
  navigator.clipboard
    .writeText(ui.callLink.value)
    .then(() => toast('Link copied.'))
    .catch(() => {
      ui.callLink.select();
      toast('Press Ctrl/⌘ + C to copy the link.');
    });
});

// Reveal chrome on interaction; recover autoplay after a gesture.
for (const ev of ['pointermove', 'pointerdown'] as const) {
  ui.stage.addEventListener(ev, poke);
}
ui.stage.addEventListener('focusin', poke);
document.addEventListener('pointerdown', () => {
  for (const video of [ui.remoteVideo, ui.localVideo, ui.previewVideo]) {
    if (video.srcObject && video.paused) void video.play().catch(() => {});
  }
});

// ── Helpers ─────────────────────────────────────────────────────────────────────
function generateCallId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `k-${hex}`; // ~128-bit, URL-safe, matches CALL_ID_RE
}

/**
 * Percent-encode a Passphrase for the Call Link, strictly: encodeURIComponent
 * leaves !'()* raw, and messenger linkifiers cut URLs at exactly those
 * characters — the tappable link then loses its Passphrase in transit.
 */
function encodePassphrase(p: string): string {
  return encodeURIComponent(p).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Build the Call Link hash: `#<callId>`, plus `&p=<passphrase>` when known. */
function callHash(callId: string, passphrase?: string | null): string {
  return passphrase ? `#${callId}&p=${encodePassphrase(passphrase)}` : `#${callId}`;
}

/** Call Link hash: `#<callId>` optionally followed by `&p=<passphrase>`. */
function parseCallLink(): { callId: string; passphrase: string | null } | null {
  const [id, ...params] = location.hash.replace(/^#/, '').split('&');
  if (!CALL_ID_RE.test(id)) return null;
  const p = params.find((kv) => kv.startsWith('p='));
  return { callId: id, passphrase: p ? decodeURIComponent(p.slice(2)) : null };
}

// ── PWA (backlog #8) ─────────────────────────────────────────────────────────
// The worker caches nothing (see public/sw.js); the app works identically
// without it — registration failing is not an error worth surfacing.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// ── Routing ─────────────────────────────────────────────────────────────────────
const initialLink = parseCallLink();
if (initialLink) {
  linkPassphrase = initialLink.passphrase;
  void goPreJoin(initialLink.callId);
} else {
  showScreen('landing');
}
