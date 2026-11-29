# 📐 GlidePad – Design Document

Companion to [features.md](features.md) and [pc-app.md](pc-app.md). This document describes **how** the app looks, feels and works.

---

## 1. Research summary

### Existing apps

| App | Strengths | Weaknesses |
|---|---|---|
| **KDE Connect** | Free, open source. Touchpad + keyboard, presentation remote with a "laser pointer" driven by phone movement. | Touchpad is one feature among many, so it feels basic. |
| **Remote Mouse** | Mimics Apple Magic Trackpad gestures, gyro mouse, left-handed mode, password-protected connections. | Users describe the UI as outdated and the app as rarely updated. |
| **Unified Remote** | 40+ remotes, media controls, auto-detects the PC server, touchpad behaves like a laptop touchpad. | Many features are paywalled. The UI is busy. |

### Takeaways for our design
1. **The touchpad is the product.** It must open straight into a full-screen pad, with everything else one tap away.
2. **Connecting must be effortless.** Competitors auto-detect the PC. We use a QR scan (Expo Go has no UDP broadcast), plus remembering the last PC.
3. **Modern, clean UI** is an easy differentiator, because the main competitor is criticised for an outdated look.
4. **Security by default.** One-time QR pairing with approval on the PC, and end-to-end encryption, not an optional password.
5. **Laptop-touchpad muscle memory.** Gesture mapping follows Windows Precision Touchpad conventions.

### Technical findings
- **Expo SDK 58** (Oct 2026) is the current release. Expo Go on the stores follows the latest SDK, so we target SDK 58. It bundles `react-native-gesture-handler` and `react-native-reanimated` v4 (New Architecture only).
- **PC app language: Go.** It compiles to one small standalone `.exe` (~8–10 MB, no runtime to install), has solid WebSocket/QR/tray libraries, and calls `user32.dll` (`SendInput` with `INPUT`/`MOUSEINPUT`/`KEYBDINPUT` structs) through `golang.org/x/sys/windows`. Alternatives considered: Node.js + SEA (~45 MB), Python/PyInstaller (large, antivirus false positives), C#/.NET (large self-contained build), Rust/C++ (harder for little gain).
- Microsoft marks `mouse_event` as superseded, so we use **`SendInput`**.
- `SendInput` with `MOUSEEVENTF_MOVE` (relative) is affected by Windows' "Enhance pointer precision". We apply our own acceleration and use `SetCursorPos` for moves so the result is predictable (see §6).

---

## 2. Design principles

1. **Zero-look operation:** the user watches the PC screen, not the phone. No small targets in the pad area, with haptic confirmation for actions.
2. **Instant:** under 20 ms from touch to cursor movement on a normal home WiFi network.
3. **One-handed friendly:** controls sit in the bottom third of the screen.
4. **Dark first:** a dark UI with minimal glare and battery use (the screen stays on).
5. **Forgiving gestures:** generous thresholds, so a tap is never read as a drag.

---

## 3. Screens & navigation

```
Connect ──(scan QR / last PC)──► Touchpad ◄──► Keyboard
                                   │  ▲
                                   ▼  │
                         Settings / Media / Shortcuts (bottom sheets)
```

### 3.1 Connect screen
```
┌─────────────────────────┐
│      📱 → 🖥️             │
│   GlidePad        │
│                         │
│  ┌───────────────────┐  │
│  │  Last PC:         │  │
│  │  MY-DESKTOP    │  │
│  │  [  Reconnect  ]  │  │
│  └───────────────────┘  │
│                         │
│  [ 📷 Scan QR code ]    │
│  Enter IP manually ›    │
└─────────────────────────┘
```
- The QR scanner opens full-screen with a cutout frame.
- Errors are shown inline ("Can't reach PC. Is the server running? Same WiFi?").

### 3.2 Touchpad screen (main)
```
┌─────────────────────────┐
│ ● Connected  12ms   ⚙️  │  ← status bar (thin)
│                         │
│                         │
│                         │
│        TOUCH AREA       │  ← ~75% of the screen
│   (subtle dot grid,     │
│    touch ripples)       │
│                         │
│                         │
├────────────┬────────────┤
│    LEFT    │   RIGHT    │  ← click buttons (optional)
├────────────┴────────────┤
│  ⌨️    🎵    ⚡    🖥️    │  ← dock: keyboard, media, shortcuts, presentation
└─────────────────────────┘
```
- Touch ripples show where fingers are, so the user can confirm recognition.
- A thin scroll strip on the right edge (optional setting) allows one-finger scrolling.
- **Landscape** gives a wider pad, like a laptop. The ⟲ button in the top bar flips portrait ↔ landscape and locks it there (`expo-screen-orientation`), so it works even when the phone's auto-rotate is off. In landscape the click buttons shrink to 60 dp, and the settings sheet is taller and max 640 dp wide. Rotating resets the gesture state and releases any drag in progress.

### 3.3 Keyboard screen
- A text field that is always focused. Each character is sent as it's typed (`txt`); deletions are sent as Backspace.
- A row of special keys above the keyboard: `Esc` `Tab` `Ctrl` `Alt` `Win` `←` `↑` `↓` `→` `Enter`.
- Modifier keys are sticky toggles (tap `Ctrl`, then `C` sends `Ctrl+C`).
- A small touchpad strip stays at the top so the cursor can be moved without leaving the screen.

### 3.4 Bottom sheets
- **Media:** volume slider (sends volume up/down steps), mute, prev, play/pause, next.
- **Shortcuts:** a grid of user-defined buttons (label + key combo). Defaults: Copy, Paste, Undo, Show Desktop, Task View, Lock (`Win+L`).
- **Presentation:** large Prev / Next buttons, Start (`F5`), End (`Esc`), Black screen (`B`).
- **Settings:** see §8.

---

## 4. Visual design

| Token | Value | Use |
|---|---|---|
| `bg` | `#0E0F12` | App background |
| `pad` | `#16181D` | Touch area |
| `surface` | `#1F222A` | Buttons, sheets |
| `border` | `#2A2E38` | Dividers |
| `text` | `#E8EAF0` | Primary text |
| `muted` | `#8A90A0` | Secondary text |
| `accent` | `#4F8CFF` | Active states, ripples |
| `success` | `#3DDC97` | Connected dot |
| `danger` | `#FF5C6C` | Disconnected / errors |

- **Font:** system font (Roboto on Android). Sizes 12 / 14 / 17 / 22.
- **Radius:** 14 px for buttons and sheets.
- **Motion:** ripples fade over 250 ms, sheets use a spring animation (Reanimated).
- **Light theme:** optional in a later phase, using the same tokens with light values.

---

## 5. Gesture recognition

Implemented with `useManualGesture()` from `react-native-gesture-handler` v3 (bundled with Expo SDK 58), which reports every touch point to one custom state machine in `app/gestures/recognizer.ts`.

The touch callbacks run on the **JS thread** (`runOnJS: true`). Every move has to reach the WebSocket, which lives on the JS thread, so running the recognizer in a UI-thread worklet would add a thread hop without lowering latency. The touchpad screen does no other JS work while in use, so the JS thread stays free. The recognizer is a pure function `step(state, event, settings) → { state, out }` plus `tick(state, now)` for the tap timeout, which keeps it unit-testable.

### 5.1 Thresholds (tunable)

| Constant | Value | Meaning |
|---|---|---|
| `TAP_MAX_MS` | 180 ms | Max duration of a tap |
| `TAP_SLOP_PX` | 10 px | Max movement for a tap |
| `DOUBLE_TAP_MS` | 250 ms | Window for the second tap (tap-and-drag) |
| `MULTI_TAP_MS` | 250 ms | Max duration of a two/three-finger tap |
| `SCROLL_START_PX` | 8 px | Two-finger movement before scrolling starts |
| `SWIPE3_PX` | 60 px | Three-finger travel for a swipe |
| `PINCH_START` | 8 % | Distance change between two fingers to start a pinch |

### 5.2 State machine

```
            touch down (1 finger)
IDLE ─────────────────────────────► ONE_DOWN
  ▲                                   │ moved > slop        → MOVING (send m)
  │                                   │ up < TAP_MAX_MS     → TAP_PENDING
  │                                   │ 2nd finger down     → TWO_DOWN
  │
  │  TAP_PENDING ── timeout DOUBLE_TAP_MS ──► send left click → IDLE
  │       │ touch down again
  │       ▼
  │   DRAG_READY ── moved > slop ──► DRAGGING (send d down, then m...)
  │       │ up quickly                    │ up → send d up → IDLE
  │       └──► send double click → IDLE
  │
  │  TWO_DOWN ── up < MULTI_TAP_MS, no movement ──► right click
  │     │ parallel move > SCROLL_START_PX ──► SCROLLING (send s)
  │     │ distance change > PINCH_START   ──► PINCHING (send Ctrl + s)
  │     │ 3rd finger down                 ──► THREE_DOWN
  │
  │  THREE_DOWN ── quick up ──► middle click
  │        │ travel > SWIPE3_PX ──► swipe up/down/left/right (send k) — once per gesture
  └──────── all fingers up ──────────────────────────────────────────────────┘
```

Note: a single tap is sent only after `DOUBLE_TAP_MS` expires, which adds ~250 ms of click delay. Setting option **"Fast tap"** sends the click immediately and disables tap-and-drag (drag is still possible with the LEFT button held + one finger).

### 5.3 Haptics
- Light impact: click, right click.
- Medium impact: drag start, three-finger swipe.
- Selection tick: each scroll "notch" (optional, off by default).

---

## 6. Pointer movement & acceleration

The curve is modelled on a **Windows Precision Touchpad at default speed** and works in physical units (1 dp = 25.4/160 mm), so it feels the same on any phone. The phone computes cursor pixels and the PC app adds them up, keeping sub-pixel remainders:

```
speed  = EMA(|delta_mm| / max(dt, 8 ms))            mm/s, smoothed over ~20 ms
t      = smoothstep((speed − 20) / (300 − 20))      0 … 1
gain   = 10 px/mm × sensitivity × (1 + (6 − 1) × acceleration × t)
move   = delta_mm × gain
```

| Param | Default | Range |
|---|---|---|
| `sensitivity` | 1.0 | 0.3 – 3 (overall multiplier) |
| `acceleration` | 1.0 | 0 (constant speed) – 2 |
| slow gain | 10 px/mm | below 20 mm/s: precise |
| fast gain | 60 px/mm peak | above 300 mm/s |

Measured on the test phone (Galaxy A06, 25.4 mm swipes): slow 10 px/mm, normal (~150 mm/s) **28 px/mm**, fast (~320 mm/s) **42 px/mm**. The first curve (dp/ms based) gave only ~18 and ~30, which felt slower than the laptop touchpad. Settings saved with the old meaning (`pt.settings.v1`) are migrated to `v2` without the old pointer numbers.

- Acceleration runs on the **phone** (it knows exact touch timestamps) and the server simply applies integer pixels plus remainders. This keeps the server simple and the feel consistent across PCs.
- The server moves the cursor with `GetCursorPos` + `SetCursorPos`, so Windows "Enhance pointer precision" doesn't double-accelerate. Fallback: `SendInput` relative move (setting: "Use system acceleration").
- **Scroll** uses `SendInput` with `MOUSEEVENTF_WHEEL` / `MOUSEEVENTF_HWHEEL`, sending fractional `WHEEL_DELTA` (120) units for smooth scrolling in modern apps. The phone converts finger travel to notches (30 dp = 1 notch at scroll speed 1.0) and applies natural scrolling. Protocol sign follows Windows: `dy > 0` scrolls up, `dx > 0` scrolls right.

---

## 7. System architecture

### 7.1 App (Expo SDK 58, TypeScript)

```
app/
├── App.tsx                 # navigation + providers
├── screens/
│   ├── ConnectScreen.tsx
│   ├── TouchpadScreen.tsx
│   ├── KeyboardScreen.tsx
│   └── sheets/             # Media, Shortcuts, Presentation, Settings
├── gestures/
│   ├── recognizer.ts       # state machine (worklet)
│   └── acceleration.ts
├── lib/
│   ├── socket.ts           # WebSocket client, batching, reconnect, ping
│   ├── protocol.ts         # shared message types
│   └── storage.ts          # AsyncStorage: settings, last PC, shortcuts
└── theme.ts                # tokens from §4
```

- **State:** React context + `useReducer` (small app, so no Redux).
- **Batching:** move/scroll deltas accumulate in a ref and are flushed once per `requestAnimationFrame`. Clicks and keys are sent immediately.

### 7.2 PC app (Go)

```
server/
├── main.go             # flags, config, start HTTP + WebSocket, show QR
└── internal/
    ├── session/        # auth, one active client, heartbeat
    ├── protocol/       # message types + validation
    ├── input/          # Win32: SendInput, SetCursorPos, GetCursorPos
    └── keys/           # key name → virtual-key code map
```

- **One active client** at a time. A new authenticated client replaces the old one.
- Win32 calls are direct `syscall`s and take microseconds.
- Run with `go run .` during development. `go build` produces the standalone `.exe`. Full details in [pc-app.md](pc-app.md).
- The app (TypeScript) and PC app (Go) can't share code, so the protocol is kept in sync with shared JSON fixtures in `protocol/fixtures/` that both test suites load.

---

## 8. Settings

| Setting | Default |
|---|---|
| Pointer sensitivity | 1.6 |
| Pointer acceleration | 1.2 |
| Scroll speed | 1.0 |
| Natural scrolling | On |
| Fast tap (no tap-to-drag) | Off |
| Show click buttons | On |
| Orientation (Auto / Portrait / Landscape) | Auto |
| Right-edge scroll strip | Off |
| Haptics | On |
| Keep screen awake | On |
| Left-handed mode (swap buttons) | Off |
| Use system acceleration | Off |

---

## 9. Connection & protocol

### 9.1 Flow
```
PC start  → load/create PC identity key (%APPDATA%\GlidePad\identity.json)
          → no paired phones (or user types p): open a pairing window (5 min)
          → QR: ws://192.168.1.20:8765/?c=<one-time code>&k=<PC public key>&n=MY-DESKTOP

Pairing   phone → hs1 {mode:"pair", e, s, name}   (plaintext; public keys only)
          PC    → hs2 {e, mac}                     proves PC key + code
          phone → hs3 {mac}                        proves phone key + code
          PC    → [enc] {t:"wait"} → asks the user "Allow? y/n"
          PC    → [enc] {t:"hello", name, w, h}    phone saved as paired; code spent
          phone saves {host, port, name, pcKey} as "last PC" (never the code)

Reconnect same, with mode:"auth" and no code; the PC only accepts phone keys it has paired.
```
Details of the crypto are in §10. The PC key survives restarts, so a paired phone reconnects with one tap.

### 9.2 Messages
All messages are JSON objects with a `t` (type) field. See [features.md](features.md#protocol) for the full table. Additions:

| Direction | Message | Meaning |
|---|---|---|
| server → app | `{ "t": "hello", "name": "...", "w": 1920, "h": 1080 }` | Handshake OK |
| server → app | `{ "t": "pong", "ts": 123 }` | Latency reply |
| server → app | `{ "t": "wait" }` | New phone: waiting for approval on the PC |
| server → app | `{ "t": "bye", "reason": "replaced", "by": "Pixel 7" }` | Disconnected. Reasons: `replaced`, `shutdown`, `unknown_device`, `pairing_closed`, `rejected`, `bad_handshake`, `busy` |
| app → server | `{ "t": "dc", "b": "l" }` | Double click |

### 9.3 Reliability
- Ping every 2 s. If 3 pongs are missed, the app shows "Reconnecting…" and retries with backoff (0.5 s → 1 s → 2 s → 5 s max).
- On reconnect, any held button is released on the server (safety: no stuck drag).
- The server releases held buttons/modifiers when a client disconnects.

---

## 10. Security

See [security-audit.md](security-audit.md) for the threat model. Implementation: `server/internal/secure` (Go) and `app/lib/crypto.ts` (TS), kept identical by the shared vectors in `protocol/fixtures/crypto.json`.

**Keys:** PC static X25519 key (in `%APPDATA%\GlidePad`), phone static X25519 key (Android Keystore via `expo-secure-store`), plus fresh ephemeral keys per connection.

**Handshake (Noise-IK-like):**
```
ikm  = DH(e_phone, e_pc) ‖ DH(e_phone, S_pc) ‖ DH(s_phone, S_pc)
salt = one-time pairing code (pair mode) | empty (auth mode)
info = SHA-512("GlidePad v1" ‖ mode ‖ e_phone ‖ s_phone ‖ e_pc ‖ S_pc)
HKDF-SHA512 → k_phone→pc ‖ k_pc→phone ‖ k_confirm
MACs = HMAC-SHA512(k_confirm, "pc-confirm" | "phone-confirm")[:32]
```
- The phone checks the PC MAC, so a fake PC (wrong key, or one without the code) is refused.
- The PC checks the phone MAC, plus (auth mode) that the phone key is on its paired list.
- Forward secrecy comes from the ephemeral-ephemeral DH.

**Frames:** `base64url(counter[8] ‖ secretbox(json, nonce = 0[16] ‖ counter))`. Counters start at 1 per direction and must increase by exactly 1, so replay, reordering, injection and tampering all end the connection.

**Other protections:** a new phone needs a one-time code (5 min) **and** a `y` on the PC. Origin must match the host (403). Per-IP connection limit, at most 8 pending handshakes, 500 msg/s, 4 KB per message. Bound to the LAN IP only. No shell, file access or arbitrary input: only the message types above.

---

## 11. Error states

| Situation | UI |
|---|---|
| QR isn't a touchpad QR | "That's not a GlidePad code." |
| Can't connect | "Can't reach PC. Check the server is running and both devices are on the same WiFi." + help link (firewall, AP isolation) |
| Pairing code expired / used | "That pairing code has expired or was already used. On the PC, type p…" |
| Phone no longer paired | "This phone isn't paired with the PC anymore…" |
| Declined on the PC | "Pairing was declined on the PC." |
| PC key mismatch / tampering | "Security check failed…" (never connects or retries) |
| Connection lost | Status dot turns red, overlay "Reconnecting…" (pad stays visible) |
| Replaced by another phone | `"<name>" connected to this PC, so this phone was disconnected.` |

---

## 12. Performance targets

| Metric | Target |
|---|---|
| Touch → cursor latency (WiFi) | < 20 ms median |
| Move message rate | ≤ 120 / s |
| App JS frame drops on pad | 0 (gesture logic on the UI thread) |
| Server CPU while moving | < 2 % |
| Battery | < 8 % per hour of continuous use |

---

## 13. Open questions
- Gyro "air mouse" mode (like Remote Mouse / KDE Connect's laser pointer): Phase 3+ candidate using `expo-sensors`.
- Clipboard sync between phone and PC.
- Multi-monitor awareness (move the cursor to a specific screen).

---

## Sources
- [KDE Connect – App Store](https://apps.apple.com/app/id1580245991)
- [Remote Mouse – App Store](https://apps.apple.com/gb/app/remote-mouse/id385894596)
- [Remote Mouse & Keyboard alternatives – AlternativeTo](https://alternativeto.net/software/remote-mouse-and-keyboard)
- [Turn your old Android phone into a trackpad – SlashGear](https://www.slashgear.com/1137188/you-can-turn-your-old-android-phone-into-a-trackpad-for-your-pc-heres-how)
- [Expo SDK 58 changelog](https://expo.dev/changelog/sdk-58)
- [Expo SDK 57 changelog](https://expo.dev/changelog/sdk-57)
- [SendInput function – Microsoft Learn](https://msdn.microsoft.com/en-us/library/windows/desktop/ms646310(v=vs.85).aspx)
- [mouse_event (superseded) – Microsoft Learn](https://learn.microsoft.com/en-us/windows/desktop/api/winuser/nf-winuser-mouse_event)
- [MOUSEINPUT structure – Microsoft Learn](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-mouseinput)
