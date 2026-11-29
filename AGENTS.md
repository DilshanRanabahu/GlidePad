# AGENTS.md

Guide for AI coding agents working on this repo.

## Project

**GlidePad**: an Expo (React Native) app that turns an Android phone into a touchpad and keyboard for a Windows PC over WiFi. A standalone **Go** PC app (single `.exe`) receives input over a WebSocket and drives the mouse and keyboard with Win32 `SendInput` / `SetCursorPos`.

Read these before making changes:
- [features.md](features.md): feature list and phase checklist (the source of truth for scope)
- [design.md](design.md): UX, gesture state machine, acceleration, architecture, protocol, security
- [pc-app.md](pc-app.md): the Windows PC app: why Go, terminal mode, tray app, Win32 input mapping, build

If code and docs disagree, ask before changing either. When a design decision changes, update the matching doc in the same change.

## Stack

| Part | Tech |
|---|---|
| Phone app | Expo SDK 58, React Native (New Architecture), TypeScript |
| Gestures | `react-native-gesture-handler` v3 (`useManualGesture`, `runOnJS: true`) |
| App storage | `@react-native-async-storage/async-storage` |
| Orientation | `expo-screen-orientation` (applied app-wide in `app/lib/orientation.ts`) |
| PC app | Go (latest stable), single standalone `.exe` |
| PC app libs | `github.com/coder/websocket`, `github.com/mdp/qrterminal/v3`, `github.com/skip2/go-qrcode`, `fyne.io/systray`, `golang.org/x/sys/windows`, `golang.org/x/crypto` (secretbox) |
| Crypto (phone) | `tweetnacl` (pinned), `expo-crypto` (RNG), `expo-secure-store` (phone key) |
| Target OS | Windows 10/11 (PC app), Android (phone app via Expo Go) |

## Layout

```
touchpad/
├── app/                # Expo phone app (design.md §7.1)
├── server/             # Go PC app (pc-app.md §6)
│   ├── main.go
│   └── internal/       # network, store, secure, session, protocol, handlers, input (later: keys, status, tray)
├── protocol/fixtures/  # shared JSON samples + crypto.json test vectors
├── features.md
├── design.md
├── pc-app.md
└── AGENTS.md
```

**Protocol sync:** the phone app (TypeScript) and PC app (Go) can't share code. `app/lib/protocol.ts` and `server/internal/protocol` must describe the same messages, and both test suites load `protocol/fixtures/`. A protocol change updates the TS types, the Go structs and the fixtures in the same change.

## Commands

```bash
# PC app (Go)
cd server
go run .                 # terminal mode: prints the QR code
go test ./...
go vet ./...
gofmt -l .               # must print nothing
go build -ldflags "-s -w" -o GlidePad.exe .

# Phone app
cd app
npm install
npx expo start           # scan with Expo Go on the phone (same WiFi)
npm run typecheck        # app + tests (tests have their own tsconfig with Node types)
npm test
npx expo install --check # keep native deps aligned with SDK 58
```

Phone is also reachable over ADB (`adb devices`) for logs: `adb logcat *:S ReactNativeJS:V`.

**Expo APIs change every SDK.** Before using an Expo / React Native / Gesture Handler API, check the installed version's types in `node_modules` or the versioned docs (`https://docs.expo.dev/versions/v58.0.0/`). Don't rely on memory. (Example: Gesture Handler v3 replaced `Gesture.Manual()` with `useManualGesture()`.) TypeScript 6 doesn't auto-load `@types/*`, so add new ones to `types` in `app/tsconfig.json` (app code) or `app/__tests__/tsconfig.json` (tests only, e.g. `node`).

In PowerShell, don't write `go build -o $null ...`: `$null` becomes an empty argument and `-o` swallows the next one (this once created a folder named `...`). Use `-o NUL`.

The real-cursor test is opt-in: `$env:PT_REAL_INPUT=1; go test ./internal/input -run TestRealMove`.

## Hard rules

1. **Expo Go compatible only.** Use only packages that ship in Expo Go (install with `npx expo install`). No custom native modules, no `react-native-udp`, no config plugins that need a dev build. If a feature needs one, stop and ask.
2. **Gesture logic stays out of React state.** The recognizer in `app/gestures/recognizer.ts` is a pure function driven from refs in the touch callbacks (JS thread, see design.md §5). Never put per-touch data in `useState`: it would re-render the screen on every move.
3. **Batch movement.** Move/scroll deltas accumulate and are flushed once per frame. Never send one WebSocket message per touch event. Clicks and keys are sent immediately.
4. **Acceleration lives on the phone.** The PC app applies integer pixels plus sub-pixel remainder only. Don't add a second acceleration curve in Go.
5. **Win32 input via `SendInput` / `SetCursorPos` / `GetCursorPos`** through `golang.org/x/sys/windows` (`NewLazySystemDLL`). Never `mouse_event` / `keybd_event` (superseded). No cgo.
6. **`internal/input` is the only Win32 package.** Everything else depends on the `Input` interface, so it can be tested with a fake.
7. **Standalone `.exe`.** No runtime dependencies, no files next to the `.exe` (embed assets with `go:embed`). Keep third-party Go modules to the list above unless there is a clear reason. Ask before adding one.
8. **Security is not optional** (design.md §10, security-audit.md).
   - Every input message travels inside the encrypted channel (`internal/secure` / `app/lib/crypto.ts`). Never add a plaintext path, a "debug" bypass, or secrets in URLs.
   - Crypto changes must keep Go and TS identical: regenerate `protocol/fixtures/crypto.json` (`go test ./internal/secure -run TestVectors -update`) and make `app/__tests__/crypto.test.ts` pass. Bump the `GlidePad v1` label for incompatible changes.
   - New phones need the one-time code **and** the user's `y` on the PC. Never auto-approve.
   - Secret comparisons are constant-time (`subtle.ConstantTimeCompare`, `nacl.verify`). Randomness from `crypto/rand` / `expo-crypto`.
   - Only protocol message types are handled. Unknown types are dropped, never executed.
   - No shell execution, file access or arbitrary key sequences from the network beyond the defined messages.
   - The status page is localhost-only.
   - On disconnect, pause or quit, release every held mouse button and modifier key.
9. **Thresholds and defaults** come from design.md §5.1, §6 and §8. Put them in one constants file per side, not scattered magic numbers.
10. **No secrets or personal data** in code, docs or logs (no real PC names, IPs, keys or pairing codes in examples). Never log typed text. The repo is public.

## Code style

**Phone app (TypeScript)**
- `strict` mode. No `any` in protocol types.
- Functional React components and hooks. State via context + `useReducer`. No Redux.
- Styling uses tokens from `app/theme.ts` (design.md §4). No hard-coded colors in components.

**PC app (Go)**
- `gofmt` + `go vet` clean. Standard library first.
- Return errors with context (`fmt.Errorf("open user32: %w", err)`). No `panic` outside `main`.
- Win32 structs live next to their calls in `internal/input`, with a comment on size/layout (e.g. `INPUT` is 40 bytes on amd64).
- Concurrency: one goroutine reads the WebSocket. Input calls happen on that goroutine, in message order.

**Both**
- Small modules: one responsibility per file/package, matching the layouts in design.md §7 and pc-app.md §6.
- Comments explain *why*, not *what*.

## Testing & verification

- **Phone app** (Jest via `jest-expo`): gesture recognizer state transitions, acceleration math, protocol fixtures.
- **PC app** (`go test`): protocol validation against fixtures, handlers with a fake `Input`, key mapping, handshake/pairing/attack cases in `internal/session`, rate limit.
- The recognizer must be testable as a pure function: `(state, touchEvent, now) → (state, outputs)`.
- **Manual check** before calling an input feature done: run the PC app, connect from the phone, and confirm it on the real PC. Report what was tested and what wasn't.
- Typecheck/vet both sides before finishing.

## Workflow

- Work phase by phase in the order of `features.md` / `pc-app.md` §10. Don't start Phase 2 items while Phase 1 is incomplete unless asked.
- Tick the checkbox in the docs when an item is implemented **and** verified.
- Keep changes focused. Don't refactor unrelated code in a feature change.
- Don't commit or push unless asked.

## Gotchas

- **Windows Firewall** blocks the PC app on first run until it is allowed on Private networks.
- **SmartScreen** may warn about the unsigned `.exe`. That is expected for local builds.
- **AP isolation** on some routers/guest WiFi blocks phone→PC traffic. Test with the phone's hotspot if connections fail.
- **Elevated windows** (Task Manager, UAC prompts) ignore input from a non-admin process. That is expected, not a bug.
- **Single-tap delay**: the left click waits `DOUBLE_TAP_MS` for tap-and-drag. "Fast tap" mode removes it (design.md §5.2).
- **Multiple network adapters** (VPN, Hyper-V, WSL): choose the LAN IPv4 for the QR code, not a virtual adapter.
- **`go run .` builds to a new temp path each time**, so Windows Firewall asks again on every run. For phone testing, build `GlidePad.exe` once and run that.
- **Display scaling**: this PC runs at 125%. The PC app is per-monitor DPI aware (real pixels). Scripts like `System.Windows.Forms.Cursor.Position` in Windows PowerShell are not, so they see coordinates ÷ 1.25.
- **Testing on the phone over ADB**: `adb reverse tcp:8081 tcp:8081`, then `adb shell am start -a android.intent.action.VIEW -d exp://127.0.0.1:8081 host.exp.exponent`. `adb shell input tap/swipe` can drive one-finger gestures. Multi-finger gestures can't be automated on the test phone (SELinux blocks writes to `/dev/input`), so they need a human. Metro started with `CI=1` doesn't reload, so restart it without `CI` after code changes.
- **`-H=windowsgui` builds have no console**, so `fmt.Println` output disappears. Use the log file, or build without it / run with `--console` for debugging.
