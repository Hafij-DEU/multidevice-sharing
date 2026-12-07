// One card per paired device, and on it one button (a tile) per thing you can do with that device:
// tap it and it happens, tap again and it stops; the tile itself says whether it is on. No
// instructions to read and no "go to the other device": a tile works from whichever device you hold.
// The tile layout follows TwinDesk's device tiles (GPL-3.0, inukaasith); MeshDrop's own theme.
import { useState, type CSSProperties } from 'react';
import type { AppState, DeviceView, KvmSide } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { mark, t } from '../i18n.ts';
import { openAndroidDesk } from '../pages/Remote.tsx';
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
  extendo: mark('Extendo'),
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
    add('extendo', { ready: !!window.meshdrop.keepAliveAction, tap: () => run(() => window.meshdrop.keepAliveAction!('extendo')) });
  } else if (!android && d.deviceType !== 'desktop' && d.deviceType !== 'headless') {
    // this PC → the phone
    const media = (id: TileId, kind: 'camera' | 'mic' | 'sound', kinds: string[]) => {
      const st = live(kinds);
      add(id, {
        on: !!st,
        ready: !!st || (!!ask && !away && !WINDOWS),
        note: st ? undefined : WINDOWS ? t('Linux only') : away ? awayNote : ask ? undefined : notYet,
        tap: () => run(() => (st ? window.meshdrop.streamStop(st.id) : ask!(d.deviceId, kind, true))),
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
    if (!WINDOWS && window.meshdrop.openAndroidDesk) add('desk', { ready: true, tap: () => run(openAndroidDesk) });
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
            {st?.battery && ` · ${st.battery.level}%${st.battery.charging ? ' ⚡' : ''}`}
          </span>
        </span>
      </header>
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
