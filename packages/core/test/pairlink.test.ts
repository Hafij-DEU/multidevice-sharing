import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Engine, type EngineEvent } from '../src/engine.ts';
import { joinProof } from '../src/mesh/invite.ts';
import { PAIR_MAX_ATTEMPTS, PAIR_TTL_MS, PairBook, pairLinkUri, pairProof, parsePairLinkUri } from '../src/mesh/pairlink.ts';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);

describe('pair link URI', () => {
  it('round-trips, with an alias that needs escaping and an IPv6 address', () => {
    const book = new PairBook(() => 1_000_000);
    const link = book.create(A, 'Hafij’s PC & co', [{ host: '192.168.1.5', port: 53317 }, { host: 'fe80::1', port: 53317 }]);
    const back = parsePairLinkUri(pairLinkUri(link));
    expect(back.owner).toBe(A);
    expect(back.alias).toBe('Hafij’s PC & co');
    expect(back.lan).toEqual(link.lan);
    expect(back.secret.equals(link.secret)).toBe(true);
    expect(back.expiresAt).toBe(Math.floor(link.expiresAt / 1000) * 1000);
  });

  it('refuses join invites, bad order, bad ids, control characters and no address', () => {
    const ok = pairLinkUri(new PairBook().create(A, 'pc', [{ host: '10.0.0.2', port: 1 }]));
    expect(() => parsePairLinkUri(ok.replace('meshdrop://pair?', 'meshdrop://join?'))).toThrow(/scheme/);
    expect(() => parsePairLinkUri(ok.replace(/&n=pc/, '').replace('v=1&', 'v=1&n=pc&'))).toThrow(/parameter/);
    expect(() => parsePairLinkUri(ok.replace(A, 'zz'))).toThrow(/owner/);
    expect(() => parsePairLinkUri(ok.replace('n=pc', 'n=p%0Ac'))).toThrow(/alias/);
    expect(() => parsePairLinkUri(ok.replace(/&l=[^&]+/, ''))).toThrow(/no address/);
  });
});

describe('PairBook', () => {
  it('admits one phone (it may retry), refuses others, wrong proofs and old links', () => {
    let now = 0;
    const book = new PairBook(() => now);
    const link = book.create(A, 'pc', [{ host: '10.0.0.2', port: 1 }]);
    expect(book.consume(B, A, pairProof(link.secret, B, A))).toBe('ok');
    expect(book.consume(B, A, pairProof(link.secret, B, A))).toBe('ok');
    expect(book.consume(C, A, pairProof(link.secret, C, A))).toBe('used');
    expect(book.current()).toBeNull();

    const l2 = book.create(A, 'pc', [{ host: '10.0.0.2', port: 1 }]);
    // A mesh-invite proof with the same secret is not a pair proof (separate domains).
    expect(book.consume(B, A, joinProof(l2.secret, B, A))).toBe('bad-proof');
    expect(book.consume(B, C, pairProof(l2.secret, B, C))).toBe('unknown');
    for (let i = 1; i < PAIR_MAX_ATTEMPTS; i++) expect(book.consume(B, A, 'AAAA')).toBe('bad-proof');
    expect(book.consume(B, A, pairProof(l2.secret, B, A))).toBe('burned');

    const l3 = book.create(A, 'pc', [{ host: '10.0.0.2', port: 1 }]);
    now += PAIR_TTL_MS + 1;
    expect(book.consume(B, A, pairProof(l3.secret, B, A))).toBe('expired');
  });
});

const engines: Engine[] = [];
const homes: string[] = [];
afterEach(async () => {
  for (const e of engines.splice(0)) await e.stop().catch(() => {});
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

async function mk(alias: string) {
  const home = mkdtempSync(join(tmpdir(), 'md-pairlink-'));
  homes.push(home);
  let e: Engine | null = null;
  e = await Engine.create({
    home,
    inbox: join(home, 'inbox'),
    port: 0,
    alias,
    discovery: false,
    guest: { port: 0 },
    lanAddrs: () => [{ host: '127.0.0.1', port: e!.port }],
  });
  engines.push(e);
  const events: EngineEvent[] = [];
  e.on('event', (x: EngineEvent) => events.push(x));
  await e.start();
  return { e, events };
}

describe('pairing by link (two engines over TLS)', () => {
  it('a phone redeems the PC link: both trust each other, no mesh, the link is spent', async () => {
    const pc = await mk('pc');
    const phone = await mk('phone');
    const { uri } = pc.e.createPairLink();
    const t = await phone.e.pairByLink(uri);
    expect(t.deviceId).toBe(pc.e.identity.deviceId);
    expect(t.alias).toBe('pc');
    expect(phone.e.devices().find((d) => d.deviceId === pc.e.identity.deviceId)?.role).toBe('paired');
    expect(pc.e.devices().find((d) => d.deviceId === phone.e.identity.deviceId)).toMatchObject({ role: 'paired', alias: 'phone', trusted: true });
    expect(pc.events.some((x) => x.source === 'pair' && x.type === 'paired' && x.deviceId === phone.e.identity.deviceId)).toBe(true);
    expect(pc.e.members()).toEqual([]);

    const other = await mk('other');
    await expect(other.e.pairByLink(uri)).rejects.toThrow(/pair refused: used/);
    expect(pc.e.devices().some((d) => d.deviceId === other.e.identity.deviceId && d.trusted)).toBe(false);
  }, 30_000);

  it('a link with a wrong secret is refused and trusts nothing', async () => {
    const pc = await mk('pc');
    const phone = await mk('phone');
    const { uri } = pc.e.createPairLink();
    const forged = uri.replace(/s=[^&]+/, `s=${Buffer.alloc(16, 7).toString('base64url')}`);
    await expect(phone.e.pairByLink(forged)).rejects.toThrow(/pair refused: bad-proof/);
    expect(pc.e.devices().some((d) => d.trusted && d.deviceId === phone.e.identity.deviceId)).toBe(false);
    expect(phone.e.devices().some((d) => d.trusted && d.deviceId === pc.e.identity.deviceId)).toBe(false);
  }, 30_000);
});

describe('the shared vector (protocol/vectors/pair-v1.json, also read by PairLinkTest.java)', () => {
  it('parses and proves the same', async () => {
    const { readFileSync } = await import('node:fs');
    const v = JSON.parse(readFileSync(join(__dirname, '../../../protocol/vectors/pair-v1.json'), 'utf8')) as {
      uri: string;
      link: { secretHex: string; owner: string; alias: string; lan: string[]; expiresAt: number };
      phone: string;
      proof: string;
    };
    const p = parsePairLinkUri(v.uri);
    expect(p.secret.toString('hex')).toBe(v.link.secretHex);
    expect(p.owner).toBe(v.link.owner);
    expect(p.alias).toBe(v.link.alias);
    expect(p.expiresAt).toBe(v.link.expiresAt);
    expect(pairLinkUri(p)).toBe(v.uri);
    expect(pairProof(p.secret, v.phone, p.owner)).toBe(v.proof);
  });
});
