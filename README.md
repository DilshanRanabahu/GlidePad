# GlidePad

Use your Android phone as a laptop-style touchpad for your Windows PC, over WiFi.

- **Touchpad gestures:** move with acceleration tuned like a Windows Precision Touchpad, tap to click, two-finger tap for right click, three-finger tap for middle click, two-finger scroll, tap-and-drag
- **Portrait or landscape** (landscape gives a wide, laptop-like pad)
- **Encrypted and paired:** one-time QR pairing, approval on the PC, X25519 + XSalsa20-Poly1305 end-to-end encryption, no reusable secret on the network
- **Small standalone PC app:** a single ~7 MB Go `.exe`, nothing to install

> Status: early development (v0.2). Phase 1 (touchpad) works; keyboard and media controls are next. See [features.md](features.md).

## How it works

```
[Phone: Expo app] ──encrypted WebSocket (WiFi)──► [PC: GlidePad.exe] ──SendInput──► Windows mouse
```

1. Run `GlidePad.exe` on the PC. The first time, it shows a pairing QR code.
2. Scan it with the GlidePad app on your phone and check the **PC key** matches.
3. Type `y` in the PC window to allow the phone. From then on the phone reconnects by itself.

## Run it (development)

**PC app** (Windows, [Go](https://go.dev/dl/) 1.27+):

```powershell
cd server
go build -ldflags "-s -w" -o GlidePad.exe .
.\GlidePad.exe            # type p + Enter to pair another phone
```

Allow it on **Private networks** when Windows Firewall asks, and make sure your home network is set to *Private*.

**Phone app** ([Node.js](https://nodejs.org) + [Expo Go](https://expo.dev/go) on the phone, same WiFi):

```powershell
cd app
npm install
npx expo start             # scan the Expo QR with Expo Go
```

**Tests:**

```powershell
cd server; go test ./...
cd app;    npm run typecheck; npm test
```

## Documentation

| Doc | What's in it |
|---|---|
| [features.md](features.md) | Features and phase checklist |
| [design.md](design.md) | UX, gestures, acceleration curve, protocol |
| [pc-app.md](pc-app.md) | The Windows app: architecture, Win32 input, build |
| [security-audit.md](security-audit.md) | Threat model, findings and fixes |
| [AGENTS.md](AGENTS.md) | Rules and tips for AI coding agents working on this repo |

## Security

The phone and PC authenticate each other with keys from a one-time pairing, and every message is encrypted and replay-protected. Details and remaining items are in [security-audit.md](security-audit.md). Please report security issues privately rather than in a public issue.
