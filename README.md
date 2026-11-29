<p align="center">
  <img src="docs/images/logo.png" width="128" alt="GlidePad logo" />
</p>

<h1 align="center">GlidePad</h1>

<p align="center"><b>Turn your Android phone into a laptop-style touchpad for your Windows PC, over WiFi.</b></p>

<p align="center">
  <img src="docs/images/touchpad.png" width="220" alt="Touchpad screen" />
  &nbsp;
  <img src="docs/images/pairing.png" width="220" alt="Pairing: approve on your PC" />
</p>
<p align="center">
  <img src="docs/images/landscape.png" width="680" alt="Landscape mode: a wide, laptop-like pad" />
</p>

## Features

- 🖱️ **Feels like a real touchpad**: smooth acceleration, tap to click, tap-and-drag
- ✌️ **Gestures**: two-finger scroll, two-finger tap = right click, three-finger tap = middle click
- 🔄 **Portrait or landscape**: landscape gives a wide pad, like a laptop
- 🔒 **Secure**: one-time QR pairing, approval on the PC, end-to-end encryption
- ⚡ **Tiny PC app**: a single ~7 MB `.exe`, nothing to install

## Quick start

**1. PC** (Windows, [Go](https://go.dev/dl/) 1.27+)

```powershell
cd server
go build -ldflags "-s -w" -o GlidePad.exe .
.\GlidePad.exe
```

Allow it on **Private networks** when Windows Firewall asks.

**2. Phone** ([Node.js](https://nodejs.org) on the PC, [Expo Go](https://expo.dev/go) on the phone, same WiFi)

```powershell
cd app
npm install
npx expo start
```

Open the Expo link in Expo Go.

**3. Pair:** tap **Scan QR code**, scan the QR in the PC window, check the PC key matches, then type `y` on the PC. Next time it reconnects with one tap.

## More

- [features.md](features.md): features and roadmap
- [design.md](design.md): how it works
- [security-audit.md](security-audit.md): security details

## License

[MIT](LICENSE)
