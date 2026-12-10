import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AppState } from '../src/shared/api.ts';
import { DebuggingPrompts } from '../src/main/debugging-prompts.ts';

it('prompts only the disconnected Wi-Fi phone once at discovery and once when a feature needs it', async () => {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), 'meshdrop-debugging-prompts-'));
  const file = join(dir, 'prompts.json');
  const send = vi.fn(async (_id: string, _reason: string) => undefined);
  const state = {
    devices: [
      { deviceId: 'tablet', trusted: true, reach: 'lan', deviceType: 'tablet', host: '192.0.2.1' },
      { deviceId: 'tecno', trusted: true, reach: 'lan', deviceType: 'mobile', host: '192.0.2.2' },
      { deviceId: 'off-lan', trusted: true, reach: 'hub', deviceType: 'mobile' },
    ],
    settings: { kvm: { targets: [] } },
    kvm: { adb: [{ serial: '192.0.2.1:40000', state: 'device' }] },
  } as unknown as AppState;
  let prompts = new DebuggingPrompts(file, send);
  try {
    prompts.start(state);
    await vi.advanceTimersByTimeAsync(3500);
    expect(send.mock.calls).toEqual([['tecno', 'detected']]);
    prompts.request('keyboard');
    prompts.request('desk');
    prompts.request('mirror');
    expect(send.mock.calls).toEqual([['tecno', 'detected'], ['tecno', 'feature']]);

    prompts.stop();
    prompts = new DebuggingPrompts(file, send);
    prompts.start(state);
    prompts.request('desk');
    await vi.advanceTimersByTimeAsync(3500);
    expect(send).toHaveBeenCalledTimes(2);

    state.kvm!.adb.push({ serial: '192.0.2.2:40000', state: 'device' });
    prompts.observe(state);
    state.kvm!.adb.pop();
    prompts.observe(state);
    await vi.advanceTimersByTimeAsync(3500);
    expect(send.mock.calls.at(-1)).toEqual(['tecno', 'detected']);
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    prompts.stop();
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  }
});
