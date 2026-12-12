import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { app } from 'electron';

/**
 * Android Desk on Android 12 and older phones.
 *
 * Android 13 (API 33) gave scrcpy's virtual displays their own display group and made them always
 * unlocked, so newer phones keep app windows running while the phone is off or locked. On Android
 * 12 and older the virtual display sleeps and PIN-locks together with the phone, and scrcpy's
 * `--stay-awake` only works while the phone charges. So while such a phone has a window open:
 * - wake it and dismiss the lock screen before each launch;
 * - hold its screen timeout at max and its lock delay at 30 min (its own values are saved in
 *   userData/awake-hold and put back when its last window closes or MeshDrop quits);
 * - every 2 s, if it fell asleep anyway (power button), wake it before the PIN locks and turn only
 *   its screen panel off again with a windowless scrcpy.
 */

const execAsync = promisify(execFile);

/** Highest API level whose virtual displays share the phone's own display group (Android 12L). */
export const LEGACY_VD_MAX_SDK = 32;

/** What is held while a legacy phone has a window open, with the value set. */
const HOLD: readonly (readonly [string, string, string])[] = [
  ['system', 'screen_off_timeout', '2147483647'],
  ['secure', 'lock_screen_lock_after_timeout', '1800000'],
];

export interface PanelOffEngine {
  bin: string;
  env: NodeJS.ProcessEnv;
}

interface Held {
  timer: NodeJS.Timeout;
  busy: boolean;
  panelOff: boolean;
  engine?: PanelOffEngine;
  helper?: ChildProcess;
}

const sdkCache = new Map<string, number | undefined>();
const held = new Map<string, Held>();

const holdDir = (): string => join(app.getPath('userData'), 'awake-hold');
const holdFile = (serial: string): string => join(holdDir(), `${serial.replace(/[^\w]/g, '_')}.json`);

async function sh(serial: string, args: string[], timeout = 5000): Promise<string> {
  const { stdout } = await execAsync('adb', ['-s', serial, 'shell', ...args], { timeout });
  return stdout.trim();
}

export async function isLegacyPhone(serial: string): Promise<boolean> {
  if (!sdkCache.has(serial)) {
    const sdk = Number(await sh(serial, ['getprop', 'ro.build.version.sdk']).catch(() => ''));
    sdkCache.set(serial, Number.isInteger(sdk) && sdk > 0 ? sdk : undefined);
  }
  const sdk = sdkCache.get(serial);
  return sdk !== undefined && sdk <= LEGACY_VD_MAX_SDK;
}

async function wake(serial: string): Promise<void> {
  await sh(serial, ['input', 'keyevent', 'KEYCODE_WAKEUP']).catch(() => undefined);
  await sh(serial, ['wm', 'dismiss-keyguard']).catch(() => undefined);
}

async function isAsleep(serial: string): Promise<boolean> {
  const out = await sh(serial, ['dumpsys', 'power'], 4000).catch(() => '');
  const state = /mWakefulness=(\w+)/.exec(out)?.[1];
  return state !== undefined && state !== 'Awake';
}

/** Saves the phone's own values once (a crash never loses them), then sets the held ones. */
async function holdSettings(serial: string): Promise<void> {
  const file = holdFile(serial);
  if (!existsSync(file)) {
    const saved: [string, string, string][] = [];
    for (const [ns, key] of HOLD) saved.push([ns, key, await sh(serial, ['settings', 'get', ns, key])]);
    mkdirSync(holdDir(), { recursive: true });
    writeFileSync(file, JSON.stringify({ serial, saved }));
  }
  for (const [ns, key, value] of HOLD) await sh(serial, ['settings', 'put', ns, key, value]);
}

async function restoreSettings(file: string): Promise<void> {
  const { serial, saved } = JSON.parse(readFileSync(file, 'utf8')) as { serial: string; saved: [string, string, string][] };
  for (const [ns, key, value] of saved) {
    if (!value || value === 'null') await sh(serial, ['settings', 'delete', ns, key]);
    else await sh(serial, ['settings', 'put', ns, key, value]);
  }
  rmSync(file, { force: true });
}

function stopHelper(entry: Held): void {
  try {
    entry.helper?.kill('SIGTERM');
  } catch {
    /* already gone */
  }
  entry.helper = undefined;
}

/** Turns only the phone's screen panel off; Android stays awake while the helper runs. */
function panelOff(serial: string, entry: Held): void {
  stopHelper(entry);
  if (!entry.engine) return;
  const child = spawn(entry.engine.bin, ['-s', serial, '--no-window', '--no-video', '--no-audio', '--turn-screen-off'], {
    stdio: 'ignore',
    env: entry.engine.env,
  });
  child.once('error', () => undefined);
  child.once('exit', () => {
    if (entry.helper === child) entry.helper = undefined;
  });
  entry.helper = child;
}

async function watch(serial: string): Promise<void> {
  const entry = held.get(serial);
  if (!entry || entry.busy) return;
  entry.busy = true;
  try {
    if (await isAsleep(serial)) {
      await wake(serial);
      if (held.get(serial) === entry && entry.panelOff) panelOff(serial, entry);
    }
  } finally {
    entry.busy = false;
  }
}

/** Before a desk window opens on `serial`. Does nothing on Android 13 and newer. */
export async function legacyBeforeLaunch(serial: string, stayAwake: boolean, screenOff: boolean, engine?: PanelOffEngine): Promise<void> {
  if (!(await isLegacyPhone(serial))) return;
  await wake(serial);
  const entry = held.get(serial);
  if (entry) {
    entry.panelOff = entry.panelOff || screenOff;
    entry.engine ??= engine;
    return;
  }
  if (!stayAwake) return;
  await holdSettings(serial);
  held.set(serial, {
    timer: setInterval(() => void watch(serial).catch(() => undefined), 2000),
    busy: false,
    panelOff: screenOff,
    engine,
  });
}

async function release(serial: string): Promise<void> {
  const entry = held.get(serial);
  if (entry) {
    clearInterval(entry.timer);
    stopHelper(entry);
    held.delete(serial);
  }
  const file = holdFile(serial);
  if (existsSync(file)) await restoreSettings(file);
}

/** After a desk window closed: put back the settings of phones with no window left. */
export async function legacyAfterClose(openSerials: Iterable<string>): Promise<void> {
  const open = new Set(openSerials);
  await Promise.allSettled([...held.keys()].filter((s) => !open.has(s)).map((s) => release(s)));
}

/** MeshDrop quits: put back every phone's settings, also ones left over from a crash. */
export async function legacyReleaseAll(): Promise<void> {
  await Promise.allSettled([...held.keys()].map((s) => release(s)));
  let files: string[] = [];
  try {
    files = readdirSync(holdDir()).filter((f) => f.endsWith('.json'));
  } catch {
    return;
  }
  await Promise.allSettled(files.map((f) => restoreSettings(join(holdDir(), f))));
}
