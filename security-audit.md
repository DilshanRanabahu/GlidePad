# 🔒 GlidePad – Security Audit

**Date:** 2026-11-29 · **Scope:** PC app (`server/`, Go), phone app (`app/`, Expo), protocol, Windows setup on the dev PC · **Version:** 0.1.0 (Phase 1 + rotate + touchpad curve)

## Status after fixes (v0.2.0)

| ID | Status |
|---|---|
| H1 | ✅ **Fixed in code**: X25519 handshake + secretbox frames with counters (`server/internal/secure`, `app/lib/crypto.ts`). Go and TS checked against shared vectors (`protocol/fixtures/crypto.json`); attack tests for tampering, replay, plaintext injection, impostor PC/phone. ⏳ Pairing not yet confirmed end-to-end on the phone. |
| M1 | 🟡 Manual part done (firewall rule set to Private). Home network still needs to be set to Private. Refusing to start on Public networks is not built yet. |
| M2 | ✅ **Fixed in code**: one-time 5-minute pairing code, PC approval prompt (y/n), QR cleared after pairing, "replaced by …" notice. |
| L1 | ✅ Origin must match the host (403 otherwise). |
| L2 | ✅ Active-phone check and input happen under one lock (`HandleIf`). |
| L3 | ✅ Per-IP limit (6 burst, then 1 per 10 s), max 8 pending handshakes, collapsed logging. |
| L4 | ✅ Phone only accepts private / link-local / CGNAT addresses. |
| L5 | ✅ Phone key in `expo-secure-store`; no secrets in AsyncStorage or URLs. |

The findings below describe the **original** v0.1 state.

## Summary

The basics are solid: a strong random token, constant-time comparison, a strict message allow-list, size and rate limits, and no dangerous features (no shell, no file access). The main weakness is that **everything travels unencrypted over `ws://`, including the token**. Anyone who learns the token can take over the mouse, and mouse control alone is enough to take over the PC (Start menu, On-Screen Keyboard, Run dialog…). **This must be fixed before Phase 2 adds the keyboard**, which would also leak typed text, including passwords.

| ID | Severity | Finding |
|---|---|---|
| H1 | 🔴 High | Cleartext transport: token and input are readable and injectable on the network |
| M1 | 🟠 Medium | Firewall allows the PC app on **Public** networks, and this PC's network is Public |
| M2 | 🟠 Medium | Long-lived token on screen; any token holder silently replaces the phone, no PC-side consent |
| L1 | 🟡 Low | No `Origin` check (defence in depth against browser-based attacks) |
| L2 | 🟡 Low | Race when a phone is replaced can leave a mouse button held |
| L3 | 🟡 Low | Failed logins are logged without limit (log flooding) |
| L4 | 🟡 Low | Phone accepts QR codes pointing at public IPs |
| L5 | 🟡 Low | Token stored in plain AsyncStorage |
| I1–I4 | ℹ️ Info | Running elevated, dev server exposure, dependency notes, Android release cleartext |

---

## Threat model

- **Asset:** control of the PC's mouse (Phase 2: keyboard). In practice that means **full control of the logged-in Windows session**.
- **Attackers:** anyone on the same network: other WiFi users, a compromised IoT device, a café/hotel/campus network, or an ARP-spoofing machine on the LAN. Also anyone who **sees the QR code** (shoulder surfing, screen share, screenshot).
- **Out of scope:** an attacker who already runs code on the PC or the phone.

---

## Findings

### H1 🔴 Cleartext transport (token sniffing, replay, injection)
**Where:** `ws://` in [main.go](server/main.go) (`buildURL`), [connection.ts](app/lib/connection.ts), [pairing.ts](app/lib/pairing.ts) (`connectUrl` puts the token in the URL query).

**Problem:** The WebSocket is plain TCP. The token is sent in the clear on every connect and reconnect (every 0.5–5 s after a WiFi hiccup), and all touch messages are unauthenticated after the handshake.
- **Sniffing:** on open WiFi it's trivial. On WPA2-Personal, anyone who knows the WiFi password and captures the phone's handshake can decrypt it. On a switched LAN, ARP spoofing works.
- **Replay:** the sniffed token works until the PC app restarts (and forever once `--remember` exists).
- **Injection / MITM:** an ARP-spoofing attacker can inject `{"t":"c",...}` messages into the live session without knowing the token.

**Impact:** full mouse control of the PC. In Phase 2 it also means keystroke injection, **and every typed password leaks**.

**Fix (recommended):** app-layer authenticated encryption, which works in Expo Go and needs no certificates:
1. The PC app generates a static X25519 key pair. The QR contains `pc_public_key + one-time pairing secret` instead of a reusable token.
2. The phone generates its own key pair. Key exchange (Noise-style, e.g. X25519 + HKDF) derives per-session keys.
3. Every message is sealed with an AEAD (XChaCha20-Poly1305 / NaCl `secretbox`) plus a counter, which blocks replay and reordering.
4. Nothing secret appears in URLs.

Libraries: Go `golang.org/x/crypto` (`curve25519`, `chacha20poly1305`, `hkdf`); phone: `tweetnacl` (pure JS, works in Expo Go). Both are new dependencies, so this needs approval per AGENTS.md rule 7.
*Not viable:* `wss://` with a self-signed certificate. React Native's WebSocket in Expo Go can't pin a custom certificate.

### M1 🟠 Firewall rule allows Public networks
**Evidence (live):** `GlidePad.exe → Inbound/Allow/Public`, and `Ethernet = Public`.

**Problem:** On first run, Windows created an allow rule for the **Public** profile. Whenever the PC app runs on a café/hotel/campus network, it's reachable by everyone there. Combined with H1, that's the riskiest situation.

**Fix:**
- Now (manual): set the home network to **Private** (Settings → Network → Ethernet → Private) and change the rule to Private only: `Set-NetFirewallRule -DisplayName glidepad.exe -Profile Private` (admin).
- In code (already planned in pc-app.md Phase 3): detect a Public profile and **refuse to start unless `--allow-public`** is given, not just warn.

### M2 🟠 Long-lived token, silent takeover
**Where:** [session.go](server/internal/session/session.go) `activate` (new phone replaces old), [main.go](server/main.go) (QR printed and left on screen).

**Problem:**
- The QR (and token) stays on screen for as long as the app runs. A photo, a screen share or a screen recording is enough.
- The same token is reused for every connection, and the phone stores it.
- A second device with the token **silently kicks the user's phone** and takes over. The only sign is a line in the terminal.

**Fix:**
- **One-time pairing:** the QR secret works once and is exchanged for a per-device key (fits the H1 design). Clear the QR from the screen after pairing.
- **Device approval:** the first connect from a new device needs a confirmation on the PC ("Allow Pixel 7? [y/N]"). Known devices can reconnect without asking.
- Show a clear notice on the PC when a phone connects or is replaced, and tell the kicked phone *which* device took over.

### L1 🟡 No `Origin` check
**Where:** `AcceptOptions{InsecureSkipVerify: true}` in [session.go](server/internal/session/session.go).

Browsers always send `Origin`, and a malicious website can open WebSockets to LAN addresses. It still needs the token, so this is low risk today. The phone's React Native WebSocket sends `Origin: http://<pc-ip>:<port>` (checked in `WebSocketModule.kt`).
**Fix:** reject the upgrade unless `Origin` is absent or exactly `http://<listen-ip>:<port>`.

### L2 🟡 Replace race can leave a button held
**Where:** `readLoop` checks `isActive(c)`, *then* calls `Handler.Handle`. `activate` calls `release()` in between.

If the old phone's `{"t":"d","down":true}` is in flight while a new phone connects, it can run after `ReleaseAll`, leaving the left button held until the new phone sends an `up` or disconnects.
**Fix:** do the active check and `Handle` under one lock (e.g. a session-level mutex, or pass a generation number to the handler and ignore stale generations).

### L3 🟡 Unlimited failed-login logging
**Evidence (live):** 50 bad attempts in 1.5 s → 50 log lines, no slowdown.

Brute force is impossible (128-bit token), but an attacker can flood the terminal and log file and hide real events.
**Fix:** rate-limit per IP (e.g. 5/min, then drop silently) and collapse repeated log lines ("✖ 48 more rejected attempts from 192.168.1.66").

### L4 🟡 QR may point to a public IP
**Where:** `URL_RE` in [pairing.ts](app/lib/pairing.ts) accepts any IPv4.

A malicious QR code (poster, message) could make the phone connect to an internet server and report the phone model. Low impact.
**Fix:** only accept RFC 1918 / link-local / CGNAT addresses. Show the PC name and IP and ask "Connect to …?" before the first connection.

### L5 🟡 Token in plain AsyncStorage
**Where:** `saveLastPc` in [settings.ts](app/lib/settings.ts).

It's protected by the app sandbox, but it's readable from backups or a rooted phone.
**Fix:** store secrets with `expo-secure-store` (Android Keystore, available in Expo Go). Keep only non-secret info in AsyncStorage.

---

## Informational

- **I1 Running as administrator** gives a token holder control of elevated windows too. Don't run the PC app elevated. The app could warn if it detects elevation.
- **I2 Dev server exposure:** while `npx expo start` runs, Metro serves the app's source to the LAN. That's normal for development. Don't leave it running on untrusted networks.
- **I3 Dependencies:**
  - `npm audit`: moderate issues only (`glob`, `minimatch` ReDoS / traversal) in **dev tooling** (Jest, Expo CLI). Nothing ships in the app bundle.
  - Go modules are current (`coder/websocket v1.8.15`, `x/sys v0.50.0`). `golang.org/x/term v0.13.0` is an old indirect dependency via `qrterminal`, with no known issue affecting us.
  - **`govulncheck` was not run** (the tool download was blocked in this session). Run `go run golang.org/x/vuln/cmd/govulncheck@latest ./...` in `server/`.
- **I4 Android release builds** block cleartext `ws://` by default. When building an APK, allow cleartext only for private LAN ranges (network security config). That's another reason for H1's app-layer encryption.

## What's already good ✅

- Token: 16 bytes from `crypto/rand`, compared with `subtle.ConstantTimeCompare`, checked **before** the WebSocket upgrade (401, verified live)
- Only `/` is served (404 elsewhere); bound to the LAN IP only (localhost not reachable, verified live)
- Strict parsing: `DisallowUnknownFields`, allow-listed types, range checks, 4 KB read limit, shared fixtures tested in Go and TypeScript
- 500 msg/s rate limit, 10 s idle timeout, `ReadHeaderTimeout` against slow headers
- Held buttons released on disconnect, replacement and shutdown (unit-tested and verified on the phone)
- No shell, file or network features in the PC app; the phone-supplied device name is sanitised before logging; typed text is never logged
- Phone validates every server message and every outgoing message

---

## Recommended order

1. **M1 now** (5 minutes, manual): set the network to Private and limit the firewall rule to Private.
2. **H1 + M2 together** (one protocol change): encrypted session with one-time pairing and device approval. **Do this before Phase 2.**
3. **L1, L2, L3** (small server changes).
4. **L4, L5** (small app changes).
5. Run `govulncheck` and add it plus `npm audit --omit=dev` to the routine checks.
