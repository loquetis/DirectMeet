# Changelog

## 1.0.1

- Removed the chat file size cap so meetings can share files of any size.
- Stream file transfers over a WebRTC data channel with backpressure, and fall back to the host signaling relay when a direct channel is unavailable.
- Write incoming files to disk instead of buffering them in memory, then save them after an explicit accept.
- Show transfer progress, speed, and ETA, with cancel on both sides and SHA-256 integrity checks.
- Display the app version on the home screen.

## 1.0.0

- Initial DirectMeet release.
