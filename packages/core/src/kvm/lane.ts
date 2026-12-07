// Shared keyboard and mouse (KVM): the input lane, an encrypted UDP channel from the PC that drives
// to the device it drives. Idea after TwinDesk's tdv2 lane (GPL-3.0, github.com/inukaasith/twindesk):
// a pointer move never waits behind a file or a TLS handshake, and a lost move costs nothing because
// each MOVE carries the absolute position, not a delta.
//
// Packet: 'M' 'K' | ver | type | seq u64 BE | AES-256-GCM(body) | 16-byte tag. The 12-byte header is
// the additional data; the nonce is the direction byte, three zero bytes and seq. Each direction keeps
// its own seq and the receiver accepts only a seq above the last one it accepted (replay and
// reordering safe: moves are absolute and events are sent again until acknowledged).
// The key is fresh per session and travels inside the paired mTLS connection (`kvm-start`).
//
// Events (clicks, wheel, keys) are numbered from 1, sent with every unacknowledged one before them
// and applied by the receiver in order, exactly once; the receiver acknowledges the last one applied.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createSocket, type Socket } from 'node:dgram';

export const LANE_VERSION = 1;
export const T_MOVE = 1;
export const T_EVENTS = 2;
export const T_PING = 3;
export const T_BYE = 4;
export const T_ACK = 0x81;
export const T_INFO = 0x82;
export const T_PONG = 0x83;
/** Direction byte of the nonce: driver to driven, and back. */
export const DIR_DRIVE = 1;
export const DIR_BACK = 2;

const HEADER = 12;
const TAG = 16;
/** Events in one EVENTS packet at most (older unacknowledged ones go first). */
const MAX_EVENTS_PER_PACKET = 24;
/** An unacknowledged event is sent again this often. */
const RESEND_MS = 25;
/** The last move is sent again after these delays, so the pointer lands where it stopped. */
const MOVE_REPEAT_MS = [8, 24];
const PING_MS = 1000;
/** No packet from the other side for this long: the lane is dead (UDP blocked, device gone). */
const DEAD_MS = 3500;

export type KvmEvent =
  | { t: 'btn'; b: number; d: boolean; x: number; y: number }
  | { t: 'wheel'; dx: number; dy: number; x: number; y: number }
  | { t: 'key'; k: number; d: boolean; m: number }
  | { t: 'show'; on: boolean };

export interface LaneInfo {
  w: number;
  h: number;
  rot?: number;
  [k: string]: unknown;
}

export function seal(key: Buffer, dir: number, type: number, seq: bigint, body: Buffer): Buffer {
  const head = Buffer.alloc(HEADER);
  head[0] = 0x4d;
  head[1] = 0x4b;
  head[2] = LANE_VERSION;
  head[3] = type;
  head.writeBigUInt64BE(seq, 4);
  const nonce = Buffer.alloc(12);
  nonce[0] = dir;
  nonce.writeBigUInt64BE(seq, 4);
  const c = createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(head);
  const ct = Buffer.concat([c.update(body), c.final()]);
  return Buffer.concat([head, ct, c.getAuthTag()]);
}

/** The packet's type, seq and body, or null when it is not a lane packet or does not authenticate. */
export function open(key: Buffer, dir: number, pkt: Buffer): { type: number; seq: bigint; body: Buffer } | null {
  if (pkt.length < HEADER + TAG || pkt[0] !== 0x4d || pkt[1] !== 0x4b || pkt[2] !== LANE_VERSION) return null;
  const head = pkt.subarray(0, HEADER);
  const seq = head.readBigUInt64BE(4);
  const nonce = Buffer.alloc(12);
  nonce[0] = dir;
  nonce.writeBigUInt64BE(seq, 4);
  try {
    const d = createDecipheriv('aes-256-gcm', key, nonce);
    d.setAAD(head);
    d.setAuthTag(pkt.subarray(pkt.length - TAG));
    const body = Buffer.concat([d.update(pkt.subarray(HEADER, pkt.length - TAG)), d.final()]);
    return { type: pkt[3]!, seq, body };
  } catch {
    return null;
  }
}

export function moveBody(x: number, y: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeFloatBE(x, 0);
  b.writeFloatBE(y, 4);
  return b;
}

export interface LaneOptions {
  host: string;
  port: number;
  key: Buffer;
  /** The device told its screen (size, rotation) or other state. */
  onInfo?: (info: LaneInfo) => void;
  /** No answer for DEAD_MS: the caller falls back to app messages. */
  onDead?: () => void;
}

/** The driving side of a lane: send moves and events, hear acknowledgements and screen info. */
export class LaneDrive {
  readonly key: Buffer;
  #sock: Socket;
  #host: string;
  #port: number;
  #seq = 0n;
  #lastIn = 0n;
  #nextEvent = 1;
  #unacked: { n: number; e: KvmEvent }[] = [];
  #resend: NodeJS.Timeout | null = null;
  #moveTimers: NodeJS.Timeout[] = [];
  #ping: NodeJS.Timeout;
  #heard = Date.now();
  #closed = false;
  #opts: LaneOptions;
  /** A packet came back from the device at least once (the lane works both ways). */
  alive = false;

  constructor(opts: LaneOptions) {
    this.#opts = opts;
    this.key = opts.key;
    this.#host = opts.host;
    this.#port = opts.port;
    this.#sock = createSocket(opts.host.includes(':') ? 'udp6' : 'udp4');
    this.#sock.on('message', (m) => this.#onMessage(m));
    this.#sock.on('error', () => this.#die());
    this.#ping = setInterval(() => {
      if (Date.now() - this.#heard > DEAD_MS) this.#die();
      else this.#send(T_PING, Buffer.alloc(0));
    }, PING_MS);
    this.#send(T_PING, Buffer.alloc(0));
  }

  static newKey(): Buffer {
    return randomBytes(32);
  }

  /** The pointer is at (x, y) in the device's pixels. */
  move(x: number, y: number): void {
    if (this.#closed) return;
    const body = moveBody(x, y);
    for (const t of this.#moveTimers) clearTimeout(t);
    this.#send(T_MOVE, body);
    this.#moveTimers = MOVE_REPEAT_MS.map((ms) => setTimeout(() => this.#send(T_MOVE, body), ms));
  }

  /** Queues an event: sent now and again until acknowledged. */
  event(e: KvmEvent): void {
    if (this.#closed) return;
    this.#unacked.push({ n: this.#nextEvent++, e });
    this.#flush();
  }

  /** Events not acknowledged yet (handed to the fallback path when the lane dies). */
  pending(): KvmEvent[] {
    return this.#unacked.map((u) => u.e);
  }

  close(): void {
    if (this.#closed) return;
    this.#send(T_BYE, Buffer.alloc(0));
    this.#closed = true;
    this.#stopTimers();
    setTimeout(() => this.#sock.close(), 50);
  }

  #stopTimers(): void {
    clearInterval(this.#ping);
    if (this.#resend) clearTimeout(this.#resend);
    this.#resend = null;
    for (const t of this.#moveTimers) clearTimeout(t);
  }

  #die(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#stopTimers();
    try {
      this.#sock.close();
    } catch {
      /* closed already */
    }
    this.#opts.onDead?.();
  }

  #flush(): void {
    if (this.#closed || this.#unacked.length === 0) return;
    const batch = this.#unacked.slice(0, MAX_EVENTS_PER_PACKET);
    this.#send(T_EVENTS, Buffer.from(JSON.stringify({ n: batch[0]!.n, e: batch.map((u) => u.e) })));
    if (this.#resend) clearTimeout(this.#resend);
    this.#resend = setTimeout(() => {
      this.#resend = null;
      this.#flush();
    }, RESEND_MS);
  }

  #send(type: number, body: Buffer): void {
    if (this.#closed && type !== T_BYE) return;
    this.#seq += 1n;
    try {
      this.#sock.send(seal(this.key, DIR_DRIVE, type, this.#seq, body), this.#port, this.#host);
    } catch {
      /* socket closed */
    }
  }

  #onMessage(m: Buffer): void {
    const p = open(this.key, DIR_BACK, m);
    if (!p || p.seq <= this.#lastIn) return;
    this.#lastIn = p.seq;
    this.#heard = Date.now();
    this.alive = true;
    if (p.type === T_ACK && p.body.length >= 8) {
      const n = Number(p.body.readBigUInt64BE(0));
      this.#unacked = this.#unacked.filter((u) => u.n > n);
      if (this.#unacked.length === 0 && this.#resend) {
        clearTimeout(this.#resend);
        this.#resend = null;
      }
    } else if (p.type === T_INFO) {
      try {
        const info = JSON.parse(p.body.toString('utf8')) as LaneInfo;
        if (typeof info.w === 'number' && typeof info.h === 'number') this.#opts.onInfo?.(info);
      } catch {
        /* bad info */
      }
    }
  }
}
