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
  app: el('app'),
  themeToggle: el<HTMLButtonElement>('themeToggle'),
  landing: el('landing'),
  createCall: el<HTMLButtonElement>('createCall'),
  prejoin: el('prejoin'),
  previewVideo: el<HTMLVideoElement>('previewVideo'),
  previewOff: el('previewOff'),
  preMic: el<HTMLButtonElement>('preMic'),
  preCam: el<HTMLButtonElement>('preCam'),
  passRow: el('passRow'),
  passInput: el<HTMLInputElement>('passInput'),
  passToggle: el<HTMLButtonElement>('passToggle'),
  joinCall: el<HTMLButtonElement>('joinCall'),
  call: el('call'),
  stage: el('stage'),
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
let pendingCallId: string | null = null;
// Passphrase (ADR-0005): from the Call Link, the Pre-join field, or localStorage.
let linkPassphrase: string | null = null;
let attemptedPassphrase: string | undefined;
let screenStream: MediaStream | null = null;
let cameraTrack: MediaStreamTrack | null = null;
let idleTimer: number | undefined;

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
  syncCamButtons(!track.enabled);
}

// ── Media ───────────────────────────────────────────────────────────────────────
function ensureLocalMedia(): Promise<MediaStream> {
  if (localStream) return Promise.resolve(localStream);
  if (!localMediaPromise) {
    localMediaPromise = getLocalMedia().then((stream) => {
      localStream = stream;
      return stream;
    });
  }
  return localMediaPromise;
}

// ── Idle auto-hide of in-call chrome ──────────────────────────────────────────
function poke(): void {
  ui.stage.classList.remove('idle');
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => ui.stage.classList.add('idle'), 3500);
}

// ── Pre-join ─────────────────────────────────────────────────────────────────
async function goPreJoin(callId: string): Promise<void> {
  pendingCallId = callId;
  showScreen('prejoin');
  try {
    const stream = await ensureLocalMedia();
    ui.previewVideo.srcObject = stream;
    void ui.previewVideo.play().catch(() => {});
    syncMicButtons(!(stream.getAudioTracks()[0]?.enabled ?? true));
    syncCamButtons(!(stream.getVideoTracks()[0]?.enabled ?? true));
  } catch {
    toast('Camera/microphone unavailable — check permissions.');
  }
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
    },
    onConnectionState: (state) => setStatus(state),
  });
  if (FORCE_RELAY) {
    (window as Window & { __pc?: RTCPeerConnection }).__pc = call.pc;
  }
  setStatus('connecting');
  void ensureLocalMedia().then((stream) => call?.addStream(stream));
}

function queueSignal(msg: ServerMessage): void {
  signalChain = signalChain
    .then(() => call?.handleSignal(msg))
    .catch((err: unknown) => console.error('[main] signal handling failed', err));
}

async function enterCall(callId: string): Promise<void> {
  showScreen('call');
  ui.stage.classList.remove('has-remote');
  ui.localVideo.srcObject = localStream;
  void ui.localVideo.play().catch(() => {});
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
            `${location.pathname}${location.search}#${pendingCallId}&p=${encodeURIComponent(attemptedPassphrase)}`,
          );
        }
      }
      ui.callLink.value = location.href;
      ui.waiting.classList.remove('is-hidden');
      break;
    case 'peer-joined':
      ui.waiting.classList.add('is-hidden');
      startPeerConnection();
      break;
    case 'peer-left':
      call?.close();
      call = null;
      ui.remoteVideo.srcObject = null;
      ui.stage.classList.remove('has-remote');
      setStatus('new');
      ui.waiting.classList.remove('is-hidden');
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
  for (const track of localStream?.getTracks() ?? []) track.stop();
  localStream = null;
  localMediaPromise = null;
  peerConfig = null;
  pendingCallId = null;
  linkPassphrase = null;
  attemptedPassphrase = undefined;
  ui.passRow.classList.add('is-hidden');
  ui.passInput.type = 'password';
  ui.passToggle.setAttribute('aria-pressed', 'false');
  signalChain = Promise.resolve();
  window.clearTimeout(idleTimer);

  ui.remoteVideo.srcObject = null;
  ui.localVideo.srcObject = null;
  ui.previewVideo.srcObject = null;
  ui.stage.classList.remove('has-remote', 'idle');
  ui.waiting.classList.add('is-hidden');
  syncMicButtons(false);
  syncCamButtons(false);
  ui.shareScreen.setAttribute('aria-pressed', 'false');
  history.replaceState(null, '', location.pathname);
  showScreen('landing');
  setStatus('new');
}

// ── Screen share ──────────────────────────────────────────────────────────────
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
  await call?.replaceVideoTrack(screenTrack);
  ui.shareScreen.setAttribute('aria-pressed', 'true');
  screenTrack.addEventListener('ended', () => void stopScreenShare(), { once: true });
}

async function stopScreenShare(): Promise<void> {
  if (!screenStream) return;
  for (const track of screenStream.getTracks()) track.stop();
  screenStream = null;
  await call?.replaceVideoTrack(cameraTrack);
  ui.shareScreen.setAttribute('aria-pressed', 'false');
}

// ── Wire up ───────────────────────────────────────────────────────────────────
ui.createCall.addEventListener('click', () => {
  const callId = generateCallId();
  history.replaceState(null, '', `#${callId}`);
  void goPreJoin(callId);
});

ui.joinCall.addEventListener('click', () => {
  if (pendingCallId) void enterCall(pendingCallId);
});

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

/** Call Link hash: `#<callId>` optionally followed by `&p=<passphrase>`. */
function parseCallLink(): { callId: string; passphrase: string | null } | null {
  const [id, ...params] = location.hash.replace(/^#/, '').split('&');
  if (!CALL_ID_RE.test(id)) return null;
  const p = params.find((kv) => kv.startsWith('p='));
  return { callId: id, passphrase: p ? decodeURIComponent(p.slice(2)) : null };
}

// ── Routing ─────────────────────────────────────────────────────────────────────
const initialLink = parseCallLink();
if (initialLink) {
  linkPassphrase = initialLink.passphrase;
  void goPreJoin(initialLink.callId);
} else {
  showScreen('landing');
}
