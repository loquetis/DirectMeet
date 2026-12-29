# Changelog

## 1.0.3

- Public STUN and public IP lookup are off by default and can be turned on with one setting.
- When the setting is on, DirectMeet uses the same Google STUN servers and automatic public IP invite as 1.0.2.
- When the setting is off, invites use the LAN IP, and the host can type a public IP or hostname.

## 1.0.2

- Validate every signaling message and keep the host running when a client sends malformed data.
- Bound WebSocket payloads, waiting-room size, connections, join timeouts, and transfer ownership.
- Reject reused file IDs and ignore file chunks from anyone except the original sender.
- Join with microphone only, camera only, or neither, and add a device later.
- Route screen share by a signaled stream ID so a missing camera cannot steal the screen track.
- Fail closed on background-blur errors by sending a blurred fallback instead of raw camera video.
- Map only the TCP signaling port, document STUN/IP lookups and optional TURN, and start hosting before the public IP lookup finishes.
- Upgrade Electron and replace `nat-api`.

## 1.0.1

- Removed the chat file size cap so meetings can share files of any size.
- Stream file transfers over a WebRTC data channel with backpressure, and fall back to the host signaling relay when a direct channel is unavailable.
- Write incoming files to disk instead of buffering them in memory, then save them after an explicit accept.
- Show transfer progress, speed, and ETA, with cancel on both sides and SHA-256 integrity checks.
- Display the app version on the home screen.

## 1.0.0

- Initial DirectMeet release.
