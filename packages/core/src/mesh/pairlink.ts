// QR pair links (protocol v1): pair a phone with this device directly, without a mesh.
//
// This device shows a short-lived link as a URI (inside the Connection page's one QR code):
//   meshdrop://pair?v=1&s=<secret b64url>&i=<this device id>&n=<alias>&l=<host:port>...&e=<expiry, epoch s>
// The phone pins this device by id (TLS), posts {deviceId, alias, cert, proof} to `POST /mesh/v1/pair`
// and, on 200, trusts this device in turn. The proof binds the secret to the phone and to this device:
//   proof = base64(HMAC-SHA256(secret, "meshdrop-pair-v1\0" + phoneId + "\0" + pcId))
// Its own domain, so a pair secret can never serve as a mesh invite secret or the other way round.
// Single use (a retry by the same phone is fine), at most PAIR_MAX_ATTEMPTS wrong proofs, PAIR_TTL_MS.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const PAIR_TTL_MS = 600_000;
export const PAIR_MAX_ATTEMPTS = 5;
const PAIR_DOMAIN = 'meshdrop-pair-v1';
const SECRET_BYTES = 16;
const PREFIX = 'meshdrop://pair?';

export interface PairLink {
  secret: Buffer;
  /** The device that made the link (the phone pins it). */
  owner: string;
  alias: string;
  lan: { host: string; port: number }[];
  expiresAt: number;
}

export class PairLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PairLinkError';
  }
}

const HEX64 = /^[0-9a-f]{64}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{22}$/;
const HOST_RE = /^[A-Za-z0-9.:_-]{1,253}$/;
const MAX_LAN = 8;
const MAX_ALIAS = 64;

const bad = (why: string): never => {
  throw new PairLinkError(`invalid pair link: ${why}`);
};

function parseAddr(s: string): { host: string; port: number } {
  const m = /^(?:\[([0-9A-Fa-f:.]+)\]|([^:[\]]+)):(\d{1,5})$/.exec(s);
  if (!m) return bad('lan address');
  const host = m[1] ?? m[2]!;
  const port = Number(m[3]);
  if (!HOST_RE.test(host) || port < 1 || port > 65535) return bad('lan address');
  return { host, port };
}

const fmtAddr = (a: { host: string; port: number }) => (a.host.includes(':') ? `[${a.host}]:${a.port}` : `${a.host}:${a.port}`);

export function pairLinkUri(p: PairLink): string {
  const parts = [
    'v=1',
    `s=${p.secret.toString('base64url')}`,
    `i=${p.owner}`,
    `n=${encodeURIComponent(p.alias.slice(0, MAX_ALIAS))}`,
    ...p.lan.map((a) => `l=${encodeURIComponent(fmtAddr(a))}`),
    `e=${Math.floor(p.expiresAt / 1000)}`,
  ];
  return `${PREFIX}${parts.join('&')}`;
}

export function parsePairLinkUri(s: string): PairLink {
  if (typeof s !== 'string' || s.length > 2048 || !s.startsWith(PREFIX)) return bad('scheme');
  const order = ['v', 's', 'i', 'n', 'l', 'e'];
  let last = -1;
  const one = new Map<string, string>();
  const lan: PairLink['lan'] = [];
  for (const kv of s.slice(PREFIX.length).split('&')) {
    const eq = kv.indexOf('=');
    if (eq <= 0) return bad('parameter');
    const k = kv.slice(0, eq);
    let v: string;
    try {
      v = decodeURIComponent(kv.slice(eq + 1));
    } catch {
      return bad('encoding');
    }
    const idx = order.indexOf(k);
    // Strictly increasing order; only l may repeat.
    if (idx < 0 || idx < last || (idx === last && k !== 'l')) return bad(`parameter ${k}`);
    last = idx;
    if (k === 'l') lan.push(parseAddr(v));
    else one.set(k, v);
  }
  for (const k of ['v', 's', 'i', 'n', 'e']) if (!one.has(k)) bad(`missing ${k}`);
  if (one.get('v') !== '1') bad('version');
  if (!SECRET_RE.test(one.get('s')!)) bad('secret');
  if (!HEX64.test(one.get('i')!)) bad('owner');
  const alias = one.get('n')!;
  if (alias.length === 0 || alias.length > MAX_ALIAS || /[\u0000-\u001f\u007f]/.test(alias)) bad('alias');
  if (!/^[0-9]{1,12}$/.test(one.get('e')!)) bad('expiry');
  if (lan.length === 0) bad('no address');
  if (lan.length > MAX_LAN) bad('too many addresses');
  return { secret: Buffer.from(one.get('s')!, 'base64url'), owner: one.get('i')!, alias, lan, expiresAt: Number(one.get('e')) * 1000 };
}

export function pairProof(secret: Buffer, phoneId: string, owner: string): string {
  return createHmac('sha256', secret).update(`${PAIR_DOMAIN}\0${phoneId}\0${owner}`).digest('base64');
}

export type PairConsumeResult = 'ok' | 'expired' | 'used' | 'bad-proof' | 'unknown' | 'burned';

/** The one live pair link of this device: a new one replaces it. */
export class PairBook {
  readonly #now: () => number;
  #cur: { link: PairLink; attempts: number; usedBy: string | null } | null = null;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  create(owner: string, alias: string, lan: PairLink['lan']): PairLink {
    const link: PairLink = { secret: randomBytes(SECRET_BYTES), owner, alias, lan: [...lan], expiresAt: this.#now() + PAIR_TTL_MS };
    this.#cur = { link, attempts: 0, usedBy: null };
    return link;
  }

  /** Ends the live link (the Connection page closed it). */
  clear(): void {
    this.#cur = null;
  }

  current(): PairLink | null {
    return this.#cur && !this.#cur.usedBy && this.#now() <= this.#cur.link.expiresAt ? this.#cur.link : null;
  }

  consume(phoneId: string, owner: string, proof: string): PairConsumeResult {
    const e = this.#cur;
    if (!e || e.link.owner !== owner) return 'unknown';
    // The same phone again (a retry after a lost answer) is fine; it still proves the secret.
    if (e.usedBy && e.usedBy !== phoneId) return 'used';
    if (e.attempts >= PAIR_MAX_ATTEMPTS) return 'burned';
    if (this.#now() > e.link.expiresAt) return 'expired';
    const want = Buffer.from(pairProof(e.link.secret, phoneId, owner), 'base64');
    const got = typeof proof === 'string' ? Buffer.from(proof, 'base64') : Buffer.alloc(0);
    if (got.length !== want.length || !timingSafeEqual(got, want)) {
      e.attempts++;
      return 'bad-proof';
    }
    e.usedBy = phoneId;
    return 'ok';
  }
}
