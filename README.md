# SyncCine

[![Live App](https://img.shields.io/badge/Live_App-Open_SyncCine-e5a93b.svg)](https://synccine-s94t.onrender.com)
[![npm version](https://img.shields.io/npm/v/synccine)](https://www.npmjs.com/package/synccine)
[![License: MIT](https://img.shields.io/badge/License-MIT-34d399.svg)](https://github.com/reck98/SyncCine)

> **Watch local movies together in tight sync — with peer-to-peer WebRTC video, voice, and chat. Zero uploads. Zero accounts.**

**[Open Live App](https://synccine-s94t.onrender.com)** · **[Install from npm](https://www.npmjs.com/package/synccine)** · **[Source on GitHub](https://github.com/reck98/SyncCine)** · **[Report an Issue](https://github.com/reck98/SyncCine/issues)**

Each viewer selects the **same local video file** from their own computer. Playback runs natively in the browser's HTML5 `<video>` element at full original quality, while only lightweight sync metadata, chat messages, and peer-to-peer webcam/mic streams traverse the network.

---

## Use Online (Instant — No Install)

Open **[https://synccine-s94t.onrender.com](https://synccine-s94t.onrender.com)**, create a room (you become the **Host**), share the invite link with your friends, and approve them when they knock. Then everyone picks their local copy of the movie!

- Permanent HTTPS (full WebRTC camera & mic support)
- Private rooms with **Host Approval / Waiting Room** (no uninvited guests even if a code leaks)
- No timeouts, no tunnels, no 60-minute limit
- Zero movie uploads (everything plays locally from your disk)

> *(Hosted on Render's free tier — first request after ~15 minutes of inactivity may take ~30–50 seconds to wake up.)*

---

## Quick Start (Run Locally / CLI)

Requires **Node.js 18+**. No accounts, no API keys, no separate tunnel installs.

```bash
npx synccine
```

Or install globally:

```bash
npm install -g synccine
synccine
```

What happens automatically when you run it:
1. Starts SyncCine locally on `http://localhost:3000`.
2. Opens a **Cloudflare Quick Tunnel** (`https://*.trycloudflare.com`) via [`untun`](https://github.com/unjs/untun) — **no account, no authtoken, no warning interstitial**. *(On the very first run, `untun` downloads and caches the `cloudflared` binary automatically.)*
3. Prints both URLs in your terminal:
   ```text
   ┌──────────────────────────────────────────────────────────
   │  Local:  http://localhost:3000
   │  Share:  https://random-words.trycloudflare.com
   └──────────────────────────────────────────────────────────
   ```
4. Open `http://localhost:3000` (or the `Share` URL), enter your display name, click **Create New Room**, and click **Copy Link** — SyncCine automatically copies the **public HTTPS invite link** (`https://...trycloudflare.com/?room=abc-1234`) so your friends can join immediately.
5. Both of you pick your local copy of the movie and hit Play.
6. Press **`Ctrl+C`** when done — SyncCine notifies active rooms and cleanly closes both the tunnel and server.

### CLI Options

```text
synccine [options]

  --port <number>        Port to listen on (default: 3000 or $PORT)
  --tunnel <provider>    Tunnel provider: cloudflare (default), pinggy, or none
  --no-tunnel            Alias for --tunnel=none (run locally only)
  -v, --version          Show version number
  -h, --help             Show help message
```

### Tunnel Providers (No Account Required)

| Flag | Provider | Pros | Notes |
|---|---|---|---|
| *(default)* `--tunnel=cloudflare` | Cloudflare Quick Tunnel (`untun`) | **No time limit**, no warning page, fast edge | Some ISP DNS resolvers briefly show `NXDOMAIN` or `522` on brand-new subdomains (wait ~15s & refresh, or use DNS `1.1.1.1`/`8.8.8.8`) |
| `--tunnel=pinggy` | Pinggy (`ssh` over port 443) | **Instant wildcard DNS** (~2.5s), zero downloads | Free-tier tunnels expire after **60 minutes** and may show a one-time click-through screen |
| `--no-tunnel` / `--tunnel=none` | None (local only) | Instant offline start | Camera/mic requires HTTPS when shared across PCs |

Quick fallback if Cloudflare DNS acts up on your network:

```bash
npx synccine --tunnel=pinggy
```

---

## Features

- **100% Local Playback:** Supports `.mp4`, `.webm`, `.mkv`, and `.mov` via `URL.createObjectURL()` (auto-revoked on switch/unload), drag-and-drop, and in-memory `.srt` → `.vtt` subtitle loading.
- **Host Approval / Waiting Room:** Room creator becomes the **Host**. Anyone joining via code or invite link waits for host approval (**Approve / Decline**), with automatic host transfer if the host leaves and seamless reconnect tokens.
- **File Matching:** Compares file name, size, and duration across the room with subtle status badges (`Ready`, `File Matched`, `Duration Mismatch (>1s)`).
- **Precision Sync Engine:** NTP-style RTT clock offset estimation (on connect & every 15s), echo-loop suppression, authoritative late-joiner state, soft `playbackRate` drift nudging (`0.96×` / `1.04×` for `0.15s`–`1.5s` drift), hard seek above `1.5s`, and per-user manual A/V offset (`-5s` to `+5s`).
- **WebRTC Video & Voice Call:** Perfect Negotiation (polite/impolite peer) mesh for up to 4 participants with trickle ICE queuing, echo cancellation/noise suppression/auto-gain, independent per-peer voice volume sliders, graceful permission fallbacks (video+audio → audio-only → listen-only), and a draggable compact PiP strip.
- **Live Chat & Activity Log:** XSS-safe real-time chat (`textContent` only), system event notices, and unread badge count when collapsed.
- **Keyboard Shortcuts:** `Space` (play/pause), `←` / `→` (seek ±10s), `F` (fullscreen), `M` (mute movie). Disabled while typing in chat.
- **Graceful Shutdown:** Handles `SIGINT` (`Ctrl+C`), `SIGTERM`, and `SIGBREAK` with timestamped logs, HTTP `503` drain on `/health`, room notices, tunnel teardown, and double-`Ctrl+C` force exit.

---

## Troubleshooting

### Missing audio or blank video on `.mkv` files
Browsers often lack decoders for AC3/DTS/EAC3 audio tracks inside `.mkv` containers. Remux to `.mp4` with AAC audio **without re-encoding the video** (instant, zero quality loss):

```bash
ffmpeg -i input.mkv -c:v copy -c:a aac output.mp4
```

SyncCine detects incompatible files automatically and displays this command in a non-blocking banner with a copy button.

### WebRTC video/voice won't connect on mobile or strict NATs
Most home Wi-Fi networks connect peer-to-peer using the built-in Google STUN servers. For restrictive corporate/cellular NATs, add optional TURN credentials in a `.env` file (either in the folder where you run `synccine` or the repo root):

```env
TURN_URL=turn:your-turn-host:3478
TURN_USERNAME=your-username
TURN_CREDENTIAL=your-password
```

### Cloudflare Quick Tunnel shows `NXDOMAIN` or `Error 522`
Some ISP DNS resolvers take 15–30 seconds to pick up a brand-new `*.trycloudflare.com` subdomain (or briefly cache `NXDOMAIN`).
- Wait ~15 seconds and refresh, **or** switch your DNS to `1.1.1.1` / `8.8.8.8`.
- For instant DNS right now, run the built-in Pinggy fallback instead:
  ```bash
  npx synccine --tunnel=pinggy
  ```
  *(Note: free Pinggy tunnels expire after 60 minutes.)*

### Offline / local-only mode or custom port
```bash
synccine --no-tunnel --port 4000
```

> **Note:** Modern browsers block `getUserMedia` (camera & mic) on non-HTTPS origins other than `localhost`. Use the built-in automatic tunnel (HTTPS) whenever friends join from another machine.

---

## Environment Variables

Copy `.env.example` to `.env` if you want to customize defaults:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `MAX_ROOM_SIZE` | `4` | Max participants per room (`2`–`8`) |
| `TUNNEL_PROVIDER` | `cloudflare` | `cloudflare`, `pinggy`, or `none` |
| `NO_TUNNEL` | unset | Set to `1` or `true` to disable automatic tunneling |
| `STUN_URL` | Google STUN | Comma-separated STUN server URLs |
| `TURN_URL` | empty | Optional TURN server URL(s) |
| `TURN_USERNAME` | empty | Optional TURN username |
| `TURN_CREDENTIAL` | empty | Optional TURN credential |

*(When deployed on Render, Railway, Fly.io, Heroku, or Koyeb, automatic tunneling is disabled automatically.)*

---

## Developer Guide

### Project Structure

```text
SyncCine/
├── package.json            # Bin entrypoint ("synccine"), files whitelist, minimal deps
├── .env.example            # Example environment config
├── README.md
├── server/
│   └── index.js            # CLI flags, Express, /health, /api/config, /api/ice-config,
│                           # Socket.io signaling & room state, untun auto-tunnel, shutdown
└── public/
    ├── index.html          # Landing screen & dark cinema room shell
    ├── styles.css          # Dark cinema theme, overlay controls, responsive sidebar, PiP
    └── js/
        ├── app.js          # Room lifecycle, UI wiring, public link sharing, shortcuts, PiP
        ├── sync.js         # ObjectURL player, SRT->VTT, clock sync, drift correction
        ├── webrtc.js       # Perfect Negotiation RTCPeerConnection mesh & media toggles
        └── chat.js         # XSS-safe chat, system notices, unread counter
```

### Local Development

```bash
git clone https://github.com/reck98/SyncCine.git
cd SyncCine
npm install
npm run dev        # auto-restarts on edits, runs with --no-tunnel
npm run check      # syntax checks server + all frontend ES modules
```

### HTTP Endpoints
- `GET /health` — `{ status: "ok" | "shutting_down", rooms, uptime, tunnel }` (returns HTTP `503` during graceful shutdown)
- `GET /api/config` — `{ publicUrl, maxRoomSize, tunnelActive }`
- `GET /api/ice-config` — `{ iceServers, maxRoomSize }`

### Deploy on Render (Permanent HTTPS — Recommended)
A ready-to-use [`render.yaml`](./render.yaml) Blueprint is included in the repo:

1. Go to [dashboard.render.com](https://dashboard.render.com) → **New** → **Blueprint**.
2. Connect **`reck98/SyncCine`** — Render automatically configures:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start` *(tunnel is auto-disabled via `RENDER` / `NO_TUNNEL=1`)*
   - **Health Check Path:** `/health`
3. Click **Apply**. Within ~1 minute you get a permanent `https://<your-app>.onrender.com` URL (full WebRTC camera/mic support, zero tunnels, zero 60-minute limit).
4. *(Optional)* Add `TURN_URL`, `TURN_USERNAME`, and `TURN_CREDENTIAL` in Render's **Environment** tab if friends connect over strict mobile/corporate NATs.

> **Tip:** Render's free tier sleeps after ~15 minutes of inactivity. Ping `https://synccine-s94t.onrender.com/health` (e.g., via UptimeRobot) if you want zero cold-start delay.

*(Works identically on Railway / Fly.io using `npm install`, `npm start`, and `/health`.)*

---

## Publishing to npm

1. Verify the package builds cleanly and check exactly what files will be published:
   ```bash
   npm run check
   npm pack --dry-run
   ```
2. Log in to npm:
   ```bash
   npm login
   ```
3. Publish:
   ```bash
   npm publish --access public
   ```
   *(If `synccine` is ever claimed before you publish, change `"name"` in `package.json` to a scoped name like `"@yourusername/synccine"`.)*

---

## License

MIT

> **Tunnel Notice:** Automatic sharing uses [Cloudflare Quick Tunnels](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) via `untun`. Quick tunnel URLs are ephemeral, change on every restart, and are intended for personal watch parties and testing. Pass `--no-tunnel` to disable.
