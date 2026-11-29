# 📱 GlidePad – Features & Plan

An app that turns your phone into a touchpad for your PC over WiFi.

## Architecture

```
[Phone: Expo Go app]  ──WebSocket (WiFi)──►  [PC app (Go .exe)]  ──SendInput──►  Windows mouse/keyboard
```

- **App**: React Native + Expo (TypeScript), running in Expo Go.
- **PC app**: written in **Go**, compiled to a single standalone `.exe` (~8–10 MB, no runtime to install). Calls `SendInput` / `SetCursorPos` from `user32.dll` directly. See [pc-app.md](pc-app.md).
- **Connection**: The first time, the PC app shows a one-time pairing QR (PC key + code). Scan it, check the PC key, and type `y` on the PC. After that the phone reconnects by itself over an encrypted channel (design.md §10).

---

## Phase 1: Core touchpad (MVP)

### Gestures
| Gesture | Action |
|---|---|
| Move one finger | Move the pointer |
| One-finger tap | Left click |
| Two-finger tap | Right click |
| Three-finger tap | Middle click |
| Move two fingers | Scroll (vertical + horizontal) |
| Double-tap, hold, then move | Drag & drop |

### Checklist
- [x] Server: WebSocket server, pairing QR code
- [x] Server: mouse move / click / scroll (`SendInput`)
- [x] App: Connect screen (QR scan with `expo-camera`)
- [x] App: Touchpad screen with move and tap
- [x] Pointer acceleration (precise when moving slowly, covers more distance when moving fast)
- [ ] Right click, middle click, scroll, drag (right click, scroll, drag verified on phone; middle click not yet)
- [x] Left/right click buttons at the bottom of the screen
- [x] Settings: sensitivity, scroll speed, natural scrolling on/off
- [x] Save settings (`AsyncStorage`)
- [x] **Rotate / landscape mode**: ⟲ button in the top bar flips portrait ↔ landscape (works even with the phone's auto-rotate off). Settings → Orientation: Auto / Portrait / Landscape. Wider pad and slimmer buttons in landscape.

---

## Phase 2: Extra controls

- [ ] **Keyboard mode**: Text typed on the phone keyboard is typed on the PC. Includes Enter, Backspace, Esc, Tab and arrow keys.
- [ ] **Three-finger swipes**
  - Up: Task View (`Win+Tab`)
  - Down: Show Desktop (`Win+D`)
  - Left / Right: `Alt+Tab`
- [ ] **Pinch zoom**: `Ctrl` + scroll
- [ ] **Media panel**: Volume +/−, mute, play/pause, next/prev
- [ ] **Haptic feedback** (`expo-haptics`): a short vibration on click
- [ ] **Keep awake** (`expo-keep-awake`): the screen stays on while the app is in use

---

## Phase 3: Polish

- [ ] **Presentation mode**: next/prev slide buttons, `F5`, `Esc`
- [ ] **Custom shortcuts panel**: create your own shortcut buttons (`Ctrl+C`, `Ctrl+V`, `Win+D`, ...)
- [ ] Remember the last connected PC and **auto-reconnect**
- [ ] Connect by typing the IP address manually
- [ ] Show connection status and latency (ping in ms)
- [ ] Dark theme
- [ ] PC app as a system tray app (single Go `.exe`), with an option to run on Windows startup

---

## Protocol

Small JSON messages:

| Message | Meaning |
|---|---|
| `{ "t": "m", "dx": 3.2, "dy": -1.5 }` | Mouse move |
| `{ "t": "c", "b": "l" }` | Click (`l` / `r` / `m`) |
| `{ "t": "d", "b": "l", "down": true }` | Button down/up (for dragging) |
| `{ "t": "s", "dx": 0, "dy": -2 }` | Scroll |
| `{ "t": "k", "key": "enter", "mods": ["ctrl"] }` | Key / shortcut |
| `{ "t": "txt", "s": "hello" }` | Type text |
| `{ "t": "ping", "ts": 123 }` | Heartbeat / latency |

- Move events are batched and sent at most once per frame (~60–120Hz).
- The server accumulates sub-pixel movement, so slow movements stay smooth.

---

## Security

- [x] **End-to-end encryption**: X25519 handshake + XSalsa20-Poly1305 frames with replay protection (design.md §10)
- [x] **One-time pairing**: the QR code works once, for 5 minutes. Type `p` + Enter on the PC for a new one
- [x] **Approval on the PC**: a new phone needs `y` on the PC; paired phones are remembered (`%APPDATA%\GlidePad`)
- [x] Origin check, per-IP rate limit, private-network QR codes only, phone key in secure storage
- [ ] Refuse to run on a **Public** network profile unless `--allow-public` (security-audit.md M1)
- The server only listens on the local network (LAN). Messages above are sent **inside** the encrypted channel.

---

## Folder structure

```
touchpad/
├── app/                # Expo app
│   ├── App.tsx
│   ├── screens/        # Connect, Touchpad, Keyboard, Settings
│   ├── gestures/       # gesture logic
│   └── lib/socket.ts   # WebSocket client + reconnect
├── server/             # PC app (Go)
│   ├── main.go         # flags, config, start
│   └── internal/       # session, protocol, input (Win32), status, tray ...
└── protocol/fixtures/  # shared JSON samples tested by both app and server
```

## Libraries

- **App**: `react-native-gesture-handler`, `react-native-reanimated`, `expo-camera`, `expo-haptics`, `expo-keep-awake`, `expo-screen-orientation`, `@react-native-async-storage/async-storage` (all supported in Expo Go)
- **PC app (Go)**: `github.com/coder/websocket`, `github.com/mdp/qrterminal/v3`, `github.com/skip2/go-qrcode`, `fyne.io/systray`, `golang.org/x/sys/windows`

---

## Notes

- **Windows Firewall**: Allow the server on "Private networks" the first time it runs.
- **Router AP isolation**: Some routers (especially guest WiFi) block devices from talking to each other. If that happens, test using your phone's hotspot.
- **Admin windows**: To control windows running as admin (like Task Manager), the server must also run as admin.
- **Expo Go**: During development, the phone and PC must be on the same WiFi network.
