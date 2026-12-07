import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FS_READ, fsDownload, fsReply, fsUpload, type FsRoot, type FsSend } from '../src/main/fsshare.ts';

const tmps: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'md-fs-'));
  tmps.push(d);
  return d;
};
afterEach(() => {
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A "device" whose files live in `dir`, answering like the app route does. */
function device(dir: string, on = true): { roots: FsRoot[]; send: FsSend } {
  const roots = [{ name: 'Home', dir }];
  return { roots, send: async (_id, msg) => fsReply(on, roots, msg) };
}

describe('device files (fsshare)', () => {
  it('lists roots and folders', async () => {
    const d = tmp();
    mkdirSync(join(d, 'Docs'));
    writeFileSync(join(d, 'a.txt'), 'hello');
    const { roots } = device(d);
    expect((await fsReply(true, roots, { op: 'roots' })).body).toEqual({ roots: [{ name: 'Home', path: '/Home' }] });
    const l = (await fsReply(true, roots, { op: 'list', path: '/Home' })).body as { entries: { name: string; dir: boolean; size: number }[] };
    expect(l.entries.map((e) => [e.name, e.dir, e.size]).sort()).toEqual([
      ['Docs', true, 0],
      ['a.txt', false, 5],
    ]);
  });

  it('refuses paths that leave the root, links out of it, and the off switch', async () => {
    const d = tmp();
    const out = tmp();
    writeFileSync(join(out, 'secret'), 'x');
    symlinkSync(out, join(d, 'link'));
    const { roots } = device(d);
    expect((await fsReply(true, roots, { op: 'list', path: '/Home/../..' })).body).toEqual({ error: 'bad-path' });
    expect((await fsReply(true, roots, { op: 'read', path: '/Home/link/secret' })).status).toBe(403);
    expect((await fsReply(true, roots, { op: 'write', path: '/Home/link/new', data: '' })).status).toBe(403);
    expect((await fsReply(true, roots, { op: 'delete', path: '/Home' })).status).toBe(403);
    expect((await fsReply(true, roots, { op: 'list', path: '/Nope' })).status).toBe(404);
    expect(await fsReply(false, roots, { op: 'roots' })).toEqual({ status: 403, body: { error: 'off' } });
  });

  it('copies a big file both ways in pieces, never over an existing name', async () => {
    const remote = tmp();
    const local = tmp();
    const big = Buffer.alloc(FS_READ * 2 + 1234, 7);
    big[5] = 1;
    writeFileSync(join(remote, 'big.bin'), big);
    const { send } = device(remote);
    const got = await fsDownload(send, 'id', '/Home/big.bin', join(local, 'big.bin'));
    expect(readFileSync(got).equals(big)).toBe(true);

    writeFileSync(join(local, 'up.txt'), 'one');
    expect(await fsUpload(send, 'id', join(local, 'up.txt'), '/Home')).toBe('/Home/up.txt');
    writeFileSync(join(local, 'up.txt'), 'two');
    expect(await fsUpload(send, 'id', join(local, 'up.txt'), '/Home')).toBe('/Home/up (2).txt');
    expect(readFileSync(join(remote, 'up.txt'), 'utf8')).toBe('one');
    expect(readFileSync(join(remote, 'up (2).txt'), 'utf8')).toBe('two');
  });

  it('makes, renames and deletes', async () => {
    const d = tmp();
    const { roots } = device(d);
    expect((await fsReply(true, roots, { op: 'mkdir', path: '/Home/New' })).status).toBe(200);
    expect((await fsReply(true, roots, { op: 'mkdir', path: '/Home/New' })).status).toBe(409);
    expect((await fsReply(true, roots, { op: 'rename', path: '/Home/New', to: '/Home/Old' })).status).toBe(200);
    writeFileSync(join(d, 'Old', 'f'), 'x');
    expect((await fsReply(true, roots, { op: 'delete', path: '/Home/Old' })).status).toBe(200);
    expect((await fsReply(true, roots, { op: 'list', path: '/Home' })).body).toMatchObject({ entries: [] });
  });
});
