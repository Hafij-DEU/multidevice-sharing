// Built-in standalone engines managed directly inside MeshDrop (no separate GUI windows):
//   - Android Desk & Mirroring: bundled scrcpy + scrcpy-server + adb (desktop, mirror, per-app windows)
//   - Extendo: bundled Rust `extendo --headless` (second monitor / mirror, zero separate window)
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { app } from 'electron';
import type { DeskLaunchOpts, DeskWindowView, EngineStatusView, ExtendoOpts, PhoneQuickState } from '../shared/api.ts';

const execAsync = promisify(execFile);
const WIN = process.platform === 'win32';

let extendoProc: ChildProcess | null = null;
let extendoLogs: string[] = [];

function findBundled(dirName: 'android-desk' | 'extendo', binName: string): { bin: string; dir?: string } | undefined {
  if (WIN) return undefined;
  const roots = [join(process.resourcesPath, 'engines', dirName), join(app.getAppPath(), 'build', 'engines', dirName)];
  for (const dir of roots) {
    const p = join(dir, binName);
    if (existsSync(p)) return { bin: p, dir };
  }
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const sys = [...dirs, '/usr/bin', '/usr/local/bin', `/usr/lib/${dirName}`].map((d) => join(d, binName)).find((p) => existsSync(p));
  return sys ? { bin: sys } : undefined;
}

function prettyPkg(pkg: string): string {
  const known: Record<string, string> = {
    'com.android.settings': 'Settings',
    'com.android.chrome': 'Chrome',
    'com.whatsapp': 'WhatsApp',
    'org.telegram.messenger': 'Telegram',
    'com.google.android.youtube': 'YouTube',
    'com.spotify.music': 'Spotify',
    'com.instagram.android': 'Instagram',
    'com.facebook.katana': 'Facebook',
    'com.google.android.gm': 'Gmail',
    'com.google.android.apps.maps': 'Maps',
    'com.google.android.apps.photos': 'Photos',
    'com.google.android.apps.docs': 'Google Drive',
    'com.google.android.calendar': 'Calendar',
    'com.google.android.deskclock': 'Clock',
    'com.google.android.calculator': 'Calculator',
    'com.google.android.apps.messaging': 'Messages',
    'com.android.vending': 'Play Store',
    'com.brave.browser': 'Brave',
    'org.mozilla.firefox': 'Firefox',
    'com.discord': 'Discord',
    'com.zhiliaoapp.musically': 'TikTok',
    'com.netflix.mediaclient': 'Netflix',
    'com.twitter.android': 'X',
    'com.reddit.frontpage': 'Reddit',
  };
  if (known[pkg]) return known[pkg]!;
  const parts = pkg.split('.').filter((p) => !['com', 'org', 'net', 'io', 'android', 'app', 'apps', 'google', 'mobile', 'client'].includes(p));
  const raw = parts[parts.length - 1] ?? pkg;
  return raw.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export interface DeskApp {
  pkg: string;
  label: string;
  system: boolean;
}

/** Android package names only (they reach adb and scrcpy as arguments). */
const PKG = /^[A-Za-z][\w]*(\.[A-Za-z_][\w]*)+$/;

function scrcpyEnv(dir?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (dir) {
    const server = join(dir, 'scrcpy-server');
    if (existsSync(server)) env.SCRCPY_SERVER_PATH = server;
  }
  return env;
}

/** `scrcpy --list-apps` lines: "* Label   pkg" (system) or "- Label   pkg" (user). */
export function parseListApps(out: string): DeskApp[] {
  const seen = new Set<string>();
  const list: DeskApp[] = [];
  for (const line of out.split('\n')) {
    const m = /^\s*([*-])\s+(.*?)\s+(\S+)\s*$/.exec(line);
    if (!m || !PKG.test(m[3]!) || seen.has(m[3]!)) continue;
    seen.add(m[3]!);
    list.push({ pkg: m[3]!, label: m[2]!.trim() || prettyPkg(m[3]!), system: m[1] === '*' });
  }
  return list.sort((a, b) => a.label.localeCompare(b.label));
}

/** The phone's launcher apps with their real names (scrcpy --list-apps), else package names from pm. */
export async function deskApps(serial: string): Promise<DeskApp[]> {
  const hit = findBundled('android-desk', 'scrcpy');
  if (hit) {
    try {
      const { stdout } = await execAsync(hit.bin, ['-s', serial, '--list-apps'], { timeout: 25_000, env: scrcpyEnv(hit.dir), maxBuffer: 4 * 1024 * 1024 });
      const list = parseListApps(stdout);
      if (list.length) return list;
    } catch {
      /* old scrcpy or no server: package names below */
    }
  }
  const { stdout } = await execAsync('adb', ['-s', serial, 'shell', 'pm', 'list', 'packages', '-3'], { timeout: 10_000 });
  const set = new Set<string>();
  for (const line of stdout.split('\n')) {
    const m = /^package:(\S+)/.exec(line.trim());
    if (m && PKG.test(m[1]!)) set.add(m[1]!);
  }
  return [...set].map((pkg) => ({ pkg, label: prettyPkg(pkg), system: false })).sort((a, b) => a.label.localeCompare(b.label));
}

/** Same cache as the Android Desk app, so icons fetched by either show in both. */
/** ~/.cache (XDG), where the Android Desk app keeps its icon cache too. */
const cacheRoot = (): string => process.env.XDG_CACHE_HOME || join(app.getPath('home'), '.cache');
const iconDir = (): string => join(cacheRoot(), 'android-desk', 'icons');
const DEX_REMOTE = '/data/local/tmp/android-desk-icons.dex';
const dexPushed = new Set<string>();

/** The icon dumper's stream: "ADICONS1", then (u16 name length, name, u32 png length, png)…, u16 0. */
export function parseIconStream(data: Buffer): [string, Buffer][] {
  let pos = data.indexOf('ADICONS1');
  if (pos < 0) return [];
  pos += 8;
  const out: [string, Buffer][] = [];
  while (pos + 2 <= data.length) {
    const n = data.readUInt16BE(pos);
    pos += 2;
    if (n === 0 || n > 512 || pos + n + 4 > data.length) break;
    const pkg = data.subarray(pos, pos + n).toString('utf8');
    pos += n;
    const len = data.readUInt32BE(pos);
    pos += 4;
    if (len === 0 || len > 262_144 || pos + len > data.length) break;
    const png = data.subarray(pos, pos + len);
    pos += len;
    if (PKG.test(pkg) && png.subarray(0, 4).toString('latin1') === '\x89PNG') out.push([pkg, Buffer.from(png)]);
  }
  return out;
}

/** App icons as data URLs: from the cache, and the missing ones from the phone (icon dumper over adb). */
export async function deskIcons(serial: string, pkgs: string[], fetchMissing = true): Promise<Record<string, string>> {
  const dir = iconDir();
  const result: Record<string, string> = {};
  const missing: string[] = [];
  for (const pkg of pkgs.filter((p) => PKG.test(p)).slice(0, 600)) {
    const file = join(dir, `${pkg}.png`);
    if (existsSync(file)) result[pkg] = `data:image/png;base64,${readFileSync(file).toString('base64')}`;
    else missing.push(pkg);
  }
  const dex = findBundled('android-desk', 'icon_dumper.dex')?.bin ?? [join(cacheRoot(), 'android-desk', 'icon_dumper.dex')].find((p) => existsSync(p));
  if (!fetchMissing || !missing.length || !dex) return result;
  if (!dexPushed.has(serial)) {
    await execAsync('adb', ['-s', serial, 'push', dex, DEX_REMOTE], { timeout: 20_000 });
    dexPushed.add(serial);
  }
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < missing.length; i += 40) {
    const batch = missing.slice(i, i + 40);
    const out = await new Promise<Buffer>((resolve) => {
      execFile('adb', ['-s', serial, 'exec-out', `CLASSPATH=${DEX_REMOTE} app_process / IconDumper ${batch.join(' ')}`], { encoding: 'buffer', timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }, (_e, stdout) => resolve(stdout ?? Buffer.alloc(0)));
    });
    for (const [pkg, png] of parseIconStream(out)) {
      writeFileSync(join(dir, `${pkg}.png`), png);
      result[pkg] = `data:image/png;base64,${png.toString('base64')}`;
    }
  }
  return result;
}

interface DeskProc {
  view: DeskWindowView;
  child: ChildProcess;
  opts: DeskLaunchOpts;
}
const desks = new Map<number, DeskProc>();
let nextDesk = 1;

/** One window's virtual display id, from scrcpy's log ("… on display 48…" / "New display: … (id=48)"). */
export function displayIdFrom(log: string): number | undefined {
  const m = /on display (\d+)/.exec(log) ?? /New display[^\n]*\(id=(\d+)\)/.exec(log) ?? /display id[:= ]+(\d+)/i.exec(log);
  return m ? Number(m[1]) : undefined;
}

/** "1280x800/180" turned portrait (taller than wide) or landscape; the dpi stays. */
export function orientSize(size: string, orient: 'portrait' | 'landscape'): string {
  const m = /^(\d{3,4})x(\d{3,4})(\/\d{2,3})?$/.exec(size);
  if (!m) return size;
  const [a, b] = [Number(m[1]), Number(m[2])];
  const [long, short] = [Math.max(a, b), Math.min(a, b)];
  return `${orient === 'portrait' ? `${short}x${long}` : `${long}x${short}`}${m[3] ?? ''}`;
}

/**
 * Launches a phone desktop, the phone's screen, one app in its own window, or an App Group window.
 * `replaces`: the window this one takes over from (deskOrient): its sound passes on, and the app is
 * moved over as it is instead of started afresh.
 */
export async function deskLaunch(opts: DeskLaunchOpts, replaces?: number): Promise<number> {
  const hit = findBundled('android-desk', 'scrcpy');
  if (!hit) throw new Error('Built-in mirroring engine (scrcpy) is not available.');
  if (!/^[\w.:[\]-]{1,80}$/.test(opts.serial)) throw new Error('Unknown phone.');
  if (opts.pkg !== undefined && !PKG.test(opts.pkg)) throw new Error('Unknown app.');
  const spec = (s: string | undefined, fallback: string): string => (s && /^\d{3,4}x\d{3,4}(\/\d{2,3})?$/.test(s) ? s : fallback);
  // only the first window of a phone takes its sound (Android captures audio once)
  const audio = !!opts.audio && ![...desks.entries()].some(([id, d]) => id !== replaces && d.view.serial === opts.serial && d.view.audio);
  const label = opts.label?.slice(0, 80) || (opts.pkg ? prettyPkg(opts.pkg) : '');
  const args: string[] = ['-s', opts.serial, '--shortcut-mod=lalt,lsuper'];
  let title: string;
  if (opts.mode === 'desktop') {
    const res = spec(opts.resolution && opts.resolution !== 'native' ? opts.resolution : undefined, '1920x1080');
    title = `Android Desk · Desktop (${opts.serial})`;
    args.push(`--new-display=${res.includes('/') ? res : `${res}/160`}`, '--no-vd-destroy-content');
  } else if ((opts.mode === 'app' || opts.mode === 'group') && opts.pkg) {
    const size = spec(opts.appSize, '1280x800/180');
    title = opts.mode === 'group' ? `Android Desk · App Group` : `Android Desk · ${label}`;
    // "+" restarts the app; moving it to a turned window keeps it as it is
    args.push(`--new-display=${size.includes('/') ? size : `${size}/160`}`, `--start-app=${replaces === undefined ? '+' : ''}${opts.pkg}`);
  } else {
    title = `Android Desk · Mirror (${opts.serial})`;
    if (opts.resolution && opts.resolution !== 'native') args.push(`--max-size=${Number(opts.resolution.split('x')[0]) || 1920}`);
    if (opts.turnScreenOff) args.push('--turn-screen-off');
  }
  args.push(`--window-title=${title}`);
  if (!audio) args.push('--no-audio');
  if (opts.stayAwake) args.push('--stay-awake');
  if (opts.fps) args.push(`--max-fps=${Math.min(120, Math.max(15, Math.round(opts.fps)))}`);
  if (opts.bitrate) args.push(`--video-bit-rate=${Math.min(60, Math.max(2, Math.round(opts.bitrate)))}M`);

  const id = nextDesk++;
  const view: DeskWindowView = {
    id,
    serial: opts.serial,
    kind: opts.mode === 'group' ? 'group' : opts.mode === 'app' && opts.pkg ? 'app' : opts.mode === 'desktop' ? 'desktop' : 'mirror',
    label: opts.mode === 'group' ? 'App Group' : label,
    audio,
    ...(opts.pkg ? { pkg: opts.pkg } : {}),
    ...(opts.mode === 'group' && opts.pkg ? { apps: [opts.pkg], active: opts.pkg } : {}),
  };
  if (view.kind === 'app') {
    const m = /^(\d+)x(\d+)/.exec(spec(opts.appSize, '1280x800/180'));
    view.orient = m && Number(m[1]) < Number(m[2]) ? 'portrait' : 'landscape';
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(hit.bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env: scrcpyEnv(hit.dir) });
    let log = '';
    const onData = (d: Buffer) => {
      if (log.length < 8000) log += d.toString('utf8');
      if (view.displayId === undefined) {
        const n = displayIdFrom(log);
        if (n !== undefined) view.displayId = n;
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };
    child.once('error', (e) => finish(e));
    child.once('spawn', () => {
      desks.set(id, { view, child, opts });
      const okTimer = setTimeout(() => finish(), 1200);
      child.once('exit', (code) => {
        clearTimeout(okTimer);
        desks.delete(id);
        if (!settled && code) {
          const msg = log.trim().split('\n').filter((l) => /ERROR|error/.test(l)).slice(-2).join(' ') || `scrcpy exited (${code})`;
          finish(new Error(msg));
        } else finish();
      });
    });
  });
  return id;
}

/** The launcher activity of an app ("pkg/.Activity"). */
async function launcherOf(serial: string, pkg: string): Promise<string> {
  const { stdout } = await execAsync('adb', ['-s', serial, 'shell', 'cmd', 'package', 'resolve-activity', '--brief', '-c', 'android.intent.category.LAUNCHER', pkg], { timeout: 6000 });
  const comp = stdout.trim().split('\n').pop()?.trim() ?? '';
  if (!/^[\w.]+\/[\w.$]+$/.test(comp)) throw new Error('That app has no window to open.');
  return comp;
}

/** App Group: opens an app (or brings it to the front) inside the group's window; starts the group when there is none. */
export async function deskGroupOpen(opts: DeskLaunchOpts & { pkg: string }): Promise<number> {
  if (!PKG.test(opts.pkg)) throw new Error('Unknown app.');
  const group = [...desks.values()].find((d) => d.view.kind === 'group' && d.view.serial === opts.serial);
  if (!group) return deskLaunch({ ...opts, mode: 'group' });
  for (let i = 0; group.view.displayId === undefined && i < 20; i++) await new Promise((r) => setTimeout(r, 150));
  if (group.view.displayId === undefined) throw new Error('The App Group window is still starting.');
  const comp = await launcherOf(opts.serial, opts.pkg);
  await execAsync('adb', ['-s', opts.serial, 'shell', 'am', 'start', '--display', String(group.view.displayId), '-f', '0x10200000', '-n', comp], { timeout: 8000 });
  const apps = group.view.apps ?? [];
  group.view.apps = apps.includes(opts.pkg) ? apps : [...apps, opts.pkg];
  group.view.active = opts.pkg;
  return group.view.id;
}

/** App Group: closes one app of the group (its task on the group's display). */
export async function deskGroupClose(id: number, pkg: string): Promise<void> {
  const g = desks.get(id);
  if (!g || !PKG.test(pkg)) return;
  g.view.apps = (g.view.apps ?? []).filter((p) => p !== pkg);
  if (!g.view.apps.length) return deskClose(id);
  await execAsync('adb', ['-s', g.view.serial, 'shell', 'am', 'force-stop', pkg], { timeout: 6000 }).catch(() => undefined);
  const next = g.view.apps[g.view.apps.length - 1]!;
  if (g.view.active === pkg) await deskGroupOpen({ serial: g.view.serial, mode: 'group', pkg: next }).catch(() => undefined);
}

/**
 * Turns an app window portrait or landscape. A virtual display keeps its size, so the app moves to a
 * new window of the turned size (Android carries the running app over, as it is) and the old one closes.
 */
export async function deskOrient(id: number, orient: 'portrait' | 'landscape'): Promise<number> {
  const d = desks.get(id);
  if (!d || d.view.kind !== 'app' || !d.opts.pkg) throw new Error('That window is closed.');
  if (d.view.orient === orient) return id;
  const appSize = orientSize(d.opts.appSize && /^\d{3,4}x\d{3,4}/.test(d.opts.appSize) ? d.opts.appSize : '1280x800/180', orient);
  const next = await deskLaunch({ ...d.opts, appSize, audio: d.opts.audio }, id);
  deskClose(id);
  return next;
}

export function deskWindows(): DeskWindowView[] {
  return [...desks.values()].map((d) => ({ ...d.view, ...(d.view.apps ? { apps: [...d.view.apps] } : {}) }));
}

export function deskClose(id: number): void {
  const d = desks.get(id);
  if (!d) return;
  try {
    d.child.kill('SIGTERM');
  } catch {
    /* already exited */
  }
  desks.delete(id);
}

export function deskStopAll(): void {
  for (const id of [...desks.keys()]) deskClose(id);
}

export async function deskKey(serial: string, keycode: number, displayId?: number): Promise<void> {
  const d = Number.isInteger(displayId) && displayId! >= 0 ? ['-d', String(displayId)] : [];
  await execAsync('adb', ['-s', serial, 'shell', 'input', ...d, 'keyevent', String(Math.trunc(keycode))], { timeout: 5000 });
}

/** One argument for the phone's shell (adb shell joins its arguments into one command line). */
export const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

function parseContentRows(out: string): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  for (const line of out.split('\n')) {
    if (!line.startsWith('Row:')) continue;
    const body = line.replace(/^Row:\s*\d+\s*/, '');
    const row: Record<string, string> = {};
    const parts = body.split(/,\s*(?=[a-zA-Z_]+=)/);
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx > 0) row[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
    if (Object.keys(row).length > 0) rows.push(row);
  }
  return rows;
}

/** Reads recent call log entries from an ADB-connected phone. */
export async function phoneCalls(serial: string): Promise<{ number: string; name?: string; date: number; type: number; duration: number }[]> {
  try {
    const { stdout } = await execAsync(
      'adb',
      ['-s', serial, 'shell', 'content', 'query', '--uri', 'content://call_log/calls', '--projection', 'number:name:date:type:duration', '--sort', "'date DESC'"],
      { timeout: 8000, maxBuffer: 2 * 1024 * 1024 },
    );
    return parseContentRows(stdout)
      .slice(0, 40)
      .map((r) => ({
        number: r.number ?? '',
        ...(r.name && r.name !== 'NULL' ? { name: r.name } : {}),
        date: Number(r.date) || 0,
        type: Number(r.type) || 0,
        duration: Number(r.duration) || 0,
      }))
      .filter((r) => r.number);
  } catch {
    return [];
  }
}

/** Places a phone call on an ADB-connected phone (falls back to dialer if CALL is restricted). */
export async function phoneDial(serial: string, number: string): Promise<void> {
  const clean = number.replace(/[^\d+*#]/g, '');
  if (!clean) throw new Error('Enter a phone number.');
  const uri = `tel:${encodeURIComponent(clean)}`;
  try {
    const { stderr } = await execAsync('adb', ['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.CALL', '-d', uri], { timeout: 6000 });
    if (/SecurityException|Permission Denial/i.test(stderr)) {
      await execAsync('adb', ['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.DIAL', '-d', uri], { timeout: 6000 });
    }
  } catch {
    await execAsync('adb', ['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.DIAL', '-d', uri], { timeout: 6000 });
  }
}

/** Reads recent SMS messages from an ADB-connected phone. */
export async function phoneSms(serial: string): Promise<{ address: string; body: string; date: number; type: number }[]> {
  try {
    const { stdout } = await execAsync(
      'adb',
      ['-s', serial, 'shell', 'content', 'query', '--uri', 'content://sms', '--projection', 'address:body:date:type', '--sort', "'date DESC'"],
      { timeout: 8000, maxBuffer: 4 * 1024 * 1024 },
    );
    return parseContentRows(stdout)
      .slice(0, 60)
      .map((r) => ({
        address: r.address ?? '',
        body: r.body ?? '',
        date: Number(r.date) || 0,
        type: Number(r.type) || 1,
      }))
      .filter((r) => r.address);
  } catch {
    return [];
  }
}

/** Opens the phone's SMS composer pre-filled with recipient and message text via ADB. */
export async function phoneSendSms(serial: string, address: string, body: string): Promise<void> {
  const clean = address.replace(/[^\d+*#]/g, '');
  if (!clean) throw new Error('Enter a phone number.');
  await execAsync(
    'adb',
    ['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.SENDTO', '-d', `smsto:${clean}`, '--es', 'sms_body', shellQuote(body)],
    { timeout: 6000 },
  );
}

/** Runs a quick phone setting action over ADB (Wi-Fi, Bluetooth, DND, ringer, brightness, volume, screen). */
export async function phoneQuickSetting(serial: string, action: string): Promise<void> {
  const map: Record<string, string[]> = {
    'wifi-on': ['svc', 'wifi', 'enable'],
    'wifi-off': ['svc', 'wifi', 'disable'],
    'bt-on': ['svc', 'bluetooth', 'enable'],
    'bt-off': ['svc', 'bluetooth', 'disable'],
    'dnd-on': ['cmd', 'notification', 'set_dnd', 'on'],
    'dnd-off': ['cmd', 'notification', 'set_dnd', 'off'],
    'ringer-normal': ['cmd', 'audio', 'set-ringer-mode', 'NORMAL'],
    'ringer-vibrate': ['cmd', 'audio', 'set-ringer-mode', 'VIBRATE'],
    'ringer-silent': ['cmd', 'audio', 'set-ringer-mode', 'SILENT'],
    'bright-low': ['settings', 'put', 'system', 'screen_brightness_mode', '0', ';', 'settings', 'put', 'system', 'screen_brightness', '40'],
    'bright-med': ['settings', 'put', 'system', 'screen_brightness_mode', '0', ';', 'settings', 'put', 'system', 'screen_brightness', '140'],
    'bright-high': ['settings', 'put', 'system', 'screen_brightness_mode', '0', ';', 'settings', 'put', 'system', 'screen_brightness', '245'],
    'bright-auto': ['settings', 'put', 'system', 'screen_brightness_mode', '1'],
    'vol-up': ['input', 'keyevent', '24'],
    'vol-down': ['input', 'keyevent', '25'],
    'vol-mute': ['input', 'keyevent', '164'],
    'power': ['input', 'keyevent', '26'],
    'shot': ['input', 'keyevent', '120'],
  };
  const level = /^bright:(\d{1,5})$/.exec(action);
  const cmd = level ? ['settings', 'put', 'system', 'screen_brightness_mode', '0', ';', 'settings', 'put', 'system', 'screen_brightness', String(Math.min(16383, Number(level[1])))] : map[action];
  if (!cmd) throw new Error(`Unknown quick setting: ${action}`);
  await execAsync('adb', ['-s', serial, 'shell', ...cmd], { timeout: 6000 });
}

/** The phone's quick settings now (Wi-Fi, Bluetooth, Do Not Disturb, ringer, brightness), for the switches. */
export async function phoneQuickState(serial: string): Promise<PhoneQuickState> {
  const { stdout } = await execAsync(
    'adb',
    ['-s', serial, 'shell', 'settings get global wifi_on; settings get global bluetooth_on; settings get global zen_mode; settings get global mode_ringer; settings get system screen_brightness; settings get system screen_brightness_mode; getprop gsm.sim.state'],
    { timeout: 6000 },
  );
  const [wifi, bt, zen, ringer, bright, auto, simState] = stdout.split('\n').map((l) => l.trim());
  const n = (x: string | undefined): number | undefined => (x && /^\d+$/.test(x) ? Number(x) : undefined);
  const ring = n(ringer);
  return {
    wifi: n(wifi) !== undefined ? n(wifi)! > 0 : undefined,
    bluetooth: n(bt) !== undefined ? n(bt)! > 0 : undefined,
    dnd: n(zen) !== undefined ? n(zen)! > 0 : undefined,
    ringer: ring === 0 ? 'silent' : ring === 1 ? 'vibrate' : ring === 2 ? 'normal' : undefined,
    brightness: n(bright),
    autoBrightness: n(auto) !== undefined ? n(auto) === 1 : undefined,
    // "LOADED,ABSENT" on a dual-SIM phone; empty on a Wi-Fi-only tablet.
    sim: /LOADED|READY/.test(simState ?? ''),
  };
}

/** Lists available display connectors for Extendo (`extendo --list`). */
export async function extendoMonitors(): Promise<string[]> {
  const hit = findBundled('extendo', 'extendo');
  if (!hit) return [];
  try {
    const { stdout } = await execAsync(hit.bin, ['--list'], { timeout: 5000 });
    return stdout
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('Usage'));
  } catch {
    return [];
  }
}

/** Starts Extendo in headless mode (no separate Extendo window ever opens). */
export async function extendoStart(opts: ExtendoOpts = {}): Promise<void> {
  extendoStop();
  const hit = findBundled('extendo', 'extendo');
  if (!hit) throw new Error('Built-in Extendo engine is not available.');
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (hit.dir) {
    const server = join(hit.dir, 'scrcpy-server');
    if (existsSync(server)) env.SCRCPY_SERVER_PATH = server;
  }
  const args = ['--headless'];
  if (opts.mode) args.push('--mode', opts.mode);
  if (opts.monitor) args.push('--monitor', opts.monitor);
  if (opts.fps) args.push('--fps', String(opts.fps));
  if (opts.bitrate) args.push('--bitrate', String(opts.bitrate));
  if (opts.scale) args.push('--scale', String(opts.scale));
  if (opts.usb === false) args.push('--no-usb');
  if (opts.wifi === false) args.push('--no-discovery');

  extendoLogs = [];
  const pushLog = (chunk: Buffer) => {
    for (const line of chunk.toString('utf8').split('\n')) {
      const s = line.trim();
      if (s) {
        extendoLogs.push(s);
        if (extendoLogs.length > 20) extendoLogs.shift();
      }
    }
  };

  await new Promise<void>((resolve, reject) => {
    const child = spawn(hit.bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
    child.stdout?.on('data', pushLog);
    child.stderr?.on('data', pushLog);
    child.once('error', reject);
    child.once('spawn', () => {
      extendoProc = child;
      child.once('exit', () => {
        if (extendoProc === child) extendoProc = null;
      });
      resolve();
    });
  });
}

export function extendoStop(): void {
  if (!extendoProc) return;
  try {
    extendoProc.kill('SIGTERM');
  } catch {
    /* already exited */
  }
  extendoProc = null;
}

export async function extendoAction(action: 'toggle-mode' | 'disconnect'): Promise<void> {
  const hit = findBundled('extendo', 'extendo');
  if (!hit) return;
  await execAsync(hit.bin, [action === 'toggle-mode' ? '--toggle-mode' : '--disconnect'], { timeout: 5000 }).catch(() => undefined);
}

export function engineStatus(): EngineStatusView {
  return {
    androidDesk: desks.size > 0,
    deskCount: desks.size,
    windows: deskWindows(),
    extendo: !!(extendoProc && extendoProc.exitCode === null && !extendoProc.killed),
    extendoLogs: [...extendoLogs],
  };
}

export function disposeEngines(): void {
  deskStopAll();
  extendoStop();
}
