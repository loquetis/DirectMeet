# DirectMeet

DirectMeet is a self-hosted desktop app for video meetings, screen sharing, and chat on **Windows** and **macOS**. Current version: **1.0.4**. One person hosts the meeting from the app itself. Everyone else joins that host directly. There is no DirectMeet server, account system, or hosted signaling service.

## Features

- Dual mode: **Host a Meeting** or **Join a Meeting**
- Full-mesh WebRTC audio, video, and screen sharing for 1:1 and small group calls
- Local camera background blur (off, light, strong) with no cloud processing
- Waiting room with host Allow / Deny, Kick, and Lock Room
- In-meeting chat with unread badge and streamed file sharing of any size
- IP-based invites, LAN invites, and manual IP / port / room code / fingerprint fields
- Session self-signed TLS certificate with SHA-256 fingerprint pinning over WSS
- Public IP detection with provider fallbacks
- Optional automatic port mapping with UPnP IGD, NAT-PMP, and PCP, plus a clear status if you must forward ports yourself

## Requirements

- Node.js 20+ and npm
- Windows 10+ or macOS 12+ for packaged builds
- Camera, microphone, and (for sharing) screen-recording permission

## Development

```bash
npm install
npm run dev
```

`npm run dev` starts Vite and launches Electron. The renderer hot-reloads; restart the process after main/preload changes if needed.

Useful scripts:

```bash
npm run typecheck
npm test
npm run build
```

## Packaging

Build the production renderer and Electron bundles, then package:

```bash
# Windows NSIS installer + portable executable
npm run dist:win

# macOS DMG + ZIP
npm run dist:mac
```

`npm run dist` builds every target configured for the current machine. Cross-compiling macOS artifacts from Windows or Linux is not supported by Apple tooling; build the macOS packages on a Mac. Windows packages are produced with electron-builder (NSIS / portable).

Artifacts are written to `release/`.

### macOS permissions

The packaged app includes usage descriptions and entitlements for:

- Camera
- Microphone
- Screen Recording (required for `desktopCapturer`)

On first share, macOS may ask you to enable DirectMeet under **System Settings → Privacy & Security → Screen Recording**, then restart the app.

## How a meeting works

1. The host starts DirectMeet and chooses **Host Meeting**.
2. The app generates a session TLS certificate, starts an embedded WSS signaling / lobby / chat server, detects LAN IPs, and tries automatic router port mapping. Public IP lookup runs only if you turn on public servers.
3. The host copies an invite such as:

   `directmeet://203.0.113.10:47821/AB2CD3?fp=<sha256-fingerprint>`

4. Guests paste the invite (or enter IP, port, room code, and fingerprint), preview their camera, and wait in the lobby.
5. The host admits guests. Admitted participants form a WebRTC mesh for media. Chat and signaling stay on the host's TLS server.

Guests pin the host certificate fingerprint from the invite. DirectMeet does not disable TLS verification globally.

## Privacy and public servers

**Use public servers to find my public IP (STUN + IP lookup)** is off by default. While it is off, DirectMeet does not contact Google STUN or public IP lookup services. LAN meetings use the local IP. For an internet guest, type your public IP or DDNS hostname, or turn the setting on.

When the setting is on, DirectMeet behaves like 1.0.2: it uses Google STUN (`stun.l.google.com` and `stun1.l.google.com`) and looks up the public IP from public providers so the internet invite can fill in automatically. A custom TURN server is contacted only if you enter one.

## WAN sessions and router port forwarding

Same-LAN meetings usually work with the LAN invite and no router changes.

When you host a meeting, DirectMeet tries to open the signaling port on the LAN router without blocking startup:

1. It reads the real default gateway from the operating system routing table (Windows, macOS, or Linux). It does not assume the gateway is `x.x.x.1`.
2. It looks for a UPnP Internet Gateway Device with SSDP, then requests `AddPortMapping` for the signaling TCP port and asks the router for its external IP.
3. If UPnP is unavailable, it tries NAT-PMP and then PCP on UDP 5351 at the detected gateway.
4. Successful mappings are refreshed while the meeting is open and removed when you stop hosting or quit the app.

The invite popover shows which method succeeded, or a failure with instructions to forward the port yourself. Router-reported external IP is shown in that status. Public STUN and public IP lookup stay off unless you enable **Use public servers to find my public IP**.

For guests on another network:

1. Prefer automatic mapping. Confirm the invite popover says the port is mapped, and note the method (UPnP IGD, NAT-PMP, or PCP).
2. If mapping fails, enable UPnP on the router or forward this port on the host's router to the host computer:
   - **TCP 47821** (or the port shown in the app) for encrypted signaling, lobby, chat, and file-transfer fallback
   - WebRTC audio, video, and screen share use dynamic UDP ports negotiated by ICE. Forwarding UDP 47821 is not required.
3. Share the **public IP invite**. If public IP detection is off or fails, type the public IP or hostname, or use the router external IP shown after a successful mapping.
4. Allow DirectMeet through the host firewall.

To test on a real router: host a meeting, open the invite popover, and confirm the mapping status. From a phone on cellular data, join with the public IP invite. If the popover reports failure, forward TCP 47821 to the host LAN IP and try again.

If both sides are behind strict symmetric NAT, a direct WebRTC path may still fail. DirectMeet does not run a TURN relay. On a very restrictive network, configure an optional TURN server URL, username, and credential in the app settings.

## Testing

The Vitest suite covers:

- Invite URI generation and parsing
- Self-signed certificate generation and fingerprint pinning
- Public IP detection fallbacks with mocked providers
- Default gateway detection from mocked routing tables
- UPnP IGD, NAT-PMP, and PCP mapping with mocked routers and fallbacks
- Embedded TLS/WSS signaling: start/stop, room codes, lobby allow/deny, kick, lock, SDP/ICE relay, chat, and file-offer relay
- Invite parsing, including legacy `directmeet://` links
- WebRTC join negotiation helpers, background-blur levels, streamed file chunking, backpressure, resume/cancel, and SHA-256 integrity

```bash
npm test
```

## Security notes

- Electron uses `contextIsolation: true`, `nodeIntegration: false`, and a typed preload bridge
- Signaling runs over WSS with a per-session self-signed certificate
- Joiners must present the matching room code and wait for host approval
- Only the host can admit, deny, kick, or lock the room

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to report bugs, suggest features, and open pull requests. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

MIT
