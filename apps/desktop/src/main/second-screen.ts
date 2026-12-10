import { app } from 'electron';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { ExtendoOpts, SecondScreenDecision, SecondScreenStatus } from '../shared/api.ts';

type NativeModule = { dispatch(request: string): string };
type Reply<T> = { ok: true; value: T } | { ok: false; error: string };

const requireNative = createRequire(__filename);
let native: NativeModule | undefined;

function addon(): NativeModule {
  if (native) return native;
  const root = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'build');
  const path = join(root, 'second-screen', 'meshdrop_second_screen.node');
  if (process.platform !== 'linux' || !existsSync(path)) {
    throw new Error('The built-in second-screen engine is unavailable in this build.');
  }
  native = requireNative(path) as NativeModule;
  return native;
}

function request<T>(args: { op: string; [key: string]: unknown }): T {
  const result = JSON.parse(addon().dispatch(JSON.stringify(args))) as Reply<T>;
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export function secondScreenStatus(): SecondScreenStatus {
  if (!native) return { running: false };
  return request({ op: 'status' });
}

export function extendoMonitors(): string[] {
  try {
    return request({ op: 'monitors' });
  } catch {
    return [];
  }
}

export function extendoStart(home: string, options: ExtendoOpts): void {
  request({ op: 'start', home, options });
}

export function extendoStop(): void {
  if (native) request({ op: 'stop' });
}

export function extendoAction(action: 'toggle-mode' | 'disconnect'): void {
  request({ op: action });
}

export function secondScreenPair(id: string, decision: SecondScreenDecision): void {
  request({ op: 'pair', id, decision });
}
