/**
 * Open-tab ring (backlog #7): alert a Peer sitting in Waiting when the other
 * Peer joins — a short chime, a browser Notification, and a flashing tab
 * title. Entirely local to this browser: nothing is sent anywhere, no push,
 * no metadata. Cold-start ("tab closed") notify is backlog #9, not this.
 */

let audioCtx: AudioContext | null = null;
let flashTimer: number | undefined;
let notification: Notification | null = null;
const originalTitle = document.title;

// Page-local ring counter for the e2e tests (same pattern as __pc).
const testHook = window as Window & { __rang?: number };
testHook.__rang = 0;

/**
 * Call from a user gesture (the Join click). Autoplay policy ties Web Audio to
 * a gesture, and Safari only shows the Notification permission prompt inside
 * one — this is the last gesture we are guaranteed before Waiting.
 */
export function primeRing(): void {
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
  } catch {
    /* no Web Audio — ring without sound */
  }
  try {
    if ('Notification' in window && Notification.permission === 'default') {
      void Notification.requestPermission();
    }
  } catch {
    /* unsupported or callback-style API — skip notifications */
  }
}

/** Two ascending bell notes (E5→A5), played twice. Synthesized — no asset. */
function chime(): void {
  const ctx = audioCtx;
  if (!ctx || ctx.state !== 'running') return;
  const t0 = ctx.currentTime + 0.05;
  const notes: [offset: number, freq: number][] = [
    [0, 659.25],
    [0.22, 880],
    [1.4, 659.25],
    [1.62, 880],
  ];
  for (const [offset, freq] of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + offset);
    gain.gain.exponentialRampToValueAtTime(0.12, t0 + offset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + 0.9);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0 + offset);
    osc.stop(t0 + offset + 1);
  }
}

function notify(): void {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    notification = new Notification('The other person joined', {
      body: 'Your call is starting — click to return to it.',
      icon: '/favicon.svg',
      tag: 'mkdk-call-ring',
    });
    notification.addEventListener('click', () => {
      window.focus();
      stopRing();
    });
  } catch {
    /* Android Chrome requires a service worker for this — PWA is backlog #8 */
  }
}

function startTitleFlash(): void {
  stopTitleFlash();
  let on = true;
  document.title = '📞 The other person joined';
  flashTimer = window.setInterval(() => {
    on = !on;
    document.title = on ? '📞 The other person joined' : originalTitle;
  }, 1200);
}

function stopTitleFlash(): void {
  window.clearInterval(flashTimer);
  flashTimer = undefined;
  document.title = originalTitle;
}

/** The other Peer joined while we were Waiting. */
export function ringPeerJoined(): void {
  testHook.__rang = (testHook.__rang ?? 0) + 1;
  chime();
  // Looking at the tab already? The chime alone is enough.
  if (document.hidden || !document.hasFocus()) {
    notify();
    startTitleFlash();
  }
}

/** Clear the lingering alerts (user came back, call ended, peer left). */
export function stopRing(): void {
  stopTitleFlash();
  notification?.close();
  notification = null;
}

// The user returning to the tab is what the flash and notification ask for.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) stopRing();
});
window.addEventListener('focus', stopRing);
