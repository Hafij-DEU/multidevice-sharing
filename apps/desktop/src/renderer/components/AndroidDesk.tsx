// Android Desk inside MeshDrop, like the Android Desk app: the phone's apps with their real icons and
// names, each opened in its own window (portrait or landscape, turned at any time), a taskbar with
// pinned apps and every open window, plus the phone desktop and screen mirror.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import type { AppState, DeskLaunchOpts, DeskWindowView } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { Switch } from './Kit.tsx';
import { phonesOf } from './PhonePicker.tsx';
import { mark, t } from '../i18n.ts';

interface DeskApp {
  pkg: string;
  label: string;
  system?: boolean;
}
interface Folder {
  id: string;
  name: string;
  pkgs: string[];
}
type Orient = 'portrait' | 'landscape';

/** Window sizes of an app window (width x height / dpi), shown landscape; portrait swaps the sides. */
const SIZES: [string, string][] = [
  ['960x540/220', mark('Phone')],
  ['900x700/200', mark('Compact')],
  ['1280x800/180', mark('Tablet')],
  ['1280x720/180', mark('Desktop HD')],
  ['1920x1080/160', mark('Full HD')],
];
const DESKTOP_RES = ['1920x1080', '1600x900', '2560x1440'] as const;
const FPS = [30, 60, 90] as const;
const BITRATE = [8, 12, 16, 24] as const;
const KEY = { home: 3, back: 4, recents: 187, power: 26 } as const;

/** A size turned portrait or landscape: "1280x800/180" ↔ "800x1280/180". */
function orientSize(size: string, o: Orient): string {
  const m = /^(\d+)x(\d+)(\/\d+)?$/.exec(size);
  if (!m) return size;
  const [long, short] = [Math.max(Number(m[1]), Number(m[2])), Math.min(Number(m[1]), Number(m[2]))];
  return `${o === 'portrait' ? `${short}x${long}` : `${long}x${short}`}${m[3] ?? ''}`;
}

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function useStored<T>(key: string, fallback: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => load(key, fallback));
  return [
    v,
    (next: T) => {
      setV(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* private mode: kept for this run */
      }
    },
  ];
}

/** How often each app was opened, per phone (its MeshDrop id, else its adb serial): the sidebar's most-used row. */
const USED_KEY = 'md.desk.used';
type Used = Record<string, Record<string, { n: number; label: string; at: number }>>;
const phoneKey = (state: AppState, serial: string) => phonesOf(state).find((p) => p.serial === serial)?.deviceId ?? serial;
function recordUse(key: string, pkg: string, label: string) {
  const all = load<Used>(USED_KEY, {});
  const mine = (all[key] ??= {});
  mine[pkg] = { n: (mine[pkg]?.n ?? 0) + 1, label, at: Date.now() };
  try {
    localStorage.setItem(USED_KEY, JSON.stringify(all));
  } catch {
    /* private mode */
  }
  window.dispatchEvent(new Event(USED_KEY));
}

/** Apps and icons per phone, kept while MeshDrop runs (the list takes a few seconds to read). */
const appCache = new Map<string, DeskApp[]>();
const iconCache = new Map<string, string>();

/** An app's icon: its real icon when known, else its first letter on a colour from its name. */
function AppIcon({ pkg, label, size = 48 }: { pkg: string; label: string; size?: number }) {
  const src = iconCache.get(pkg);
  if (src) return <img className="adesk-ico" src={src} alt="" width={size} height={size} draggable={false} />;
  let h = 0;
  for (const c of pkg) h = (h * 31 + c.charCodeAt(0)) % 360;
  return (
    <span className="adesk-ico adesk-ico-letter" style={{ '--h1': `${h}`, width: size, height: size, fontSize: size * 0.42 } as CSSProperties} aria-hidden="true">
      {(label.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

function Glyph({ d, size = 18 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
const G = {
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  back: 'M15 18l-6-6 6-6',
  recents: 'M5 5h14v14H5z',
  power: 'M12 3v8M6.3 7.3a8 8 0 1 0 11.4 0',
  desktop: 'M2 4h20v13H2zM8 21h8M12 17v4',
  mirror: 'M7 2h10v20H7zM11 18h2',
  window: 'M3 5h18v14H3zM3 9h18',
  pin: 'M12 17v5M5 17h14l-2-5V5H7v7z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3',
  stop: 'M6 6h12v12H6z',
  refresh: 'M4 12a8 8 0 0 1 14-5.3M20 4v4h-4M20 12a8 8 0 0 1-14 5.3M4 20v-4h4',
  folder: 'M3 6h6l2 2h10v11H3z',
  close: 'M6 6l12 12M18 6L6 18',
  portrait: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z',
  landscape: 'M3 8a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
};

interface Menu {
  x: number;
  y: number;
  app: DeskApp;
}

export function AndroidDeskView({
  state,
  run,
  windows = [],
  onRefreshStatus,
  onSetup,
}: {
  state: AppState;
  run: Run;
  windows?: DeskWindowView[];
  onRefreshStatus?: () => void;
  onSetup?: () => void;
}) {
  const adb = (state.kvm?.adb ?? []).filter((d) => d.state === 'device');
  const waiting = (state.kvm?.adb ?? []).filter((d) => d.state !== 'device');
  const [picked, setPicked] = useStored<string>('md.desk.phone', '');
  const serial = adb.some((d) => d.serial === picked) ? picked : (adb[0]?.serial ?? '');
  const model = adb.find((d) => d.serial === serial)?.model ?? serial;

  const [orient, setOrient] = useStored<Orient>('md.desk.orient', 'landscape');
  const [storedSize, setSize] = useStored<string>('md.desk.size', '1280x800/180');
  // sizes are kept landscape; an older saved portrait size is turned back
  const size = orientSize(storedSize, 'landscape');
  const [desktopRes, setDesktopRes] = useStored<string>('md.desk.res', '1920x1080');
  const [fps, setFps] = useStored<number>('md.desk.fps', 60);
  const [bitrate, setBitrate] = useStored<number>('md.desk.bitrate', 12);
  const [audio, setAudio] = useStored<boolean>('md.desk.audio', true);
  const [screenOff, setScreenOff] = useStored<boolean>('md.desk.screenOff', false);
  const [awake, setAwake] = useStored<boolean>('md.desk.awake', true);
  const [pinned, setPinned] = useStored<string[]>('md.desk.pinned', []);
  const [folders, setFolders] = useStored<Folder[]>('md.desk.groups', []);
  const [showSystem, setShowSystem] = useStored<boolean>('md.desk.system', true);

  const [apps, setApps] = useState<DeskApp[]>(() => appCache.get(serial) ?? []);
  const [loading, setLoading] = useState(false);
  const [, setIconTick] = useState(0);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<string>('all');
  const [menu, setMenu] = useState<Menu | null>(null);
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const loadSeq = useRef(0);

  useEffect(() => {
    void window.meshdrop.kvmAdbRefresh?.().catch(() => undefined);
  }, []);

  const loadApps = (s: string, force = false) => {
    if (!s || !window.meshdrop.deskApps) return;
    const seq = ++loadSeq.current;
    if (!force && appCache.has(s)) setApps(appCache.get(s)!);
    else setLoading(true);
    void window.meshdrop
      .deskApps(s)
      .then(async (list) => {
        if (seq !== loadSeq.current) return;
        appCache.set(s, list);
        setApps(list);
        setLoading(false);
        if (!window.meshdrop.deskIcons) return;
        const pkgs = list.map((a) => a.pkg).filter((p) => !iconCache.has(p));
        // cached icons at once, then the missing ones from the phone
        for (const fetch of [false, true]) {
          const got = await window.meshdrop.deskIcons(s, pkgs.filter((p) => !iconCache.has(p)), fetch).catch(() => ({}) as Record<string, string>);
          for (const [k, v] of Object.entries(got)) iconCache.set(k, v);
          if (seq === loadSeq.current) setIconTick((n) => n + 1);
        }
      })
      .catch(() => {
        if (seq === loadSeq.current) setLoading(false);
      });
  };
  useEffect(() => {
    if (serial) loadApps(serial);
    else setApps([]);
  }, [serial]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('keydown', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [menu]);

  const base = (): DeskLaunchOpts => ({ serial, mode: 'app', appSize: orientSize(size, orient), resolution: desktopRes, fps, bitrate, audio, turnScreenOff: screenOff, stayAwake: awake });
  const after = () => onRefreshStatus?.();

  const openApp = (a: DeskApp) => {
    if (!serial) return;
    // an app already open in its own window: nothing new (the window is on the PC already)
    if (windows.some((w) => w.kind === 'app' && w.pkg === a.pkg && w.serial === serial)) return;
    void run(async () => {
      await window.meshdrop.deskLaunch!({ ...base(), mode: 'app', pkg: a.pkg, label: a.label });
      recordUse(phoneKey(state, serial), a.pkg, a.label);
      after();
    }, t('Opening {name}', { name: a.label }));
  };
  const turn = (w: DeskWindowView, o: Orient) => {
    if (w.orient === o || !window.meshdrop.deskOrient) return;
    void run(async () => {
      await window.meshdrop.deskOrient!(w.id, o);
      after();
    });
  };
  const openScreen = (kind: 'desktop' | 'mirror') =>
    void run(async () => {
      await window.meshdrop.deskLaunch!({ ...base(), mode: kind });
      after();
    });
  const closeWindow = (w: DeskWindowView) =>
    void run(async () => {
      await window.meshdrop.deskClose?.(w.id);
      after();
    });
  const key = (code: number) => void run(() => window.meshdrop.deskKey!(serial, code));

  const togglePin = (pkg: string) => setPinned(pinned.includes(pkg) ? pinned.filter((p) => p !== pkg) : [...pinned, pkg]);
  const toggleInFolder = (id: string, pkg: string) =>
    setFolders(folders.map((f) => (f.id === id ? { ...f, pkgs: f.pkgs.includes(pkg) ? f.pkgs.filter((p) => p !== pkg) : [...f.pkgs, pkg] } : f)));
  const addFolder = () => {
    const name = (newFolder ?? '').trim();
    if (!name) return setNewFolder(null);
    const f = { id: `f-${Date.now()}`, name: name.slice(0, 30), pkgs: [] };
    setFolders([...folders, f]);
    setFilter(f.id);
    setNewFolder(null);
  };

  const byPkg = useMemo(() => new Map(apps.map((a) => [a.pkg, a])), [apps]);
  const appOf = (pkg: string): DeskApp => byPkg.get(pkg) ?? { pkg, label: pkg.split('.').pop() ?? pkg };
  const folder = folders.find((f) => f.id === filter);
  const q = query.trim().toLowerCase();
  const shown = apps.filter(
    (a) =>
      (showSystem || !a.system) &&
      (filter !== 'pinned' || pinned.includes(a.pkg)) &&
      (!folder || folder.pkgs.includes(a.pkg)) &&
      (!q || a.label.toLowerCase().includes(q) || a.pkg.toLowerCase().includes(q)),
  );
  const mine = windows.filter((w) => w.serial === serial || !serial);
  const standalone = mine.filter((w) => w.kind === 'app');
  const screens = mine.filter((w) => w.kind === 'desktop' || w.kind === 'mirror');
  const running = (pkg: string) => standalone.some((w) => w.pkg === pkg);
  const ready = !!window.meshdrop.deskLaunch;

  const onContext = (e: ReactMouseEvent, a: DeskApp) => {
    e.preventDefault();
    setMenu({ x: Math.min(e.clientX, window.innerWidth - 240), y: Math.min(e.clientY, window.innerHeight - 280), app: a });
  };

  return (
    <div className="adesk">
      {/* Phone and how new app windows open: the Android Desk app's top bar */}
      <div className="adesk-top">
        <div className="adesk-phones" role="radiogroup" aria-label={t('Phone')}>
          {adb.map((d) => (
            <button key={d.serial} type="button" role="radio" aria-checked={d.serial === serial} className={`adesk-phone${d.serial === serial ? ' active' : ''}`} onClick={() => setPicked(d.serial)}>
              <Glyph d={G.mirror} size={16} />
              <span>{d.model ?? d.serial}</span>
              <span className="adesk-via">
                {/^[\d.]+:\d+$/.test(d.serial) || /_adb-tls-connect\._tcp|^adb-.*\._tcp/i.test(d.serial) ? t('Wi-Fi') : t('USB')}
              </span>
            </button>
          ))}
          {adb.length === 0 && <span className="muted">{t('No phone connected')}</span>}
        </div>
        <button
          type="button"
          className={screenOff ? 'primary' : ''}
          title={t('Turn off the phone’s physical display while opening apps or mirroring')}
          onClick={() => setScreenOff(!screenOff)}
        >
          {screenOff ? t('Phone screen: Off') : t('Phone screen: On')}
        </button>
        <OrientSeg label={t('New app windows')} value={orient} onChange={setOrient} />
      </div>

      {standalone.length > 0 && (
        <div className="adesk-open" role="list" aria-label={t('Open app windows')}>
          {standalone.map((w) => {
            const a = appOf(w.pkg ?? '');
            return (
              <div key={`o-${w.id}`} className="adesk-open-win" role="listitem">
                <AppIcon pkg={w.pkg ?? ''} label={a.label || w.label} size={26} />
                <span className="adesk-open-name">{a.label || w.label}</span>
                {window.meshdrop.deskOrient && <OrientSeg label={t('{name}: window shape', { name: a.label || w.label })} value={w.orient ?? 'landscape'} onChange={(o) => turn(w, o)} small />}
                <button type="button" className="adesk-open-x" title={t('Close {name}', { name: a.label || w.label })} aria-label={t('Close {name}', { name: a.label || w.label })} onClick={() => closeWindow(w)}>
                  <Glyph d={G.close} size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {adb.length === 0 && (
        <div className="adesk-banner">
          <div>
            <strong>{waiting.length ? t('Allow USB debugging on the phone') : t('Wireless debugging isn’t set up')}</strong>
            <span className="muted">
              {waiting.length
                ? t('The phone asks “Allow USB debugging?”: tap Allow.')
                : t('Connect the phone by USB, or pair Wireless debugging once, to open its apps here.')}
            </span>
          </div>
          <div className="adesk-banner-btns">
            <button type="button" onClick={() => void run(() => window.meshdrop.kvmAdbRefresh())}>
              {t('Look again')}
            </button>
            {onSetup && (
              <button type="button" className="primary" onClick={onSetup}>
                {t('Set up')}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Phone desktop and screen: the two big tiles */}
      <div className="adesk-screens">
        <button type="button" className="adesk-screen" disabled={!serial || !ready} onClick={() => openScreen('desktop')}>
          <span className="adesk-screen-ico" style={{ '--c1': '#22c55e', '--c2': '#14b8a6' } as CSSProperties}>
            <Glyph d={G.desktop} size={22} />
          </span>
          <span className="adesk-screen-text">
            <strong>{t('Phone desktop')}</strong>
            <span className="muted">{t('A big desktop of {name} in one window ({res})', { name: model || t('the phone'), res: desktopRes })}</span>
          </span>
        </button>
        <button type="button" className="adesk-screen" disabled={!serial || !ready} onClick={() => openScreen('mirror')}>
          <span className="adesk-screen-ico" style={{ '--c1': '#3b82f6', '--c2': '#6366f1' } as CSSProperties}>
            <Glyph d={G.mirror} size={22} />
          </span>
          <span className="adesk-screen-text">
            <strong>{t('Mirror the screen')}</strong>
            <span className="muted">{t('The phone’s own screen, mouse and keyboard work on it')}</span>
          </span>
        </button>
      </div>

      {/* Search, folders and the app grid */}
      <div className="adesk-tools">
        <label className="adesk-search">
          <Glyph d={G.search} size={16} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search apps')} aria-label={t('Search apps')} />
        </label>
        <span className="muted adesk-count">{loading ? t('Loading…') : shown.length === 1 ? t('1 app') : t('{n} apps', { n: shown.length })}</span>
        <span className="adesk-spacer" />
        <label className="adesk-inline">
          <span className="muted">{t('System apps')}</span>
          <Switch checked={showSystem} label={t('System apps')} onChange={setShowSystem} />
        </label>
        <button type="button" className="adesk-iconbtn" title={t('Read the app list again')} aria-label={t('Read the app list again')} disabled={!serial || loading} onClick={() => loadApps(serial, true)}>
          <Glyph d={G.refresh} size={16} />
        </button>
      </div>
      <div className="adesk-chips" role="tablist" aria-label={t('Folders')}>
        {(
          [
            ['all', t('All apps')],
            ['pinned', t('Pinned')],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={filter === id} className={filter === id ? 'active' : ''} onClick={() => setFilter(id)}>
            {label}
          </button>
        ))}
        {folders.map((f) => (
          <span key={f.id} className={`adesk-chip-folder${filter === f.id ? ' active' : ''}`}>
            <button type="button" role="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}>
              <Glyph d={G.folder} size={13} /> {f.name} <span className="muted">{f.pkgs.length}</span>
            </button>
            <button
              type="button"
              className="adesk-chip-x"
              aria-label={t('Remove the folder {name}', { name: f.name })}
              onClick={() => {
                setFolders(folders.filter((x) => x.id !== f.id));
                if (filter === f.id) setFilter('all');
              }}
            >
              ×
            </button>
          </span>
        ))}
        {newFolder === null ? (
          <button type="button" className="adesk-chip-add" onClick={() => setNewFolder('')}>
            + {t('New folder')}
          </button>
        ) : (
          <span className="adesk-chip-new">
            <input
              autoFocus
              value={newFolder}
              placeholder={t('Folder name')}
              aria-label={t('Folder name')}
              onChange={(e) => setNewFolder(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addFolder();
                if (e.key === 'Escape') setNewFolder(null);
              }}
              onBlur={addFolder}
            />
          </span>
        )}
      </div>

      <div className="adesk-grid-card">
        {shown.length === 0 ? (
          <p className="muted adesk-empty">
            {!serial
              ? t('Connect a phone to see its apps.')
              : loading
                ? t('Reading the apps on {name}…', { name: model })
                : folder
                  ? t('This folder is empty. Right-click an app and add it here.')
                  : filter === 'pinned'
                    ? t('Nothing pinned yet. Right-click an app and pin it to the taskbar.')
                    : t('No apps found.')}
          </p>
        ) : (
          <div className="adesk-grid">
            {shown.map((a) => (
              <button
                key={a.pkg}
                type="button"
                className={`adesk-app${running(a.pkg) ? ' running' : ''}`}
                title={`${a.label}\n${a.pkg}`}
                onClick={() => openApp(a)}
                onContextMenu={(e) => onContext(e, a)}
              >
                <AppIcon pkg={a.pkg} label={a.label} />
                <span className="adesk-app-name">{a.label}</span>
                {pinned.includes(a.pkg) && <span className="adesk-app-pin" aria-label={t('Pinned')} />}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Stream options: folded away like the Android Desk app's settings */}
      <div className="adesk-options sgroup-card">
        <button type="button" className="adesk-options-head" aria-expanded={showOptions} onClick={() => setShowOptions(!showOptions)}>
          <span>
            <strong>{t('Window and stream options')}</strong>
            <span className="muted">
              {' '}
              · {SIZES.find(([s]) => s === size)?.[1] ? t(SIZES.find(([s]) => s === size)![1]) : size} · {fps} fps · {bitrate} Mbit/s
            </span>
          </span>
          <span className={`adesk-caret${showOptions ? ' open' : ''}`} aria-hidden="true">
            ›
          </span>
        </button>
        {showOptions && (
          <div className="adesk-options-body">
            <Choice label={t('App window size')} hint={t('Each app opens in its own window of this size, portrait or landscape as picked at the top')} items={SIZES.map(([v, l]) => [v, `${t(l)} · ${orientSize(v, orient).split('/')[0]}`])} value={size} onChange={setSize} />
            <Choice label={t('Phone desktop size')} items={DESKTOP_RES.map((r) => [r, r])} value={desktopRes} onChange={setDesktopRes} />
            <Choice label={t('Frame rate')} items={FPS.map((f) => [String(f), `${f} fps`])} value={String(fps)} onChange={(v) => setFps(Number(v))} />
            <Choice label={t('Bitrate')} items={BITRATE.map((b) => [String(b), `${b} Mbit/s`])} value={String(bitrate)} onChange={(v) => setBitrate(Number(v))} />
            <SwitchRow label={t('Play the phone’s sound on this PC')} hint={t('The first window of a phone carries its sound')} checked={audio} onChange={setAudio} />
            <SwitchRow label={t('Turn the phone’s screen off while using apps or mirroring')} checked={screenOff} onChange={setScreenOff} />
            <SwitchRow label={t('Keep the phone awake')} checked={awake} onChange={setAwake} />
          </div>
        )}
      </div>

      {/* Taskbar: phone keys, pinned apps and every open window */}
      <div className="adesk-taskbar" role="toolbar" aria-label={t('Taskbar')}>
        <div className="adesk-tb-keys">
          <button type="button" title={t('Back')} aria-label={t('Back')} disabled={!serial} onClick={() => key(KEY.back)}>
            <Glyph d={G.back} />
          </button>
          <button type="button" title={t('Home')} aria-label={t('Home')} disabled={!serial} onClick={() => key(KEY.home)}>
            <Glyph d={G.home} />
          </button>
          <button type="button" title={t('Recent apps')} aria-label={t('Recent apps')} disabled={!serial} onClick={() => key(KEY.recents)}>
            <Glyph d={G.recents} />
          </button>
        </div>
        <div className="adesk-tb-apps">
          {pinned.length === 0 && standalone.length === 0 && screens.length === 0 && (
            <span className="muted adesk-tb-hint">{t('Pinned apps and open windows show here')}</span>
          )}
          {pinned.map((pkg) => {
            const a = appOf(pkg);
            return (
              <button key={`p-${pkg}`} type="button" className={`adesk-tb-app${running(pkg) ? ' running' : ''}`} title={a.label} disabled={!serial} onClick={() => openApp(a)} onContextMenu={(e) => onContext(e, a)}>
                <AppIcon pkg={pkg} label={a.label} size={30} />
              </button>
            );
          })}
          {pinned.length > 0 && (standalone.length > 0 || screens.length > 0) && <span className="adesk-tb-div" aria-hidden="true" />}
          {standalone.map((w) => {
            const a = appOf(w.pkg ?? '');
            return (
              <span key={`w-${w.id}`} className="adesk-tb-win">
                <span className="adesk-tb-app running" title={t('{name} (own window)', { name: w.label })}>
                  <AppIcon pkg={w.pkg ?? ''} label={a.label || w.label} size={30} />
                </span>
                <button type="button" className="adesk-tb-x" aria-label={t('Close {name}', { name: w.label })} onClick={() => closeWindow(w)}>
                  ×
                </button>
              </span>
            );
          })}
          {screens.map((w) => (
            <span key={`s-${w.id}`} className="adesk-tb-win">
              <span className="adesk-tb-app running adesk-tb-screen" title={w.kind === 'desktop' ? t('Phone desktop') : t('Mirror the screen')}>
                <Glyph d={w.kind === 'desktop' ? G.desktop : G.mirror} size={18} />
              </span>
              <button type="button" className="adesk-tb-x" aria-label={t('Close {name}', { name: w.kind === 'desktop' ? t('Phone desktop') : t('Mirror the screen') })} onClick={() => closeWindow(w)}>
                ×
              </button>
            </span>
          ))}
        </div>
        <div className="adesk-tb-end">
          <span className="muted">{mine.length === 1 ? t('1 window') : t('{n} windows', { n: mine.length })}</span>
          <button
            type="button"
            title={t('Close all windows')}
            aria-label={t('Close all windows')}
            disabled={windows.length === 0}
            onClick={() =>
              void run(async () => {
                await window.meshdrop.deskStopAll?.();
                after();
              })
            }
          >
            <Glyph d={G.stop} size={16} />
          </button>
        </div>
      </div>

      {menu && (
        <div className="adesk-menu" role="menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          <div className="adesk-menu-head">
            <AppIcon pkg={menu.app.pkg} label={menu.app.label} size={28} />
            <span>
              <strong>{menu.app.label}</strong>
              <span className="muted">{menu.app.pkg}</span>
            </span>
          </div>
          <button type="button" role="menuitem" onClick={() => (setMenu(null), openApp(menu.app))}>
            <Glyph d={G.window} size={15} /> {t('Open in its own window')}
          </button>
          <button type="button" role="menuitem" onClick={() => (setMenu(null), togglePin(menu.app.pkg))}>
            <Glyph d={G.pin} size={15} /> {pinned.includes(menu.app.pkg) ? t('Unpin from the taskbar') : t('Pin to the taskbar')}
          </button>
          {folders.map((f) => (
            <button key={f.id} type="button" role="menuitem" onClick={() => (setMenu(null), toggleInFolder(f.id, menu.app.pkg))}>
              <Glyph d={G.folder} size={15} /> {f.pkgs.includes(menu.app.pkg) ? t('Remove from {name}', { name: f.name }) : t('Add to {name}', { name: f.name })}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A phone's most-used apps, under it in the sidebar: one click opens the app in its own window on
 * the PC, with the window and stream options set on Android Desk. Shown while the phone is reachable
 * over adb and once an app has been opened from Android Desk.
 */
export function DeviceApps({ state, run, deviceId }: { state: AppState; run: Run; deviceId: string }) {
  const [, tick] = useState(0);
  const serial = phonesOf(state).find((p) => p.deviceId === deviceId && p.serial)?.serial;
  useEffect(() => {
    const on = () => tick((n) => n + 1);
    window.addEventListener(USED_KEY, on);
    return () => window.removeEventListener(USED_KEY, on);
  }, []);
  const used = Object.entries(load<Used>(USED_KEY, {})[deviceId] ?? {})
    .sort(([, a], [, b]) => b.n - a.n || b.at - a.at)
    .slice(0, 5);
  const pkgs = used.map(([pkg]) => pkg).join(' ');
  useEffect(() => {
    if (!serial || !pkgs || !window.meshdrop.deskIcons) return;
    const want = pkgs.split(' ').filter((p) => !iconCache.has(p));
    if (!want.length) return;
    void window.meshdrop.deskIcons(serial, want, true).then((got) => {
      for (const [k, v] of Object.entries(got)) iconCache.set(k, v);
      tick((n) => n + 1);
    }, () => undefined);
  }, [serial, pkgs]);
  if (!serial || !used.length || !window.meshdrop.deskLaunch) return null;
  const open = (pkg: string, label: string) =>
    void run(async () => {
      const st = await window.meshdrop.engineStatus?.().catch(() => undefined);
      if (st?.windows?.some((w) => w.kind === 'app' && w.pkg === pkg && w.serial === serial)) return;
      const size = load<string>('md.desk.size', '1280x800/180');
      await window.meshdrop.deskLaunch!({
        serial,
        mode: 'app',
        pkg,
        label,
        appSize: orientSize(size, load<Orient>('md.desk.orient', 'landscape')),
        fps: load<number>('md.desk.fps', 60),
        bitrate: load<number>('md.desk.bitrate', 12),
        audio: load<boolean>('md.desk.audio', true),
        turnScreenOff: load<boolean>('md.desk.screenOff', false),
        stayAwake: load<boolean>('md.desk.awake', true),
      });
      recordUse(deviceId, pkg, label);
    }, t('Opening {name}', { name: label }));
  return (
    <div className="side-apps" role="list" aria-label={t('Most used apps')}>
      {used.map(([pkg, u]) => (
        <button key={pkg} type="button" role="listitem" className="side-app" title={u.label} aria-label={t('Open {name}', { name: u.label })} onClick={() => open(pkg, u.label)}>
          <AppIcon pkg={pkg} label={u.label} size={26} />
        </button>
      ))}
    </div>
  );
}

/** Portrait / landscape, as two small buttons with the shape drawn. */
function OrientSeg({ label, value, onChange, small }: { label: string; value: Orient; onChange: (o: Orient) => void; small?: boolean }) {
  return (
    <div className={`adesk-seg${small ? ' adesk-seg-sm' : ''}`} role="radiogroup" aria-label={label}>
      {(
        [
          ['portrait', mark('Portrait'), G.portrait],
          ['landscape', mark('Landscape'), G.landscape],
        ] as const
      ).map(([o, name, icon]) => (
        <button key={o} type="button" role="radio" aria-checked={value === o} title={t(name)} className={value === o ? 'active' : ''} onClick={() => onChange(o)}>
          <Glyph d={icon} size={small ? 14 : 15} />
          {t(name)}
        </button>
      ))}
    </div>
  );
}

function Choice({ label, hint, items, value, onChange }: { label: string; hint?: string; items: [string, string][]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="srow">
      <span className="srow-text">
        <span className="srow-label">{label}</span>
        {hint && <span className="srow-hint muted">{hint}</span>}
      </span>
      <span className="srow-ctrl">
        <span className="segmented" role="radiogroup" aria-label={label}>
          {items.map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={v === value} className={v === value ? 'active' : ''} onClick={() => onChange(v)}>
              {l}
            </button>
          ))}
        </span>
      </span>
    </div>
  );
}

function SwitchRow({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="srow srow-click">
      <span className="srow-text">
        <span className="srow-label">{label}</span>
        {hint && <span className="srow-hint muted">{hint}</span>}
      </span>
      <span className="srow-ctrl">
        <Switch checked={checked} label={label} onChange={onChange} />
      </span>
    </label>
  );
}
