// Loopback speed check (not part of CI): FX_BENCH=1 vitest run test/transfer-speed.test.ts
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sendTo } from '../src/transfer/send.ts';
import { cleanupEngines, makeEngines, tmpDir, type Engine } from './engines.ts';

afterEach(() => cleanupEngines());
const run = process.env.FX_BENCH ? describe : describe.skip;
const BIG = Number(process.env.FX_BIG_MB ?? 512) * 1024 * 1024;
const SMALL_N = Number(process.env.FX_SMALL_N ?? 2000);

run('transfer speed (loopback)', () => {
  it('one big file', async () => {
    const [a, b] = (await makeEngines(2)) as [Engine, Engine];
    const file = join(tmpDir(), 'big.bin');
    const buf = randomBytes(16 * 1024 * 1024);
    for (let off = 0; off < BIG; off += buf.length) writeFileSync(file, buf, { flag: off ? 'a' : 'w' });
    const t = performance.now();
    const r = await sendTo(a.id, b.target(), [{ kind: 'file', srcPath: file }]);
    const s = (performance.now() - t) / 1000;
    expect(r.status).toBe('done');
    console.log(`BENCH big ${BIG / 1048576} MB: ${s.toFixed(2)} s, ${(BIG / 1048576 / s).toFixed(1)} MB/s`);
  }, 600_000);

  it('many small files', async () => {
    const [a, b] = (await makeEngines(2)) as [Engine, Engine];
    const dir = join(tmpDir(), 'small');
    mkdirSync(dir);
    for (let i = 0; i < SMALL_N; i++) writeFileSync(join(dir, `f${i}.txt`), randomBytes(2000 + (i % 50) * 400));
    const t = performance.now();
    const r = await sendTo(a.id, b.target(), [{ kind: 'dir', srcPath: dir }]);
    const s = (performance.now() - t) / 1000;
    expect(r.status).toBe('done');
    console.log(`BENCH small ${SMALL_N} files: ${s.toFixed(2)} s, ${(SMALL_N / s).toFixed(0)} files/s`);
  }, 600_000);
});
