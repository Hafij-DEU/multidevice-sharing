import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FsDav } from '../src/main/fsdav.ts';
import { FS_READ, fsReply } from '../src/main/fsshare.ts';

const tmps: string[] = [];
const daves: FsDav[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'md-dav-'));
  tmps.push(d);
  return d;
};
afterEach(() => {
  for (const d of daves.splice(0)) d.stop();
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function bridge(dir: string) {
  const roots = [{ name: 'Phone', dir }];
  const dav = new FsDav(async (_id, msg) => fsReply(true, roots, msg), () => [{ deviceId: 'a'.repeat(64), alias: 'Redmi Pad' }], tmp(), 0);
  daves.push(dav);
  const base = (await dav.start()).replace(/^dav:/, 'http:');
  return { base, dev: base + 'Redmi%20Pad/' };
}

describe('Device files WebDAV bridge', () => {
  it('lists devices, roots and folders with PROPFIND', async () => {
    const d = tmp();
    writeFileSync(join(d, 'a b.txt'), 'hello');
    const { base, dev } = await bridge(d);
    const top = await (await fetch(base, { method: 'PROPFIND', headers: { Depth: '1' } })).text();
    expect(top).toContain('<D:href>/');
    expect(top).toContain('Redmi%20Pad/</D:href>');
    const r = await fetch(dev + 'Phone/', { method: 'PROPFIND', headers: { Depth: '1' } });
    expect(r.status).toBe(207);
    const x = await r.text();
    expect(x).toContain('Phone/a%20b.txt</D:href>');
    expect(x).toContain('<D:getcontentlength>5</D:getcontentlength>');
    expect((await fetch(base.replace(/\/[0-9a-f]+\/$/, '/nope/'), { method: 'PROPFIND' })).status).toBe(404);
  });

  it('reads with ranges and writes, moves and deletes', async () => {
    const d = tmp();
    const big = Buffer.alloc(FS_READ + 5000, 3);
    big[FS_READ + 1] = 9;
    writeFileSync(join(d, 'big.bin'), big);
    const { dev } = await bridge(d);
    const all = Buffer.from(await (await fetch(dev + 'Phone/big.bin')).arrayBuffer());
    expect(all.equals(big)).toBe(true);
    const part = await fetch(dev + 'Phone/big.bin', { headers: { Range: `bytes=${FS_READ}-${FS_READ + 2}` } });
    expect(part.status).toBe(206);
    expect([...Buffer.from(await part.arrayBuffer())]).toEqual([3, 9, 3]);

    const up = Buffer.alloc(400_000, 1);
    up[399_999] = 2;
    expect((await fetch(dev + 'Phone/up.bin', { method: 'PUT', body: up })).status).toBe(201);
    expect(readFileSync(join(d, 'up.bin')).equals(up)).toBe(true);
    expect((await fetch(dev + 'Phone/New', { method: 'MKCOL' })).status).toBe(201);
    expect((await fetch(dev + 'Phone/up.bin', { method: 'MOVE', headers: { Destination: dev + 'Phone/New/moved.bin' } })).status).toBe(201);
    expect(existsSync(join(d, 'New', 'moved.bin'))).toBe(true);
    expect((await fetch(dev + 'Phone/New', { method: 'DELETE' })).status).toBe(204);
    expect(existsSync(join(d, 'New'))).toBe(false);
    expect((await fetch(dev + 'Phone', { method: 'DELETE' })).status).toBe(405);
  });
});
