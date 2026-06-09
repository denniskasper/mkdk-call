import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/hanken-grotesk';
import '@fontsource/martian-mono/400.css';
import '@fontsource/martian-mono/500.css';
import '@fontsource/martian-mono/700.css';
import './style.css';

import { Signaling } from './signaling';
import { Call } from './call';
import { getLocalMedia, getScreenShare, supportsScreenShare } from './media';
import { CALL_ID_RE, type IceServerConfig, type ServerMessage } from '../shared/messages';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const ui = {
  landing: el('landing'),
  call: el('call'),
  createCall: el<HTMLButtonElement>('createCall'),
  stage: document.querySelector('.stage') as HTMLElement,
  remoteVideo: el<HTMLVideoElement>('remoteVideo'),
  localVideo: el<HTMLVideoElement>('localVideo'),
  status: el('status'),
  statusText: document.querySelector('#status .status-text') as HTMLElement,
  waiting: el('waiting'),
  callLink: el<HTMLInputElement>('callLink'),
  copyLink: el<HTMLButtonElement>('copyLink'),
  toggleMic: el<HTMLButtonElement>('toggleMic'),
  toggleCam: el<HTMLButtonElement>('toggleCam'),
  shareScreen: el<HTMLButtonElement>('shareScreen'),
  hangup: el<HTMLButtonElement>('hangup'),
  toast: el('toast'),
};

// ── State ───────────────────────────────────────────────────────────────────
let signaling: Signaling | null = null;
let call: Call | null = null;
let localStream: MediaStream | null = null;
let localMediaPromise: Promise<MediaStream> | null = null;
let peerConfig: { polite: boolean; iceServers: IceServerConfig[] } | null = null;
let signalChain: Promise<void> = Promise.resolve();

// Debug flag (?relay): force ICE through TURN to validate the relay path.
const FORCE_RELAY = new URLSearchParams(location.search).has('relay');

// ── UI helpers ────────────────────────────────────────────────────────────────
const STATUS_TEXT: Record<string, string> = {
  new: 'Starting',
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

function showCallScreen(): void {
  ui.landing.classList.add('is-hidden');
  ui.call.classList.remove('is-hidden');
}

function showWaiting(): void {
  ui.callLink.value = location.href;
  ui.waiting.classList.remove('is-hidden');
}

function hideWaiting(): void {
  ui.waiting.classList.add('is-hidden');
}

function generateCallId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `k-${hex}`; // ~128-bit, URL-safe, matches CALL_ID_RE
}

function callIdFromUrl(): string | null {
  const raw = location.hash.replace(/^#/, '');
  return CALL_ID_RE.test(raw) ? raw : null;
}

// ── Media / peer lifecycle ────────────────────────────────────────────────────
function ensureLocalMedia(): Promise<MediaStream> {
  if (localStream) return Promise.resolve(localStream);
  if (!localMediaPromise) {
    localMediaPromise = getLocalMedia().then((stream) => {
      localStream = stream;
      ui.localVideo.srcObject = stream;
      void ui.localVideo.play().catch(() => {});
      return stream;
    });
  }
  return localMediaPromise;
}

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
    },
    onConnectionState: (state) => setStatus(state),
  });
  // Debug-only: expose the pc for the force-relay test's getStats() check.
  if (FORCE_RELAY) {
    (window as Window & { __pc?: RTCPeerConnection }).__pc = call.pc;
  }
  setStatus('connecting');
  // Add local tracks once media is ready; the offer follows automatically.
  void ensureLocalMedia().then((stream) => call?.addStream(stream));
}

function teardownCall(): void {
  call?.close();
  call = null;
  ui.remoteVideo.srcObject = null;
  ui.stage.classList.remove('has-remote');
}

/** Serialize description/candidate handling so negotiations never overlap. */
function queueSignal(msg: ServerMessage): void {
  signalChain = signalChain.then(() => call?.handleSignal(msg)).catch((err: unknown) => {
    console.error('[main] signal handling failed', err);
  });
}

async function enterCall(callId: string): Promise<void> {
  showCallScreen();
  setStatus('new');

  signaling = new Signaling();
  signaling.onMessage((msg) => handleServerMessage(msg));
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

  // Acquire media up front so the self-view shows while waiting.
  ensureLocalMedia().catch(() => toast('Camera/microphone unavailable — check permissions.'));

  signaling.send({ type: 'join', callId });
}

function handleServerMessage(msg: ServerMessage): void {
  switch (msg.type) {
    case 'joined':
      peerConfig = { polite: msg.polite, iceServers: msg.iceServers };
      showWaiting();
      break;
    case 'peer-joined':
      hideWaiting();
      startPeerConnection();
      break;
    case 'peer-left':
      teardownCall();
      setStatus('new');
      showWaiting();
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
      toast(`Could not join the call (${msg.reason}).`);
      break;
  }
}

// ── Wire up ───────────────────────────────────────────────────────────────────
ui.createCall.addEventListener('click', () => {
  const callId = generateCallId();
  history.replaceState(null, '', `#${callId}`);
  void enterCall(callId);
});

ui.copyLink.addEventListener('click', () => {
  navigator.clipboard
    .writeText(ui.callLink.value)
    .then(() => toast('Link copied.'))
    .catch(() => {
      ui.callLink.select();
      toast('Press Ctrl/⌘ + C to copy the link.');
    });
});

// ── In-call controls (Phase 3) ───────────────────────────────────────────────
let screenStream: MediaStream | null = null;
let cameraTrack: MediaStreamTrack | null = null;

// Mute toggles the audio track; aria-pressed=true means muted.
ui.toggleMic.addEventListener('click', () => {
  const track = localStream?.getAudioTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  ui.toggleMic.setAttribute('aria-pressed', String(!track.enabled));
});

// Camera toggle disables the video track; aria-pressed=true means camera off.
ui.toggleCam.addEventListener('click', () => {
  const track = localStream?.getVideoTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  ui.toggleCam.setAttribute('aria-pressed', String(!track.enabled));
});

// Screen share is desktop-only — hide the control where unsupported (iOS Safari).
if (!supportsScreenShare()) {
  ui.shareScreen.classList.add('is-hidden');
}

ui.shareScreen.addEventListener('click', () => {
  void (screenStream ? stopScreenShare() : startScreenShare());
});

async function startScreenShare(): Promise<void> {
  let stream: MediaStream;
  try {
    stream = await getScreenShare();
  } catch {
    return; // user dismissed the picker
  }
  screenStream = stream;
  const screenTrack = stream.getVideoTracks()[0];
  cameraTrack = localStream?.getVideoTracks()[0] ?? null;
  // replaceTrack swaps the outgoing video without tearing down the connection.
  await call?.replaceVideoTrack(screenTrack);
  ui.localVideo.srcObject = stream;
  ui.shareScreen.setAttribute('aria-pressed', 'true');
  // Stopping via the browser's own "Stop sharing" UI reverts to camera.
  screenTrack.addEventListener('ended', () => void stopScreenShare(), { once: true });
}

async function stopScreenShare(): Promise<void> {
  if (!screenStream) return;
  for (const track of screenStream.getTracks()) track.stop();
  screenStream = null;
  await call?.replaceVideoTrack(cameraTrack);
  ui.localVideo.srcObject = localStream;
  ui.shareScreen.setAttribute('aria-pressed', 'false');
}

ui.hangup.addEventListener('click', () => hangUp());

function hangUp(): void {
  signaling?.send({ type: 'bye' });
  resetToLanding();
}

/** Tear everything down and return to the landing screen. */
function resetToLanding(): void {
  if (screenStream) {
    for (const track of screenStream.getTracks()) track.stop();
    screenStream = null;
  }
  call?.close();
  call = null;
  signaling?.close();
  signaling = null;
  for (const track of localStream?.getTracks() ?? []) track.stop();
  localStream = null;
  localMediaPromise = null;
  peerConfig = null;
  signalChain = Promise.resolve();

  ui.remoteVideo.srcObject = null;
  ui.localVideo.srcObject = null;
  ui.stage.classList.remove('has-remote');
  ui.waiting.classList.add('is-hidden');
  for (const btn of [ui.toggleMic, ui.toggleCam, ui.shareScreen]) {
    btn.setAttribute('aria-pressed', 'false');
  }
  ui.call.classList.add('is-hidden');
  ui.landing.classList.remove('is-hidden');
  history.replaceState(null, '', location.pathname);
  setStatus('new');
}

// Autoplay recovery: some mobile browsers block playback until a user gesture.
// Creating/joining is one such gesture, but re-resume on any tap as a fallback.
document.addEventListener('pointerdown', () => {
  for (const video of [ui.remoteVideo, ui.localVideo]) {
    if (video.srcObject && video.paused) void video.play().catch(() => {});
  }
});

// Routing: a link carrying a Call ID joins immediately; otherwise show landing.
const initialCallId = callIdFromUrl();
if (initialCallId) {
  void enterCall(initialCallId);
}
