# Screen Share as a fixed-slot second video track

Screen Share (see `CONTEXT.md`) must not replace the sharer's face: the other
Peer keeps seeing the camera while viewing the screen. That means two
simultaneous outgoing videos.

**Decision:** the screen travels as a **second video track on the same
RTCPeerConnection**, and the receiver tells the videos apart by **fixed slot
position** — media line 0 = voice, 1 = camera, 2 = screen. The camera slot is
always created at call setup (as a trackless transceiver for an audio-only
Peer), the screen slot is appended by whoever shares first and is reused in
both directions (both Peers may share at once). Renegotiation rides the
existing perfect-negotiation machinery; `messages.ts` and the Signaling Server
are untouched.

- **Compositing screen + face into one canvas track** (as Background Blur
  does) was rejected: the layout would be baked in on the sender, the face
  would occlude shared content, and screen text re-encoded through a
  camera-shaped pipeline loses the legibility that is the entire point of
  sharing. The screen track instead keeps its own encoder with
  `contentHint: 'detail'`.
- **A data channel announcing "track X is a screen"** was rejected as a whole
  new in-band subsystem for one bit of information.
- **A new relayed signaling type** (`{type:'share'}`) was rejected because it
  widens the shared protocol and tells the Signaling Server when a share
  starts — app state leaking into a component that today sees only
  connection setup.
- The naive alternative convention — "second video track = screen" by
  arrival order — silently breaks for audio-only Peers (no camera), whose
  _first_ video track would be a screen. The pre-created, possibly trackless
  camera slot exists exactly to keep the mapping deterministic; do not
  "simplify" it away.

## Consequences

- The slot layout is an implicit wire contract between clients. Both Peers
  always load the client from the same deployment (the service worker caches
  nothing), so version skew is limited to an un-reloaded tab across a deploy —
  such a Peer degrades to seeing only the camera, never a wrong video.
- While a share is active the camera sender self-caps to thumbnail quality
  (it is only displayed as a PiP) so the screen gets the bandwidth; quality
  presets keep governing the camera, and Saver additionally caps the screen.
- Sharing no longer touches the camera sender at all: the old
  remember-and-restore track dance (and its device-switch and Background
  Blur special cases) disappears.
