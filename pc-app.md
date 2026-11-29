# 🖥️ GlidePad – PC App

Companion to [features.md](features.md) and [design.md](design.md). This document covers the program that runs on the Windows PC.

---

## 1. What it does

The phone can't control Windows by itself. The PC app is the receiver:

```
[Phone app] ──WebSocket──► [PC app (Go .exe)] ──SendInput / SetCursorPos──► Windows mouse & keyboard
```

Responsibilities:
1. Show a **one-time pairing QR code** (address, PC public key, code) and ask the user to approve new phones.
2. Accept **one authenticated, encrypted phone** over WebSocket on the local network (design.md §10).
3. Validate every message and turn it into **mouse / keyboard input** via Win32.
4. Show **status**: connected device, latency, errors.
5. **Clean up** safely: release held buttons/keys when the phone disconnects.

It does nothing else: no file access, no shell commands, no internet access.

---

## 2. Why Go

The PC app is written in **Go** and ships as **one standalone `.exe`**:

- **No runtime to install.** Copy `GlidePad.exe` to any Windows PC and double-click it.
- **Small and fast.** ~8–10 MB, starts instantly, low RAM use.
- **Simple language** with good libraries for WebSocket, QR codes and tray icons.
- **Direct Win32 access** to `user32.dll` through `golang.org/x/sys/windows`, with no native addons.

| Option considered | Why not |
|---|---|
| Node.js + SEA | ~45 MB `.exe`, native `koffi` binary to bundle |
| Python + PyInstaller | Large, slow start, antivirus false positives |
| C# / .NET | Large self-contained build, NativeAOT doesn't fully support WinForms/WPF |
| Rust / C++ | Much harder to write for little benefit in an app this size |
| Electron | 100 MB+ |

Trade-off: the phone app is TypeScript and the PC app is Go, so they can't share code. The protocol is kept in sync with shared JSON fixtures (§5.4).

---

## 3. Two ways to run it

| | Terminal mode (Phase 1) | Tray app (Phase 3) |
|---|---|---|
| Start | `go run .` (dev) or `GlidePad.exe --console` | Double-click `GlidePad.exe` or auto-start with Windows |
| Requires | Go installed (dev only) | Nothing |
| QR code | Printed in the terminal | Shown on a local status page in the browser |
| Status | Log lines in the terminal | Tray icon color + status page |
| Stop | `Ctrl+C` | Tray menu → Quit |

The core (`session`, `input`, `protocol`) is the same in both modes. Only the "shell" around it changes.

---

## 4. Terminal mode (Phase 1)

### Output
```
 GlidePad v0.2.0
 ─────────────────────────────
 PC name : MY-DESKTOP
 Address : 192.168.1.20:8765
 Screen  : 1920 × 1080
 PC key  : A1B2-C3D4-E5F6

 Scan this with the GlidePad app to pair a phone:

   █▀▀▀▀▀█ ▄▀▄ █▀▀▀▀▀█
   █ ███ █ ▀█▀ █ ███ █
   ...

 This code works once and expires at 12:06.

 ❓ New phone wants to pair: Pixel 7 (192.168.1.34)
    Check the phone shows PC key A1B2-C3D4-E5F6.
    Allow it to control this PC? Type y (allow) or n (decline), then Enter (60 s): y
 [12:01:05] ✔ Paired new phone: Pixel 7 (192.168.1.34)
 [12:01:05] ✔ Connected: Pixel 7 (192.168.1.34)
```
After pairing, the screen is cleared (the QR disappears) and shows the paired phones. Type `p` + Enter to pair another phone. Only `y` approves and only `n` declines; anything else asks again.

### Command-line options
| Flag | Default | Meaning |
|---|---|---|
| `--port <n>` | `8765` | Port to listen on |
| `--host <ip>` | auto | Force a specific LAN IP (when there are several adapters) |
| `--pair` | off | Show a pairing QR at start even if phones are already paired |
| `--forget-phones` | off | Unpair all phones, then start pairing |
| `--console` | off | Run in terminal mode instead of tray mode (Phase 3 build) |
| `--verbose` | off | Log every message type (never the text content) |

---

## 5. Tray app (Phase 3)

### 5.1 Tray icon
| Icon | State |
|---|---|
| ⚪ Grey | Running, no phone connected |
| 🟢 Green | Phone connected |
| 🔴 Red | Error (port in use, no network) |

Hover tooltip: `GlidePad – Connected: Pixel 7 (9 ms)`.

### 5.2 Tray menu
```
GlidePad
───────────────────
Show QR code / status
Disconnect phone
New pairing code
───────────────────
☑ Start with Windows
☐ Pause input
───────────────────
Open logs folder
Quit
```
- **Pause input**: the phone stays connected but input is ignored (useful when someone else uses the PC).
- **New pairing code**: shows a new one-time pairing QR (same as typing `p` in terminal mode).

### 5.3 Status page
Served by the PC app at `http://localhost:8765/` and opened in the default browser. The HTML/CSS/JS files are embedded in the `.exe` with `go:embed`, so there are no extra files to ship. It is **only reachable from the PC itself** (requests not from `127.0.0.1` / `::1` get 404), because it displays the pairing code.

```
┌──────────────────────────────────────┐
│  GlidePad                ● Idle │
│                                      │
│   ┌──────────────┐                   │
│   │   QR CODE    │   1. Open the app │
│   │              │   2. Tap "Scan"   │
│   └──────────────┘   3. Point here   │
│                                      │
│   ws://192.168.1.20:8765             │
│   Manual code:  K7F2-9QXA            │
│                                      │
│   Connected device: —                │
│   [ New pairing code ]               │
└──────────────────────────────────────┘
```
- Uses the same colors as the phone app (design.md §4).
- Updates live (it listens on the same server for status events).
- Shows help when there's a problem (firewall, public network, AP isolation).

### 5.4 Protocol sync
- The message spec lives in [features.md](features.md#protocol) and [design.md](design.md) §9.
- `protocol/fixtures/` (repo root) holds JSON samples: valid messages and invalid ones that must be rejected.
- The Go tests (`internal/protocol`) and the app tests (`app/lib/protocol.ts`) both load these fixtures. A protocol change must update the fixtures, the Go types and the TS types together.

---

## 6. Architecture

```
server/
├── go.mod
├── main.go                 # flags, config, start HTTP + WebSocket, console vs tray
├── winres/                 # icon + version info (go-winres)
└── internal/
    ├── network/            # pick LAN IPv4, detect Public network profile
    ├── config/             # load/save config.json
    ├── session/            # auth, one active client, heartbeat, cleanup on disconnect
    ├── protocol/           # message structs + validation
    ├── handlers/           # message type → input action
    ├── input/              # Input interface + Win32 implementation (input_windows.go)
    ├── keys/               # key name → virtual-key code map
    ├── status/             # Phase 3: status page (go:embed) + live status events
    └── tray/               # Phase 3: tray icon + menu
```

- **One HTTP server** on the port serves the status page, and the **WebSocket upgrade** on the same port handles the phone (`ws://ip:8765/`, then the encrypted handshake).
- `internal/input` is the only package that talks to Win32. Handlers depend on an `Input` interface, so tests use a fake and run without touching the real mouse.

### Libraries
| Need | Library |
|---|---|
| WebSocket | `github.com/coder/websocket` |
| QR in terminal | `github.com/mdp/qrterminal/v3` |
| QR image (status page) | `github.com/skip2/go-qrcode` |
| Tray icon + menu | `fyne.io/systray` |
| Win32 | `golang.org/x/sys/windows` (+ `NewLazySystemDLL("user32.dll")`) |
| Icon / version info | `github.com/tc-hib/go-winres` |

Everything else (HTTP, JSON, crypto, flags, embed) is in the Go standard library.

### Message handling
```
raw text ──► json.Unmarshal ──► validate (type, fields, ranges, size)
         ──► rate limit ──► handler ──► input (Win32)
invalid / unknown ──► dropped (counted in verbose log)
```

### Input mapping (Win32)
| Message | Win32 call |
|---|---|
| `m` move | `GetCursorPos` + `SetCursorPos` (clamped to the virtual screen) |
| `c` click / `dc` double click | `SendInput` `MOUSEEVENTF_LEFTDOWN/UP` etc. |
| `d` button down/up | `SendInput` button down or up only |
| `s` scroll | `SendInput` `MOUSEEVENTF_WHEEL` / `MOUSEEVENTF_HWHEEL` |
| `k` key / shortcut | `SendInput` `KEYBDINPUT` with virtual-key codes (modifiers down → key → modifiers up) |
| `txt` text | `SendInput` `KEYEVENTF_UNICODE` per UTF-16 unit (works for any language, including Sinhala) |
| media keys | `VK_VOLUME_UP`, `VK_MEDIA_PLAY_PAUSE`, ... |

---

## 7. Data files

Folder: `%APPDATA%\GlidePad\` (`internal/store`; moved automatically from the old `PhoneTouchpad` folder). Written atomically, user-only permissions.

| File | Contents |
|---|---|
| `identity.json` | The PC's X25519 private key. **Secret**: anyone with it can impersonate this PC to paired phones. |
| `devices.json` | Paired phones: public key, name, added, last seen (max 32). Delete it, or run `--forget-phones`, to unpair all. |
| `config.json` *(planned)* | Port, host, start with Windows |

- Logs (planned) go to `%APPDATA%\GlidePad\logs\` (rotated, max 5 × 1 MB). Typed text is never logged.

---

## 8. Security

Full design in design.md §10, threat model in security-audit.md.
- **Encrypted channel**: X25519 handshake + secretbox frames with counters. The PC proves its key to the phone, and the phone proves its key (and the one-time code when pairing) to the PC.
- **Pairing**: one-time code valid 5 minutes, then approval with `y` on the PC. The QR is cleared after pairing. Only one approval prompt at a time (`busy`).
- **One client**: a newly connected phone replaces the old one, which gets `{ "t": "bye", "reason": "replaced", "by": "<name>" }`.
- **Admission**: Origin must match the host, 6 attempts per IP then 1 per 10 s, at most 8 pending handshakes, 10 s handshake timeout.
- **Allow-list**: only protocol message types are handled. Unknown types are dropped.
- **Limits**: max 500 messages/s, text ≤ 1,000 characters, payload ≤ 4 KB (WebSocket read limit).
- **Status page**: localhost-only.
- **Network**: warn (terminal) or show red tray icon (tray app) when the Windows network profile is **Public**.
- **Cleanup**: on disconnect, pause or quit, release all mouse buttons and modifier keys.

---

## 9. Build & install

```bash
cd server
go run .                                   # dev, terminal mode
go test ./...
go vet ./...

# Terminal build (Phase 1)
go build -ldflags "-s -w" -o GlidePad.exe .

# Tray build (Phase 3): no console window
go-winres make                             # embed icon + version info
go build -ldflags "-s -w -H=windowsgui" -o GlidePad.exe .
```

- Build target: `GOOS=windows GOARCH=amd64` (add `arm64` later for Windows on ARM).
- **Start with Windows**: add/remove a value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (no admin needed).
- Distribute as a `.zip` with the single `.exe`. A proper installer (Inno Setup) is optional.
- First run: Windows Firewall asks for permission. The status page explains to tick **Private networks** only.
- Unsigned `.exe` files may trigger Windows SmartScreen ("Windows protected your PC" → More info → Run anyway). Code signing is optional and later.

---

## 10. Checklist

### Phase 1 – Terminal mode
- [x] Project setup (`server/`, `go mod init`, folder layout)
- [x] LAN IP detection + `--host` / `--port` flags
- [x] Token generation + QR code in the terminal
- [x] WebSocket server, one active client
- [x] Win32 bindings: `SetCursorPos`, `GetCursorPos`, `SendInput` (mouse)
- [x] Handlers: move, click, double click, button down/up, scroll
- [x] Heartbeat (`ping` / `pong`) + cleanup on disconnect
- [x] Message validation + rate limit
- [x] `protocol/fixtures/` + Go tests for protocol validation and handlers (with a fake `Input`)

### Phase 2 – Keyboard & media
- [ ] `SendInput` keyboard: virtual keys + shortcuts with modifiers
- [ ] Unicode text typing (`KEYEVENTF_UNICODE`)
- [ ] Media keys
- [ ] Three-finger swipe shortcuts (`Win+Tab`, `Win+D`, `Alt+Tab`)
- [x] Encrypted channel, one-time pairing, approval prompt, paired-phone list (`--pair`, `--forget-phones`)

### Phase 3 – Tray app
- [ ] Status page (`go:embed`, localhost-only) with QR + live status
- [ ] Tray icon + menu (`fyne.io/systray`)
- [ ] Pause input, new pairing code, disconnect phone
- [ ] Start with Windows
- [ ] Log files with rotation
- [ ] Public network warning
- [ ] Icon + version info, `-H=windowsgui` build, `--console` flag

---

## 11. Known limitations

- **Elevated windows** (Task Manager, UAC prompts, apps run as admin) ignore input from a normal process. To control them, run the PC app as administrator. The secure desktop (UAC prompt, lock screen) can never be controlled.
- **Games** that read raw mouse input may not see `SetCursorPos` moves. A "Use system acceleration" setting switches moves to `SendInput` relative moves (design.md §6).
- **Windows only** for now. macOS/Linux would need another `internal/input` implementation (the `Input` interface makes this possible).
