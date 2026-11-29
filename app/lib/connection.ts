// WebSocket client for the PC app: encrypted handshake (design.md §10),
// batching, heartbeat and reconnect (§9.3).
import { PING_INTERVAL_MS, PING_TIMEOUT_MS, RECONNECT_DELAYS_MS } from '../gestures/constants';
import { Channel, b64decode, b64encode, macEqual, phoneDerive, type KeyPair, type Mode } from './crypto';
import { deviceKeyPair, ephemeralKeyPair } from './identity';
import { connectUrl, type PcInfo } from './pairing';
import {
  MAX_MOVE_DELTA,
  MAX_SCROLL_DELTA,
  isValidClientMessage,
  parseHS2,
  parseServerMessage,
  type Button,
  type ClientMessage,
} from './protocol';

export type ConnStatus = 'idle' | 'connecting' | 'waiting' | 'connected' | 'reconnecting' | 'failed';

export type ConnEvent =
  | { type: 'status'; status: ConnStatus; error?: string }
  | { type: 'hello'; name: string }
  | { type: 'latency'; ms: number }
  | { type: 'paired'; pc: PcInfo };

/** Tries before giving up on a PC we never reached. */
const FIRST_CONNECT_ATTEMPTS = 3;

export const ERR_UNREACHABLE =
  "Can't reach PC. Check the PC app is running and both devices are on the same WiFi.";
export const ERR_SHUTDOWN = 'The PC app was closed.';
export const ERR_UNKNOWN_DEVICE =
  "This phone isn't paired with the PC anymore. On the PC, type p and press Enter, then scan the new QR code.";
export const ERR_PAIRING_CLOSED =
  'That pairing code has expired or was already used. On the PC, type p and press Enter for a new one.';
export const ERR_REJECTED = 'Pairing was declined on the PC.';
export const ERR_BUSY = 'The PC is busy approving another phone. Try again in a minute.';
export const ERR_BAD_PC =
  "Security check failed: this isn't the PC from the QR code (or the code is wrong). Not connecting.";
export const ERR_BAD_HANDSHAKE = 'Security check failed. Scan a fresh QR code from the PC.';
export const ERR_TAMPERED = 'The connection was tampered with and has been closed.';
export const errReplaced = (by?: string) =>
  by ? `"${by}" connected to this PC, so this phone was disconnected.` : 'Another device connected to this PC.';

const BYE_ERRORS: Record<string, string> = {
  shutdown: ERR_SHUTDOWN,
  unknown_device: ERR_UNKNOWN_DEVICE,
  pairing_closed: ERR_PAIRING_CLOSED,
  rejected: ERR_REJECTED,
  busy: ERR_BUSY,
  bad_handshake: ERR_BAD_HANDSHAKE,
};

const clamp = (v: number, lim: number) => Math.max(-lim, Math.min(lim, v));
const round2 = (v: number) => Math.round(v * 100) / 100;

type Phase = 'hs2' | 'session';

export class Connection {
  private ws: WebSocket | null = null;
  private pc: PcInfo | null = null;
  private attempt = 0;
  private everConnected = false;
  private lastRx = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private frame: number | null = null;
  private move = { dx: 0, dy: 0 };
  private scroll = { dx: 0, dy: 0 };
  // handshake / session state for the current socket
  private phase: Phase = 'hs2';
  private eph: KeyPair | null = null;
  private stat: KeyPair | null = null;
  private ch: Channel | null = null;
  private ready = false;

  constructor(
    private device: string,
    private emit: (e: ConnEvent) => void,
  ) {}

  connect(pc: PcInfo) {
    this.stop();
    this.pc = pc;
    this.attempt = 0;
    this.everConnected = false;
    void this.open('connecting');
  }

  disconnect() {
    this.stop();
    this.emit({ type: 'status', status: 'idle' });
  }

  // ---- input -------------------------------------------------------------

  /** Queues a pointer move; sent once per frame. */
  moveBy(dx: number, dy: number) {
    this.move.dx += dx;
    this.move.dy += dy;
    this.schedule();
  }

  /** Queues a scroll in notches; sent once per frame. */
  scrollBy(dx: number, dy: number) {
    this.scroll.dx += dx;
    this.scroll.dy += dy;
    this.schedule();
  }

  click(b: Button) {
    this.sendNow({ t: 'c', b });
  }

  doubleClick(b: Button) {
    this.sendNow({ t: 'dc', b });
  }

  button(b: Button, down: boolean) {
    this.sendNow({ t: 'd', b, down });
  }

  // ---- batching ------------------------------------------------------------

  private schedule() {
    if (this.frame === null) {
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        this.flush();
      });
    }
  }

  /** Sends queued movement. Called before clicks so order is preserved. */
  private flush() {
    const { move, scroll } = this;
    if (move.dx !== 0 || move.dy !== 0) {
      this.send({ t: 'm', dx: round2(clamp(move.dx, MAX_MOVE_DELTA)), dy: round2(clamp(move.dy, MAX_MOVE_DELTA)) });
      this.move = { dx: 0, dy: 0 };
    }
    if (scroll.dx !== 0 || scroll.dy !== 0) {
      this.send({
        t: 's',
        dx: round2(clamp(scroll.dx, MAX_SCROLL_DELTA)),
        dy: round2(clamp(scroll.dy, MAX_SCROLL_DELTA)),
      });
      this.scroll = { dx: 0, dy: 0 };
    }
  }

  private sendNow(m: ClientMessage) {
    this.flush();
    this.send(m);
  }

  /** Encrypts and sends. Nothing leaves the phone before the handshake is done. */
  private send(m: ClientMessage) {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || !this.ready || !this.ch) return;
    if (!isValidClientMessage(m)) {
      if (__DEV__) console.warn('[touchpad] invalid message not sent', m);
      return;
    }
    ws.send(this.ch.seal(JSON.stringify(m)));
  }

  // ---- connection & handshake --------------------------------------------

  private async open(status: ConnStatus) {
    const pc = this.pc;
    if (!pc) return;
    this.emit({ type: 'status', status });
    let stat: KeyPair;
    try {
      stat = await deviceKeyPair();
    } catch {
      this.fail('Could not access secure storage on this phone.');
      return;
    }
    if (this.pc !== pc) return; // cancelled meanwhile
    this.stat = stat;
    this.eph = ephemeralKeyPair();
    this.phase = 'hs2';
    this.ch = null;
    this.ready = false;

    const ws = new WebSocket(connectUrl(pc));
    this.ws = ws;
    const mode: Mode = pc.code ? 'pair' : 'auth';

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          t: 'hs1',
          v: 1,
          mode,
          e: b64encode(this.eph!.publicKey),
          s: b64encode(stat.publicKey),
          name: this.device.slice(0, 40),
        }),
      );
    };
    ws.onmessage = (e) => {
      if (ws !== this.ws || typeof e.data !== 'string') return;
      this.lastRx = Date.now();
      if (this.phase === 'hs2') this.onHandshake(ws, e.data, mode);
      else this.onFrame(e.data);
    };
    ws.onerror = () => {
      // onclose always follows; handled there.
    };
    ws.onclose = () => {
      if (ws !== this.ws) return;
      this.dropSocket();
      this.retry();
    };
  }

  private onHandshake(ws: WebSocket, data: string, mode: Mode) {
    const pc = this.pc!;
    const bye = parseServerMessage(data);
    if (bye?.t === 'bye') {
      this.fail(BYE_ERRORS[bye.reason] ?? ERR_BAD_HANDSHAKE);
      return;
    }
    const hs2 = parseHS2(data);
    if (!hs2) {
      this.fail(ERR_BAD_HANDSHAKE);
      return;
    }
    try {
      const keys = phoneDerive(
        mode,
        pc.code ? b64decode(pc.code) : null,
        this.stat!,
        this.eph!,
        b64decode(hs2.e),
        b64decode(pc.pcKey),
      );
      // The PC must prove it holds the key from the QR (and the code).
      if (!macEqual(b64decode(hs2.mac), keys.pcMac)) {
        this.fail(ERR_BAD_PC);
        return;
      }
      this.eph = null; // forget the ephemeral secret as soon as possible
      this.ch = Channel.phone(keys);
      this.phase = 'session';
      ws.send(JSON.stringify({ t: 'hs3', mac: b64encode(keys.phoneMac) }));
    } catch {
      this.fail(ERR_BAD_PC);
    }
  }

  private onFrame(data: string) {
    let plain: string;
    try {
      plain = this.ch!.open(data);
    } catch {
      // Before the first encrypted message, the PC may still refuse us with
      // a plaintext bye (e.g. our confirmation didn't match).
      const bye = !this.ready ? parseServerMessage(data) : null;
      this.fail(bye?.t === 'bye' ? (BYE_ERRORS[bye.reason] ?? ERR_BAD_HANDSHAKE) : ERR_TAMPERED);
      return;
    }
    const m = parseServerMessage(plain);
    if (!m) return;
    switch (m.t) {
      case 'wait':
        this.emit({ type: 'status', status: 'waiting' });
        break;
      case 'hello': {
        this.ready = true;
        this.everConnected = true;
        this.attempt = 0;
        if (this.pc?.code) {
          // Paired: the one-time code is spent; reconnect with our key.
          const { code: _spent, ...rest } = this.pc;
          this.pc = rest;
          this.emit({ type: 'paired', pc: rest });
        }
        this.emit({ type: 'hello', name: m.name });
        this.emit({ type: 'status', status: 'connected' });
        this.pingTimer = setInterval(() => this.heartbeat(), PING_INTERVAL_MS);
        this.ping();
        break;
      }
      case 'pong':
        this.emit({ type: 'latency', ms: Math.max(0, Date.now() - m.ts) });
        break;
      case 'bye':
        this.fail(m.reason === 'replaced' ? errReplaced(m.by) : (BYE_ERRORS[m.reason] ?? ERR_SHUTDOWN));
        break;
    }
  }

  private ping() {
    this.send({ t: 'ping', ts: Date.now() });
  }

  private heartbeat() {
    if (Date.now() - this.lastRx > PING_TIMEOUT_MS) {
      // Half-open connection (WiFi dropped). Don't wait for the OS to notice.
      this.dropSocket();
      this.retry();
      return;
    }
    this.ping();
  }

  private retry() {
    if (!this.pc) return;
    if (!this.everConnected && this.attempt >= FIRST_CONNECT_ATTEMPTS - 1) {
      this.fail(ERR_UNREACHABLE);
      return;
    }
    const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)];
    this.attempt++;
    this.emit({ type: 'status', status: this.everConnected ? 'reconnecting' : 'connecting' });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.open(this.everConnected ? 'reconnecting' : 'connecting');
    }, delay);
  }

  private fail(error: string) {
    this.stop();
    this.emit({ type: 'status', status: 'failed', error });
  }

  private dropSocket() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.move = { dx: 0, dy: 0 };
    this.scroll = { dx: 0, dy: 0 };
    this.ch = null;
    this.eph = null;
    this.ready = false;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      try {
        ws.close();
      } catch {
        // already closed
      }
    }
  }

  private stop() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.dropSocket();
    this.pc = null;
  }
}
