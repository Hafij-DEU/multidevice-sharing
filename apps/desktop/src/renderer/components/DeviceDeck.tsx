import { notifyWirelessDebugging } from '../debugging.ts';
// One card per paired device, and on it one button (a tile) per thing you can do with that device:
// tap it and it happens, tap again and it stops; the tile itself says whether it is on. No
// instructions to read and no "go to the other device": a tile works from whichever device you hold.
// The tile layout follows TwinDesk's device tiles (GPL-3.0, inukaasith); MeshDrop's own theme.
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import type { AppState, DeviceView, KvmSide, PhoneQuickState } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { mark, t } from '../i18n.ts';
import { fmtBytes } from '../format.ts';
import { Peer } from './Peer.tsx';

export type TileId = 'allow' | 'send' | 'webcam' | 'mic' | 'flip' | 'phoneSound' | 'pcSound' | 'btAudio' | 'kvm' | 'control' | 'desk' | 'extendo' | 'ring';

interface Tile {
  id: TileId;
  label: string;
  icon: string;
  /** The tile's two colours (badge, and the whole tile while on). */
  colors: [string, string];
  /** On now (a switch); undefined: a one-shot action. */
  on?: boolean;
  /** Under the label: what it does, or why it can't right now. */
  note?: string;
  /** Works now; false greys it out with `note` saying why. */
  ready: boolean;
  tap?: () => unknown;
}

const ICON: Record<TileId, string> = {
  allow: 'M12 2l8 3v6c0 5-3.5 9-8 11-4.5-2-8-6-8-11V5zM8.5 12l2.5 2.5 4.5-5',
  send: 'M4 12l16-8-6 16-2-7-8-1z',
  webcam: 'M23 7l-7 5 7 5V7zM1 5h15v14H1z',
  mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3',
  flip: 'M4 7h12l-3-3M20 17H8l3 3M4 7v5M20 17v-5',
  phoneSound: 'M7 2h10v20H7zM11 18h2M10 8l2-2v8a2 2 0 1 1-2-2',
  pcSound: 'M2 4h20v12H2zM8 20h8M12 16v4M9 7v6M12 6v8M15 8v4',
  btAudio: 'M7 7l10 10-5 4V3l5 4L7 17',
  kvm: 'M3 6h12v8H3zM6 10h6M17 8a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM20 8v3',
  control: 'M7 3h10v18H7zM12 17h.01M10 7h4M9 11h6',
  desk: 'M2 4h20v13H2zM8 21h8M12 17v4M14 7h4v7h-4z',
  extendo: 'M3 5h12v9H3zM17 8h4v11h-9v-3',
  ring: 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0',
};

const NAME: Record<TileId, string> = {
  allow: mark('Allow this PC'),
  send: mark('Send files'),
  webcam: mark('Webcam'),
  mic: mark('Microphone'),
  flip: mark('Back camera'),
  phoneSound: mark('Phone sound'),
  pcSound: mark('PC sound'),
  btAudio: mark('Bluetooth audio'),
  kvm: mark('Keyboard and mouse'),
  control: mark('Remote control'),
  desk: mark('Android Desk'),
  extendo: mark('Second screen'),
  ring: mark('Ring'),
};

const COLORS: Record<TileId, [string, string]> = {
  allow: ['#10b981', '#14b8a6'],
  send: ['#3b82f6', '#6366f1'],
  webcam: ['#ec4899', '#f43f5e'],
  mic: ['#f43f5e', '#f97316'],
  flip: ['#ec4899', '#a855f7'],
  phoneSound: ['#f59e0b', '#ef4444'],
  pcSound: ['#f97316', '#f59e0b'],
  btAudio: ['#4f46e5', '#0ea5e9'],
  kvm: ['#8b5cf6', '#6366f1'],
  control: ['#f43f5e', '#f97316'],
  desk: ['#22c55e', '#14b8a6'],
  extendo: ['#84cc16', '#22c55e'],
  ring: ['#ef4444', '#f97316'],
};

/** Which tiles a page shows (the device pages show only theirs; Home shows them all). */
export type DeckFilter = TileId[] | undefined;

/** A device that can be a PC for these purposes (the type is known only while it announces itself). */
const isPc = (d: DeviceView) => d.deviceType === 'desktop' || d.deviceType === 'headless' || (!d.deviceType && d.role !== 'hub');
const WINDOWS = /Windows NT/.test(navigator.userAgent);

/**
 * Starts or stops one of the phone's media on the PC from the PC's side. Needs the next engine
 * update (a message that asks the phone to start it); until then the tile says so.
 */
type Ask = (deviceId: string, kind: 'camera' | 'mic' | 'sound', on: boolean, camera?: 'front' | 'back') => Promise<void>;
const ask: Ask | undefined = (window.meshdrop as unknown as { streamAsk?: Ask }).streamAsk?.bind(window.meshdrop);

function tilesFor(state: AppState, run: Run, d: DeviceView, ringing: boolean, setRinging: (on: boolean) => void): Tile[] {
  const android = state.platform === 'android';
  const away = d.reach === 'offline';
  const awayNote = t('Away');
  const c = state.casting ?? {};
  const live = (kinds: string[]) => (state.streams ?? []).find((st) => st.peer === d.deviceId && kinds.includes(st.kind));
  const s = state.settings;
  const tiles: Tile[] = [];
  const add = (id: TileId, x: Omit<Tile, 'id' | 'label' | 'icon' | 'colors'>) => tiles.push({ id, label: t(NAME[id]), icon: ICON[id], colors: COLORS[id], ...x });
  const notYet = t('Not yet');

  add('send', {
    ready: !away,
    note: away ? awayNote : undefined,
    tap: () =>
      run(async () => {
        const paths = await window.meshdrop.pickFiles();
        if (paths.length) await window.meshdrop.send([d.deviceId], paths.map((path) => ({ kind: 'file' as const, path })));
      }),
  });

  if (android && isPc(d)) {
    // this phone → the PC: everything starts here
    const bt = d.reach === 'bt';
    const media = (id: TileId, kind: 'camera' | 'mic' | 'audio' | 'sound', on: boolean, why?: string) =>
      add(id, {
        on,
        ready: on || (!away && !why),
        note: on ? undefined : away ? awayNote : why,
        tap: () => run(() => (on ? window.meshdrop.streamStop(kind) : window.meshdrop.streamStart!(d.deviceId, kind))),
      });
    media('webcam', 'camera', c.cameraTo === d.deviceId, bt ? t('Needs Wi-Fi') : undefined);
    if (c.cameraTo === d.deviceId)
      add('flip', { on: !!c.cameraBack, ready: true, tap: () => run(() => window.meshdrop.streamStart!(d.deviceId, 'camera', c.cameraBack ? 'front' : 'back')) });
    media('mic', 'mic', c.micTo === d.deviceId);
    media('phoneSound', 'sound', c.soundTo === d.deviceId);
    media('pcSound', 'audio', c.audioFrom === d.deviceId);
    if (bt || c.a2dpTo === d.deviceId) {
      const on = c.a2dpTo === d.deviceId;
      add('btAudio', {
        on,
        ready: true,
        tap: () =>
          run(async () => {
            if (on) {
              await window.meshdrop.appSend(d.deviceId, { kind: 'bt-audio-stop' });
              return;
            }
            // the PC connects the audio link (a phone app cannot); the phone then plays on it by itself
            const r = await window.meshdrop.appSend(d.deviceId, { kind: 'bt-audio-start' }).catch(() => undefined);
            if (!r || r.status >= 300) await window.meshdrop.keepAliveAction!('audio-output');
          }),
      });
    }
    // one switch for everything the PC may do here: drive it with its mouse and keyboard, and
    // start this phone's camera, microphone or sound from the PC
    const allowed = s.remoteFrom.includes(d.deviceId);
    add('allow', {
      on: allowed,
      ready: true,
      note: allowed ? undefined : t('Mouse, camera, sound'),
      tap: () => run(() => window.meshdrop.setSettings({ remoteFrom: allowed ? s.remoteFrom.filter((x) => x !== d.deviceId) : [...s.remoteFrom, d.deviceId] })),
    });
    const secondScreenHost = d.reach === 'lan' ? d.host : undefined;
    const secondScreenConnect = window.meshdrop.secondScreenConnect;
    add('extendo', {
      ready: !!secondScreenHost && !!secondScreenConnect,
      note: !secondScreenHost ? t('Connect from With your PC') : undefined,
      tap: secondScreenHost && secondScreenConnect
        ? () => run(() => secondScreenConnect(secondScreenHost, null, d.alias))
        : undefined,
    });
  } else if (!android && d.deviceType !== 'desktop' && d.deviceType !== 'headless') {
    // this PC → the phone
    const media = (id: TileId, kind: 'camera' | 'mic' | 'sound', kinds: string[]) => {
      const st = live(kinds);
      add(id, {
        on: !!st,
        ready: !!st || (!!ask && !away && !WINDOWS),
        note: st ? undefined : WINDOWS ? t('Linux only') : away ? awayNote : ask ? undefined : notYet,
        tap: () =>
          run(async () => {
            if (!st) return ask!(d.deviceId, kind, true);
            // Turn the Webcam / Phone microphone switch off too, or the feed keeper starts the stream again.
            if (kind === 'camera' && s.webcam?.on) await window.meshdrop.setSettings({ webcam: { ...s.webcam, on: false } });
            if (kind === 'mic' && s.phoneMic?.on) await window.meshdrop.setSettings({ phoneMic: { ...s.phoneMic, on: false } });
            return window.meshdrop.streamStop(st.id);
          }),
      });
    };
    media('webcam', 'camera', ['camera']);
    media('mic', 'mic', ['mic']);
    media('phoneSound', 'sound', ['sound', 'bt-audio']);
    const out = live(['sound-out', 'audio']);
    add('pcSound', {
      on: !!out,
      ready: !!out || (!away && !WINDOWS),
      note: out ? undefined : WINDOWS ? t('Linux only') : away ? awayNote : undefined,
      tap: () => run(() => (out ? window.meshdrop.streamStop(out.id) : window.meshdrop.streamStart!(d.deviceId, 'sound'))),
    });
    const k = s.kvm;
    if (k && state.kvm) {
      const target = k.targets.find((x) => x.deviceId === d.deviceId);
      const on = !!target && target.side !== 'off';
      add('kvm', {
        on,
        ready: true,
        note: state.kvm.driving === d.deviceId ? t('Driving now') : undefined,
        tap: () => {
          const key = `md.kvmSide.${d.deviceId}`;
          let side: KvmSide = 'off';
          if (!on) {
            // the side it had before, else the first side no other phone uses
            const taken = new Set(k.targets.filter((x) => x.deviceId !== d.deviceId && x.side !== 'off').map((x) => x.side));
            side = (localStorage.getItem(key) as KvmSide | null) ?? (['right', 'left', 'top', 'bottom'] as KvmSide[]).find((x) => !taken.has(x)) ?? 'right';
          } else if (target) localStorage.setItem(key, target.side);
          const next = { deviceId: d.deviceId, mode: target?.mode ?? 'a11y', ...(target?.serial ? { serial: target.serial } : {}), side };
          return run(() => window.meshdrop.setSettings({ kvm: { ...k, on: true, targets: [...k.targets.filter((x) => x.deviceId !== d.deviceId), next] } }));
        },
      });
    }
    const adbFirst = (state.kvm?.adb ?? []).find((x) => x.state === 'device')?.serial;
    if (!WINDOWS && window.meshdrop.deskLaunch) {
      add('desk', {
        ready: !!adbFirst,
        note: adbFirst ? undefined : t('Needs ADB'),
        tap: () => {
          if (!adbFirst) return undefined;
          let audio = true;
          try {
            const raw = localStorage.getItem('md.desk.audio');
            if (raw !== null) audio = JSON.parse(raw) !== false;
          } catch {
            audio = true;
          }
          return run(() => window.meshdrop.deskLaunch!({ serial: adbFirst, mode: 'desktop', resolution: '1920x1080', fps: 60, bitrate: 16, audio, stayAwake: true }));
        },
      });
    }
  }

  if (!android) {
    // this PC: may the device move its pointer and type here (the Remote page's touchpad)
    const on = s.remoteFrom.includes(d.deviceId);
    add('control', {
      on,
      ready: true,
      tap: () => run(() => window.meshdrop.setSettings({ remoteFrom: on ? s.remoteFrom.filter((x) => x !== d.deviceId) : [...s.remoteFrom, d.deviceId] })),
    });
  }

  add('ring', {
    on: ringing,
    ready: ringing || !away,
    note: !ringing && away ? awayNote : undefined,
    tap: () => {
      setRinging(!ringing);
      if (!ringing) setTimeout(() => setRinging(false), 30_000);
      return run(() => window.meshdrop.appSend(d.deviceId, ringing ? { kind: 'ring', on: false } : { kind: 'ring' }));
    },
  });
  return tiles;
}

function TileButton({ tile }: { tile: Tile }) {
  const style = { '--t1': tile.colors[0], '--t2': tile.colors[1] } as CSSProperties;
  const state = tile.on === undefined ? tile.note : tile.on ? t('On') : (tile.note ?? t('Off'));
  return (
    <button
      className={`dtile${tile.on ? ' on' : ''}`}
      style={style}
      disabled={!tile.ready}
      aria-pressed={tile.on === undefined ? undefined : tile.on}
      onClick={() => void tile.tap?.()}
      data-tile-id={tile.id}
    >
      <span className="dtile-ico" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d={tile.icon} />
        </svg>
      </span>
      <span className="dtile-label">{tile.label}</span>
      {state && <span className="dtile-state">{state}</span>}
    </button>
  );
}

const DEVICE_ICON = {
  phone: 'M7 2h10v20H7zM11 18h2',
  pc: 'M2 4h20v13H2zM8 21h8M12 17v4',
};

export function DeviceCard({ state, run, d, only }: { state: AppState; run: Run; d: DeviceView; only?: DeckFilter }) {
  const [ringing, setRinging] = useState(false);
  const tiles = tilesFor(state, run, d, ringing, setRinging).filter((x) => !only || only.includes(x.id));
  const st = state.deviceStatus?.[d.deviceId];
  const reach = d.reach === 'offline' ? t('Away') : d.reach === 'bt' ? t('Bluetooth') : d.reach === 'lan' ? t('Nearby') : t('Online');
  if (tiles.length === 0) return null;
  return (
    <article className={`dcard${d.reach === 'offline' ? ' away' : ''}`} aria-label={d.alias}>
      <header className="dcard-head">
        <span className="dcard-ico" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d={isPc(d) && d.deviceType ? DEVICE_ICON.pc : DEVICE_ICON.phone} />
          </svg>
        </span>
        <span className="dcard-name">
          <strong>
            <Peer text={d.alias} />
          </strong>
          <span className="muted">
            <span className={`status-dot${d.reach === 'offline' ? '' : ' on'}`} aria-hidden="true" /> {reach}
            {only && st?.battery && ` · ${st.battery.level}%${st.battery.charging ? ' ⚡' : ''}`}
          </span>
        </span>
      </header>
      {!only && st && (st.battery || st.signal || st.storage) && (
        <div className="dcard-health" aria-label={t('Device status')}>
          {st.battery && (
            <span className="health-pill">
              🔋 {st.battery.level}%{st.battery.charging ? ' ⚡' : ''}
            </span>
          )}
          {st.signal && (
            <span className="health-pill">
              📶 {st.signal.level}/4{st.signal.type ? ` ${st.signal.type}` : ''}
            </span>
          )}
          {st.storage && (
            <span className="health-pill">
              💾 {t('{size} free', { size: fmtBytes(st.storage.free) })}
            </span>
          )}
        </div>
      )}
      <div className="dtiles">
        {tiles.map((x) => (
          <TileButton key={x.id} tile={x} />
        ))}
      </div>
    </article>
  );
}

/** Every paired device as a card of tiles; `only` keeps a page's own tiles. */
export function DeviceDeck({ state, run, only, onPair }: { state: AppState; run: Run; only?: DeckFilter; onPair?: () => void }) {
  const devices = state.devices.filter((d) => d.trusted && d.role !== 'localsend' && d.role !== 'hub');
  // the devices you can reach first, the away ones after
  devices.sort((a, b) => Number(a.reach === 'offline') - Number(b.reach === 'offline'));
  if (devices.length === 0)
    return (
      <div className="dcard dcard-empty">
        <p className="muted">{t('No paired device yet.')}</p>
        {onPair && (
          <button className="primary" onClick={onPair}>
            {t('Pair a device')}
          </button>
        )}
      </div>
    );
  return (
    <div className="ddeck">
      {devices.map((d) => (
        <DeviceCard key={d.deviceId} state={state} run={run} d={d} only={only} />
      ))}
    </div>
  );
}

/** Sidebar-launched detail view for one connected device: its full action card + Phone Quick Settings (ADB). */
/** The adb serial of a paired phone: its Keyboard-and-mouse serial, or the matching wireless connection. */
export function adbSerialOf(state: AppState, d: DeviceView): string | undefined {
  const adb = (state.kvm?.adb ?? []).filter((x) => x.state === 'device');
  const set = state.settings.kvm?.targets.find((x) => x.deviceId === d.deviceId)?.serial;
  if (set && adb.some((x) => x.serial === set)) return set;
  const ip = d.reach === 'offline' ? undefined : d.host?.replace(/^::ffff:/, '');
  const byIp = ip ? adb.filter((x) => x.serial.startsWith(ip + ':')) : [];
  if (byIp.length === 1) return byIp[0]!.serial;
  return undefined;
}

const QS_ICON = {
  wifi: 'M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M2 9a15 15 0 0 1 20 0M12 20h.01',
  bt: 'M7 7l10 10-5 5V2l5 5L7 17',
  dnd: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12h8',
  auto: 'M12 3v2M12 19v2M5 5l1.5 1.5M17.5 17.5 19 19M3 12h2M19 12h2M5 19l1.5-1.5M17.5 6.5 19 5M9 15l3-7 3 7M10 13h4',
  ring: 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0',
  vibrate: 'M8 4h8v16H8zM4 8v8M20 8v8',
  silent: 'M6 8a6 6 0 0 1 9.3-5M18 8c0 7 3 9 3 9H9M10.3 21a1.94 1.94 0 0 0 3.4 0M3 3l18 18',
  sunLow: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  sunHigh: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  volDown: 'M11 5 6 9H2v6h4l5 4V5zM16 12h5',
  volUp: 'M11 5 6 9H2v6h4l5 4V5zM16 12h6M19 9v6',
  mute: 'M11 5 6 9H2v6h4l5 4V5zM22 9l-6 6M16 9l6 6',
  power: 'M12 3v8M6.3 7.3a8 8 0 1 0 11.4 0',
  shot: 'M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
};
function QsIcon({ d, size = 20 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** One device on its own: its health, every tile for it, and (a phone over adb) its quick settings. */
export function DeviceControlView({ state, run, device, onBack }: { state: AppState; run: Run; device: DeviceView; onBack: () => void }) {
  const android = state.platform === 'android';
  const serial = adbSerialOf(state, device);
  const [ringing, setRinging] = useState(false);
  const [qsState, setQs] = useState<PhoneQuickState | null>(null);
  const [bright, setBright] = useState<number | null>(null);
  const tiles = tilesFor(state, run, device, ringing, setRinging);
  const st = state.deviceStatus?.[device.deviceId];
  const away = device.reach === 'offline';
  const reach = away ? t('Away') : device.reach === 'bt' ? t('Bluetooth') : device.reach === 'lan' ? t('Nearby') : t('Online');
  const pc = isPc(device);
  const canQs = !android && !WINDOWS && !!window.meshdrop.phoneQuickSetting && !pc;

  const read = useCallback(() => {
    if (!serial || !window.meshdrop.phoneQuickState) return;
    void window.meshdrop.phoneQuickState(serial).then(setQs, () => setQs(null));
  }, [serial]);
  useEffect(() => {
    setQs(null);
    if (!canQs || !serial) return;
    read();
    const id = setInterval(read, 5000);
    return () => clearInterval(id);
  }, [serial, canQs, read]);

  const qs = (action: string, ok?: string) => {
    if (!serial || !window.meshdrop.phoneQuickSetting) return;
    void run(async () => {
      await window.meshdrop.phoneQuickSetting!(serial, action);
      setTimeout(read, 400);
    }, ok);
  };
  const max = Math.max(255, qsState?.brightness ?? 0);
  const level = bright ?? qsState?.brightness ?? Math.round(max / 2);

  const toggles: { id: string; label: string; icon: string; on?: boolean; colors: [string, string]; flip: (on: boolean) => void }[] = [
    { id: 'wifi', label: t('Wi-Fi'), icon: QS_ICON.wifi, on: qsState?.wifi, colors: ['#3b82f6', '#6366f1'], flip: (on) => qs(on ? 'wifi-on' : 'wifi-off') },
    { id: 'bt', label: t('Bluetooth'), icon: QS_ICON.bt, on: qsState?.bluetooth, colors: ['#0ea5e9', '#3b82f6'], flip: (on) => qs(on ? 'bt-on' : 'bt-off') },
    { id: 'dnd', label: t('Do Not Disturb'), icon: QS_ICON.dnd, on: qsState?.dnd, colors: ['#8b5cf6', '#6366f1'], flip: (on) => qs(on ? 'dnd-on' : 'dnd-off') },
    { id: 'auto', label: t('Auto brightness'), icon: QS_ICON.auto, on: qsState?.autoBrightness, colors: ['#f59e0b', '#f97316'], flip: (on) => qs(on ? 'bright-auto' : `bright:${level}`) },
  ];

  return (
    <section className="dctl">
      <div className="dctl-bar">
        <button type="button" className="dctl-back" onClick={onBack}>
          <QsIcon d="M15 18l-6-6 6-6" size={16} /> {t('Home')}
        </button>
        {!android && state.kvm && (
          <button type="button" className="dctl-again" onClick={() => void run(() => window.meshdrop.kvmAdbRefresh())}>
            {t('Look again')}
          </button>
        )}
      </div>

      <header className={`dctl-hero${away ? ' away' : ''}`}>
        <span className="dctl-hero-ico" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d={pc && device.deviceType ? DEVICE_ICON.pc : DEVICE_ICON.phone} />
          </svg>
        </span>
        <span className="dctl-hero-text">
          <h1>
            <Peer text={device.alias} />
          </h1>
          <span className="dctl-hero-sub">
            <span className={`status-dot${away ? '' : ' on'}`} aria-hidden="true" /> {reach}
            {serial && <span className="dctl-tag">{/^[\d.]+:\d+$/.test(serial) ? t('Wireless debugging') : t('USB')}</span>}
          </span>
        </span>
        {st && (st.battery || st.signal || st.storage) && (
          <span className="dctl-stats" aria-label={t('Device status')}>
            {st.battery && (
              <span className="dctl-stat">
                <span className="dctl-stat-k">{t('Battery')}</span>
                <span className="dctl-stat-v">
                  {st.battery.level}%{st.battery.charging ? ' ⚡' : ''}
                </span>
                <span className="dctl-meter">
                  <span style={{ width: `${st.battery.level}%`, background: st.battery.level < 20 ? 'var(--bad)' : 'var(--ok)' }} />
                </span>
              </span>
            )}
            {st.signal && (
              <span className="dctl-stat">
                <span className="dctl-stat-k">{st.signal.type ?? t('Signal')}</span>
                <span className="dctl-stat-v">{st.signal.level}/4</span>
                <span className="dctl-bars" aria-hidden="true">
                  {[1, 2, 3, 4].map((b) => (
                    <span key={b} className={b <= st.signal!.level ? 'on' : ''} style={{ height: `${b * 25}%` }} />
                  ))}
                </span>
              </span>
            )}
            {st.storage && (
              <span className="dctl-stat">
                <span className="dctl-stat-k">{t('Storage')}</span>
                <span className="dctl-stat-v">{t('{size} free', { size: fmtBytes(st.storage.free) })}</span>
              </span>
            )}
          </span>
        )}
      </header>

      {tiles.length > 0 && (
        <>
          <h2 className="dctl-label">{t('Controls')}</h2>
          <div className="dtiles dctl-tiles">
            {tiles.map((x) => (
              <TileButton key={x.id} tile={x} />
            ))}
          </div>
        </>
      )}

      {canQs && (
        <>
          <div className="dctl-label-row">
            <h2 className="dctl-label">{t('Phone quick settings')}</h2>
            <span className={`dctl-pill${serial ? ' ok' : ''}`}>{serial ? (qsState ? t('Live') : t('Reading…')) : t('Needs ADB')}</span>
          </div>
          {!serial ? (
            <div className="dctl-empty">
              <strong>{t('Wireless debugging isn’t set up')}</strong>
              <span className="muted">{t('Connect this phone by USB or pair Wireless debugging on Home to control phone settings.')}</span>
              {device.trusted && !away && (
                <button type="button" onClick={() => void run(
                  () => notifyWirelessDebugging(device.deviceId, device.alias),
                  t('Wireless debugging prompt sent to {name}.', { name: device.alias }),
                )}>{t('Turn on Wireless debugging')}</button>
              )}
            </div>
          ) : (
            <div className="dctl-qs">
              <div className="dctl-toggles">
                {toggles.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    role="switch"
                    aria-checked={!!x.on}
                    className={`dctl-toggle${x.on ? ' on' : ''}`}
                    style={{ '--t1': x.colors[0], '--t2': x.colors[1] } as CSSProperties}
                    onClick={() => x.flip(!x.on)}
                  >
                    <span className="dctl-toggle-ico">
                      <QsIcon d={x.icon} />
                    </span>
                    <span className="dctl-toggle-text">
                      <strong>{x.label}</strong>
                      <span>{x.on === undefined ? '—' : x.on ? t('On') : t('Off')}</span>
                    </span>
                  </button>
                ))}
              </div>

              <div className="dctl-panel">
                <span className="dctl-panel-k">{t('Ringer mode')}</span>
                <span className="dctl-seg" role="radiogroup" aria-label={t('Ringer mode')}>
                  {(
                    [
                      ['normal', 'ringer-normal', t('Ring'), QS_ICON.ring],
                      ['vibrate', 'ringer-vibrate', t('Vibrate'), QS_ICON.vibrate],
                      ['silent', 'ringer-silent', t('Silent'), QS_ICON.silent],
                    ] as const
                  ).map(([v, action, label, icon]) => (
                    <button key={v} type="button" role="radio" aria-checked={qsState?.ringer === v} className={qsState?.ringer === v ? 'active' : ''} onClick={() => qs(action)}>
                      <QsIcon d={icon} size={16} /> {label}
                    </button>
                  ))}
                </span>
              </div>

              <div className="dctl-panel">
                <span className="dctl-panel-k">{t('Brightness')}</span>
                <span className="dctl-slider">
                  <QsIcon d={QS_ICON.sunLow} size={16} />
                  <input
                    type="range"
                    min={1}
                    max={max}
                    value={level}
                    aria-label={t('Brightness')}
                    onChange={(e) => setBright(Number(e.target.value))}
                    onPointerUp={() => bright !== null && (qs(`bright:${bright}`), setBright(null))}
                    onKeyUp={() => bright !== null && (qs(`bright:${bright}`), setBright(null))}
                    style={{ '--fill': `${(level / max) * 100}%` } as CSSProperties}
                  />
                  <QsIcon d={QS_ICON.sunHigh} size={18} />
                </span>
              </div>

              <div className="dctl-panel dctl-panel-row">
                <span className="dctl-group">
                  <span className="dctl-panel-k">{t('Volume')}</span>
                  <span className="dctl-round">
                    <button type="button" aria-label={t('Volume down')} title={t('Volume down')} onClick={() => qs('vol-down')}>
                      <QsIcon d={QS_ICON.volDown} />
                    </button>
                    <button type="button" aria-label={t('Mute')} title={t('Mute')} onClick={() => qs('vol-mute')}>
                      <QsIcon d={QS_ICON.mute} />
                    </button>
                    <button type="button" aria-label={t('Volume up')} title={t('Volume up')} onClick={() => qs('vol-up')}>
                      <QsIcon d={QS_ICON.volUp} />
                    </button>
                  </span>
                </span>
                <span className="dctl-group">
                  <span className="dctl-panel-k">{t('Screen')}</span>
                  <span className="dctl-round">
                    <button type="button" aria-label={t('Wake / Sleep')} title={t('Wake / Sleep')} onClick={() => qs('power')}>
                      <QsIcon d={QS_ICON.power} />
                    </button>
                    <button type="button" aria-label={t('Screenshot')} title={t('Copy screenshot to PC clipboard')} onClick={() => qs('shot', t('Screenshot copied to this PC’s clipboard'))}>
                      <QsIcon d={QS_ICON.shot} />
                    </button>
                  </span>
                </span>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
