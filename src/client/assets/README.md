# Committed model assets (ADR-0006)

## selfie_segmenter.tflite

MediaPipe Selfie Segmenter, float16 variant — person segmentation for
Background Blur. License: Apache-2.0 (Google).

- Source: <https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite>
- Fetched: 2026-07-08
- Size: 249,537 bytes
- SHA-256: `191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b`

To upgrade: download the new file, verify it against Google's published hash,
replace it here, and update this record. Never load it from a CDN at runtime —
a Call must not contact any third party (ADR-0006).
