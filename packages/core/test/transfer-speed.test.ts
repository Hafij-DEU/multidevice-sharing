// Loopback speed check (not part of CI): FX_BENCH=1 vitest run test/transfer-speed.test.ts
// FX_DELAY_MS=5 adds that much delay each way (like Wi-Fi); FX_CONC sets requests in flight.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sendTo, type SendOptions, type Target } from '../src/transfer/send.ts';
import { cleanupEngines, makeEngines, tmpDir, type Engine } from './engines.ts';

afterEach(() => cleanupEngines());
const run = process.env.FX_BENCH ? describe : describe.skip;
const BIG = Number(process.env.FX_BIG_MB ?? 512) * 1024 * 1024;
const SMALL_N = Number(process.env.FX_SMALL_N ?? 2000);
const DELAY_MS = Number(process.env.FX_DELAY_MS ?? 0);
const opts: SendOptions = process.env.FX_CONC ? { concurrency: Number(process.env.FX_CONC) } : {};

/** The target, through a local proxy that delays every piece of data DELAY_MS each way. */
async function slowed(t: Target): Promise<Target> {
  if (!DELAY_MS) return t;
  const relay = (a: Socket, b: Socket) => {
    a.on('data', (d) => setTimeout(() => b.write(d), DELAY_MS));
    a.on('end', () => setTimeout(() => b.end(), DELAY_MS));
    a.on('error', () => b.destroy());
  };
  const srv = createServer((c) => {
    const u = connect(t.port!, t.host ?? '127.0.0.1');
    relay(c, u);
    relay(u, c);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  srv.unref();
  return { ...t, host: '127.0.0.1', port: (srv.address() as { port: number }).port };
}

run('transfer speed (loopback)', () => {
  it('one big file', async () => {
    const [a, b] = (await makeEngines(2)) as [Engine, Engine];
    const file = join(tmpDir(), 'big.bin');
    const buf = randomBytes(16 * 1024 * 1024);
    for (let off = 0; off < BIG; off += buf.length) writeFileSync(file, buf, { flag: off ? 'a' : 'w' });
    const t = performance.now();
    const r = await sendTo(a.id, await slowed(b.target()), [{ kind: 'file', srcPath: file }], opts);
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
    const r = await sendTo(a.id, await slowed(b.target()), [{ kind: 'dir', srcPath: dir }], opts);
    const s = (performance.now() - t) / 1000;
    expect(r.status).toBe('done');
    console.log(`BENCH small ${SMALL_N} files: ${s.toFixed(2)} s, ${(SMALL_N / s).toFixed(0)} files/s`);
  }, 600_000);
});
