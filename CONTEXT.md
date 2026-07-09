# mkdk-call

A self-hosted, end-to-end-encrypted 1:1 voice and video calling application. The
goal is private real-time communication with **no third-party provider able to
access call content** — media travels directly between the two participants and
is encrypted peer-to-peer.

## Language

**Call**:
A real-time session carrying live audio and/or video between exactly two Peers.
_Avoid_: Meeting, room, conference (those imply 3+ participants / a media server).

**Peer**:
One of the two participants in a Call. Each Peer runs the app in their own
browser/device.
_Avoid_: User, client, party (when the real-time-endpoint sense is meant).

**Media**:
The live audio/video streams exchanged during a Call. Media is always encrypted
peer-to-peer and never readable by any server.
_Avoid_: Stream (ambiguous), content.

**Signaling Server**:
The introduction service (hosted on the user's VPS) that lets two Peers discover
each other and exchange the information needed to open a direct connection. It
handles connection setup only — **no Media ever flows through it**.
_Avoid_: Server (unqualified), backend.

**Relay** (TURN):
A fallback server that forwards Media packets when two Peers cannot connect
directly (restrictive NAT/firewall). A Relay only ever sees **ciphertext** — it
cannot decrypt Media.
_Avoid_: Proxy, media server, SFU.

**Call Link**:
The shareable artifact one Peer sends to the other (out-of-band) to start a Call.
It carries an unguessable Call ID and doubles as the access control — only
someone holding the link can join. **Reusable and long-lived** — the two Peers
keep one link and use it as a permanent private line.
_Avoid_: Room link, invite, meeting URL.

**Call ID**:
The unguessable identifier embedded in a Call Link. **Browser-generated**
(~128-bit crypto-random), so the Signaling Server stays stateless. The server
pairs the two Peers presenting the same Call ID. Acts as a shared secret.
_Avoid_: Room ID, session token.

**Passphrase**:
An optional shared secret that gates use of a _deployment_ (joining any Call
through that Signaling Server). Checked by the Signaling Server before a Peer may
join; carried inside minted Call Links so an invited Peer just opens the link.
Distinct from the **Call ID**, which gates a single Call.
_Avoid_: Password (per-account connotation), PIN.

**Pre-join**:
A Peer's local readiness state _before_ entering a Call — live self-preview with
mic/camera toggles. The Peer is **not yet in the room and occupies no slot**;
pressing "Join" presents the Call ID to the Signaling Server and enters the Call.
_Avoid_: Lobby (connotes a gated, host-admitted waiting room — this is a local
preview), green room.

**Safety Number**:
A short code (emoji + digits) derived by each Peer from **both** sides' DTLS
certificate fingerprints during a Call. Compared verbally: matching codes prove
no one — not even the Signaling Server — sits between the Peers; differing codes
expose a man-in-the-middle. Changes with every Call. Shown in the UI as the
"verification code".
_Avoid_: Security code (vague), PIN, fingerprint (raw input, not the code).

**Waiting**:
The state of a Call _after_ one Peer has **joined** (presented the Call ID) but the
other has not yet joined ("waiting for the other person…"). Distinct from
**Pre-join**: Waiting is _in_ the room; Pre-join is _before_ entering it.
_Avoid_: Ringing (Waiting is the state; the Ring is the alert that ends it), lobby.

**Ring**:
The local alert a Peer in Waiting gets when the other Peer joins: a short chime,
a browser notification, and a flashing tab title. Fires only in an already-open
tab — entirely client-side, no push, no server involvement, no metadata
(backlog #7). Cold-start notify ("their tab is closed") was considered and
**rejected** (backlog #9, 2026-06-10): it would break statelessness and leak
who/when to third-party push infrastructure.
_Avoid_: Push notification (rejected — see backlog), ringtone (just the audible
part of a Ring), incoming call (the Call connects automatically — nothing is
answered).

**Background Blur**:
An optional per-Peer setting that blurs everything except the person in that
Peer's outgoing Media, computed entirely on the Peer's own device.
_Avoid_: Filter/effect (implies a framework of many), virtual background
(replacement, not blurring), portrait mode (the OS camera feature — a distinct
mechanism this app does not control).

**Screen Share**:
An additional outgoing video (a screen or window) a Peer sends **alongside**
their camera Media during a Call — sharing never replaces the sharer's face.
_Avoid_: Presenting (implies an audience), casting (implies a device target),
"replacing the camera" (the pre-0.4 behavior).

## Relationships

- A **Call** connects exactly two **Peers** (1:1 only — group calling is out of scope).
- A **Call** is brokered by the **Signaling Server** but its **Media** flows directly between **Peers**.
- A **Relay** carries **Media** only as an encrypted fallback; it is never required for content secrecy.
- **Background Blur** is applied by a **Peer** to their own outgoing **Media** before it leaves the device; the other **Peer** receives ordinary (already-blurred) **Media** and needs nothing.
- A **Screen Share** is extra **Media** inside the same **Call**; each **Peer** can share independently, even both at once.

## Threat model (locked: level A, upgradeable)

- **A (MVP):** Trust the self-hosted Signaling Server. Media is P2P-encrypted.
  Adversary = commercial providers / passive eavesdroppers. ✅ chosen.
- **B (shipped 2026-06-10):** "Safety Number" verification — an in-call code
  derived from both DTLS fingerprints, compared verbally, so even a compromised
  Signaling Server cannot MITM undetected.
- **C (later):** Hide metadata (who/when) via Tor. See roadmap — Phase 2 onion
  signaling, Phase 3 media-over-Tor (voice-only, quality cost).

## Flagged ambiguities

- "Like Jitsi / Discord / Teams" — used as a **look-and-feel** reference only.
  Architecturally those route Media through their servers and are mostly **not**
  P2P-E2E; this project deliberately does **not** route Media through any server.
