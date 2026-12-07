import { useEffect, useState, type CSSProperties } from 'react';
import type { AppState, DeviceView, Settings as S } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { HubBanner } from '../components/HubBanner.tsx';
import { WirelessDebuggingCard } from '../components/Kvm.tsx';
import { Glyph, PageIcon, Switch, useSettings } from '../components/Kit.tsx';
import { Peer } from '../components/Peer.tsx';
import { fmtBytes } from '../format.ts';
import { mark, t } from '../i18n.ts';
import type { PageId } from '../registry.ts';
import { Devices } from './Devices.tsx';

const WINDOWS = /Windows NT/.test(navigator.userAgent);
const PHONE_ICON = 'M7 2h10v20H7zM11 18h2';
const PC_ICON = 'M2 4h20v13H2zM8 21h8M12 17v4';

/** Where a tile leads: a tab, a More page, or an action. */
type Go = (to: { tab: 'Send' | 'Received' } | { sub: string }) => void;

interface Tile {
  id: string;
  title: string;
  hint: string;
  icon: string;
  hue: number;
  onOpen: () => void;
}

/** Hero spotlight card for the active/selected paired device (inspired by TwinDesk Overview, MeshDrop theme). */
function DeviceSpotlight({ state, run, go }: { state: AppState; run: Run; go: Go }) {
  const android = state.platform === 'android';
  const trusted = state.devices.filter((d) => d.trusted && d.role !== 'localsend' && d.role !== 'hub');
  const onlineFirst = trusted.find((d) => d.reach !== 'offline') ?? trusted[0];
  const [pickedId, setPickedId] = useState<string | undefined>(() => onlineFirst?.deviceId);
  const [ringing, setRinging] = useState(false);

  const active = trusted.find((d) => d.deviceId === pickedId) ?? onlineFirst;
  if (!active) return null;

  const st = state.deviceStatus?.[active.deviceId];
  const isPc = active.deviceType === 'desktop' || active.deviceType === 'headless';
  const away = active.reach === 'offline';
  const reach = away ? t('Away') : active.reach === 'bt' ? t('Bluetooth') : active.reach === 'lan' ? t('Wi-Fi') : t('Online');
  const adb = (state.kvm?.adb ?? []).find((x) => x.state === 'device');
  const batPct = st?.battery ? Math.max(0, Math.min(100, st.battery.level)) : undefined;

  const toggleRing = () => {
    const next = !ringing;
    setRinging(next);
    if (next) setTimeout(() => setRinging(false), 30_000);
    void run(() => window.meshdrop.appSend(active.deviceId, next ? { kind: 'ring' } : { kind: 'ring', on: false }));
  };

  const sendFiles = () =>
    void run(async () => {
      const paths = await window.meshdrop.pickFiles();
      if (paths.length) await window.meshdrop.send([active.deviceId], paths.map((path) => ({ kind: 'file' as const, path })));
    });

  return (
    <div className="rcard spot-card">
      {trusted.length > 1 && (
        <div className="spot-tabs" role="radiogroup" aria-label={t('Your devices')}>
          {trusted.map((d) => (
            <button
              key={d.deviceId}
              type="button"
              role="radio"
              aria-checked={d.deviceId === active.deviceId}
              className={`cam-phone-pill${d.deviceId === active.deviceId ? ' selected' : ''}${d.reach === 'offline' ? ' offline' : ''}`}
              onClick={() => {
                setPickedId(d.deviceId);
                setRinging(false);
              }}
            >
              <span className={`status-dot${d.reach === 'offline' ? '' : ' on'}`} aria-hidden="true" />
              <Peer text={d.alias} />
            </button>
          ))}
        </div>
      )}

      <div className="spot-grid">
        <div className="spot-left">
          <div className="spot-hero-row">
            <span className="spot-device-ico" aria-hidden="true">
              <Glyph d={isPc ? PC_ICON : PHONE_ICON} />
            </span>
            <div className="spot-info">
              <h2>
                <Peer text={active.alias} />
              </h2>
              <p className="muted spot-sub">
                <span className={`status-dot${away ? '' : ' on'}`} aria-hidden="true" /> {reach}
                {batPct !== undefined && ` · ${batPct}%${st?.battery?.charging ? ' ⚡' : ''}`}
              </p>
              {batPct !== undefined && (
                <div className="spot-bat" aria-label={`${batPct}%`}>
                  <div className="spot-bat-bar">
                    <span style={{ width: `${batPct}%` }} className={batPct <= 20 ? 'low' : ''} />
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="row wrap spot-actions">
            {!android && !WINDOWS && window.meshdrop.deskLaunch && !isPc && (
              <button
                type="button"
                className="primary"
                onClick={() =>
                  adb
                    ? void run(() => window.meshdrop.deskLaunch!({ serial: adb.serial, mode: 'mirror', fps: 60, bitrate: 16, audio: true, stayAwake: true }))
                    : go({ sub: 'Android Desk' })
                }
              >
                {t('Show screen')}
              </button>
            )}
            <button type="button" className={android || isPc ? 'primary' : ''} disabled={away} onClick={sendFiles}>
              {t('Send files')}
            </button>
            <button type="button" className={ringing ? 'danger' : ''} disabled={away && !ringing} onClick={toggleRing}>
              {ringing ? t('Stop') : t('Ring')}
            </button>
          </div>
        </div>

        <dl className="spot-specs">
          <div>
            <dt>{t('Link')}</dt>
            <dd>{reach}</dd>
          </div>
          {st?.battery && (
            <div>
              <dt>{t('Battery')}</dt>
              <dd>
                {st.battery.level}%{st.battery.charging ? ' ⚡' : ''}
              </dd>
            </div>
          )}
          {st?.storage && (
            <div>
              <dt>{t('Storage')}</dt>
              <dd>{t('{size} free', { size: fmtBytes(st.storage.free) })}</dd>
            </div>
          )}
          {st?.signal && (
            <div>
              <dt>{t('Signal')}</dt>
              <dd>
                {st.signal.level}/4{st.signal.type ? ` ${st.signal.type}` : ''}
              </dd>
            </div>
          )}
          {!android && state.kvm && !isPc && (
            <div>
              <dt>ADB</dt>
              <dd>{adb ? t('Ready') : t('Off')}</dd>
            </div>
          )}
        </dl>
      </div>
    </div>
  );
}

/** The home page: spotlight device card, controllable quick switches, shortcuts, devices, wireless debugging and tools. */
export function Home({ state, run, go, wide, frequent = [] }: { state: AppState; run: Run; go: Go; wide: boolean; frequent?: { label: string; icon: string; onOpen: () => void }[] }) {
  const android = state.platform === 'android';
  const waiting = state.outbox.length;
  const unseen = state.received.length;
  const [qrShare, setQrShare] = useState(false);
  useEffect(() => {
    void window.meshdrop.qrShareStatus?.().then((s) => setQrShare(s.enabled), () => undefined);
  }, []);

  const tiles: Tile[] = [
    { id: 'send', title: t('Send Files'), hint: t('Files, folders, text'), icon: 'M4 12l16-8-6 16-2-7-8-1z', hue: 262, onOpen: () => go({ tab: 'Send' }) },
    { id: 'received', title: t('Receive'), hint: unseen ? (unseen === 1 ? t('1 item') : t('{n} items', { n: unseen })) : t('Your inbox'), icon: 'M12 4v11M7 10l5 5 5-5M5 20h14', hue: 200, onOpen: () => go({ tab: 'Received' }) },
    {
      id: 'clipboard', title: t('Send Clipboard'), hint: t('Copied text, links, to all online devices'), icon: 'M9 4h6v3H9zM7 6H5v14h14V6h-2', hue: 330,
      onOpen: () => void run(() => window.meshdrop.sendClipboard('all'), t('Clipboard sent')),
    },
    { id: 'voice', title: t('Voice Note'), hint: t('Record and send'), icon: 'M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3', hue: 15, onOpen: () => go({ tab: 'Send' }) },
    {
      id: 'continue', title: android ? t('Continue from PC') : t('Continue on Phone'), hint: android ? t('The page your PC browser shows, same spot') : state.handoff?.extension ? t('Open this page on phone, same spot') : t('Set up the browser extension'),
      icon: 'M4 6h10v12H4zM17 9h3v9h-6M14 12h6M17 9l3 3-3 3', hue: 160,
      onOpen: () =>
        android && window.meshdrop.handoffPull
          ? void run(async () => {
              const page = await window.meshdrop.handoffPull!();
              return page ? t('Opening {page}', { page }) : t('Nothing open in the PC browser right now.');
            })
          : go({ sub: 'Continue' }),
    },
    { id: 'remote', title: android ? t('Remote Control') : t('Remote'), hint: android ? t('Touchpad, keys, slides for your PC') : t('Find a device and view or reply to notifications from your phones'), icon: 'M7 3h10v18H7zM12 17h.01M10 7h4M9 11h6', hue: 280, onOpen: () => go({ sub: 'Remote' }) },
    { id: 'find', title: t('Find My Device'), hint: t('Ring a device, even on silent'), icon: 'M12 2a7 7 0 0 1 7 7c0 5-7 13-7 13S5 14 5 9a7 7 0 0 1 7-7zM12 7v4', hue: 0, onOpen: () => go({ sub: 'Remote' }) },
    ...(state.guest ? [{ id: 'guests', title: t('Guests'), hint: t('Share with nearby users'), icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0', hue: 45, onOpen: () => go({ sub: 'Guests' }) }] : []),
    ...(window.meshdrop.scanDocument
      ? [{
          id: 'scan', title: t('Scan to PDF'), hint: t('Photo of a page, as a PDF'), icon: 'M4 7V4h3M17 4h3v3M20 17v3h-3M7 20H4v-3M8 12h8', hue: 140,
          onOpen: () => go({ tab: 'Send' }),
        }]
      : []),
    ...(state.room ? [{ id: 'room', title: t('Room'), hint: state.room.active ? t('Open · {n} posts', { n: state.room.posts.length }) : t('One QR, a shared board'), icon: 'M3 21V9l9-6 9 6v12zM9 21v-6h6v6', hue: 170, onOpen: () => go({ sub: 'Guests' }) }] : []),
    ...(window.meshdrop.watchCreate
      ? [{ id: 'watch', title: t('Watch Party'), hint: (state.watch ?? []).length ? t('{n} room open', { n: (state.watch ?? []).length }) : t('Watch together with a 6-character code'), icon: 'M3 5h18v12H3zM8 21h8M10 9l5 3-5 3z', hue: 350, onOpen: () => go({ sub: 'Watch party' }) }]
      : []),
    ...(state.sync ? [{ id: 'sync', title: t('Sync & Backup'), hint: state.sync.folders.length === 1 ? t('1 folder synced') : t('{n} folders synced', { n: state.sync.folders.length }), icon: 'M4 12a8 8 0 0 1 14-5.3M20 4v4h-4M20 12a8 8 0 0 1-14 5.3M4 20v-4h4', hue: 190, onOpen: () => go({ sub: 'Sync' }) }] : []),
    ...(qrShare ? [{ id: 'qrshare', title: t('Share to Xiaomi'), hint: t('Swap files with Xiaomi phones (ShareMe)'), icon: 'M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4', hue: 20, onOpen: () => go({ sub: 'Share to Xiaomi' }) }] : []),
    { id: 'devices', title: t('Devices & Mesh'), hint: android ? t('Paired devices and mesh') : t('Paired devices, mesh hub and USB phone setup'), icon: 'M4 5h10v14H4zM16 9h4v10h-4M8 16h2', hue: 240, onOpen: () => go({ sub: 'Devices' }) },
    ...(android ? [{ id: 'withpc', title: t('With your PC'), hint: t('Second screen, phone on PC, mouse'), icon: 'M2 4h13v10H2zM6 18h5M8.5 14v4M17 7h5v13h-5zM19.5 17h.01', hue: 100, onOpen: () => go({ sub: 'With PC' }) }] : []),
    ...(!android && !WINDOWS && window.meshdrop.extendoStart ? [{ id: 'extendo', title: t('Extendo'), hint: t('Second screen'), icon: 'M3 5h12v9H3zM17 8h4v11h-9v-3', hue: 100, onOpen: () => go({ sub: 'Extendo' }) }] : []),
    ...(!android && !WINDOWS && window.meshdrop.deskLaunch ? [{ id: 'androiddesk', title: t('Android Desk & Mirroring'), hint: t('Phone desktop'), icon: 'M2 4h13v10H2zM6 18h5M8.5 14v4M17 7h5v13h-5zM19.5 17h.01', hue: 120, onOpen: () => go({ sub: 'Android Desk' }) }] : []),
    { id: 'transfers', title: t('Transfers'), hint: waiting ? t('{n} waiting', { n: waiting }) : t('History, unfinished sends'), icon: 'M7 4v14M3 14l4 4 4-4M17 20V6M13 10l4-4 4 4', hue: 30, onOpen: () => go({ sub: 'Transfers' }) },
    { id: 'settings', title: t('Settings'), hint: t('Name, notifications, options'), icon: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4', hue: 210, onOpen: () => go({ sub: 'Settings' }) },
  ];

  const tile = (x: Tile) => (
    <button key={x.id} className="tile" data-tile={x.id} style={{ '--h': x.hue } as CSSProperties} onClick={x.onOpen}>
      <span className="tile-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d={x.icon} />
        </svg>
      </span>
      <span className="tile-text">
        <span className="tile-title">{x.title}</span>
        <span className="tile-hint">{x.hint}</span>
      </span>
    </button>
  );

  return (
    <section className="home">
      <HubBanner state={state} />
      {state.ringing && (
        <div className="banner warn row space" role="alert">
          <span>{t('This device is ringing (Find my device).')}</span>
          <button className="primary" onClick={() => void run(() => window.meshdrop.ringStop())}>
            {t('Stop')}
          </button>
        </div>
      )}
      {(state.phoneNotes ?? []).length > 0 && (
        <button className="home-notes" onClick={() => go({ sub: 'Remote' })}>
          🔔 {(state.phoneNotes ?? []).length === 1 ? t('1 notification from your phone') : t('{n} notifications from your phone', { n: (state.phoneNotes ?? []).length })}
        </button>
      )}

      {/* Spotlight card for the primary device (with battery bar, health specs & instant controls) */}
      <DeviceSpotlight state={state} run={run} go={go} />

      {/* 2-column controllable dashboard: Quick shortcuts + Live feature controls */}
      <div className="home-dash">
        <div className="rcard">
          <div className="rcard-head">
            <h2>{t('Shortcuts')}</h2>
          </div>
          <div className="home-short-grid">
            {tiles.slice(0, 4).map(tile)}
          </div>
        </div>
        <QuickControls state={state} run={run} go={go} />
      </div>

      {frequent.length > 0 && (
        <nav className="frequent" aria-label={t('Most used')}>
          <span className="frequent-head">{t('Most used')}</span>
          <div className="frequent-row">
            {frequent.map((f) => (
              <button key={f.label} className="frequent-chip" onClick={f.onOpen}>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d={f.icon} />
                </svg>
                <span>{t(f.label)}</span>
              </button>
            ))}
          </div>
        </nav>
      )}

      <WirelessDebuggingCard state={state} run={run} />
      {wide && <Devices state={state} run={run} compact />}

      <h2 className="tools-head">{t('More tools')}</h2>
      <div className="tiles tools">{tiles.slice(4).map(tile)}</div>
    </section>
  );
}

/** Controllable live toggles right on Home: Shared clipboard, KVM, Webcam, Bluetooth, Notifications, Discovery. */
function QuickControls({ state, run, go }: { state: AppState; run: Run; go: Go }) {
  const android = state.platform === 'android';
  const [value, set] = useSettings(state, run);
  const phones = state.devices.filter((d) => d.trusted && d.role !== 'localsend' && d.role !== 'hub' && d.deviceType !== 'desktop' && d.deviceType !== 'headless');
  const firstPhone = (phones.find((p) => p.reach !== 'offline') ?? phones[0]) as DeviceView | undefined;

  const items: { id: string; label: string; page: PageId; on: boolean; toggle: (on: boolean) => void }[] = [
    { id: 'clip', label: t('Shared clipboard'), page: 'Clipboard', on: value.clipboardSync, toggle: (on) => set({ clipboardSync: on }) },
    ...(!android && value.kvm && state.kvm
      ? [{ id: 'kvm', label: t('Keyboard and mouse'), page: 'Keyboard and mouse' as PageId, on: value.kvm.on, toggle: (on: boolean) => set({ kvm: { ...value.kvm, on } }) }]
      : []),
    ...(!android && !WINDOWS
      ? [
          {
            id: 'webcam',
            label: t('Webcam'),
            page: 'Webcam' as PageId,
            on: !!value.webcam?.on,
            toggle: (on: boolean) => {
              const cur = value.webcam ?? { on: false, camera: 'back' as const, mirror: false, rotate: 0 as const };
              const deviceId = phones.some((p) => p.deviceId === cur.deviceId) ? cur.deviceId : firstPhone?.deviceId;
              set({ webcam: { ...cur, on, ...(deviceId ? { deviceId } : {}) } });
            },
          },
        ]
      : []),
    { id: 'bt', label: t('Bluetooth'), page: 'No Wi-Fi', on: value.bluetooth, toggle: (on) => set({ bluetooth: on }) },
    { id: 'noti', label: t('Notifications'), page: 'Notifications', on: value.notifications, toggle: (on) => set({ notifications: on }) },
    { id: 'disc', label: t('Finding devices'), page: 'Network', on: value.discovery, toggle: (on) => set({ discovery: on }) },
  ];

  return (
    <div className="rcard">
      <div className="rcard-head">
        <h2>{t('Quick controls')}</h2>
        <button className="link" onClick={() => go({ sub: 'General' })}>
          {t('All settings')} ›
        </button>
      </div>
      <div className="home-ctrl-grid">
        {items.map((x) => (
          <div key={x.id} className={`home-ctrl-item${x.on ? ' on' : ''}`}>
            <button className="quick-open" onClick={() => go({ sub: x.page })} aria-label={x.label}>
              <PageIcon id={x.page} />
              <span>{x.label}</span>
            </button>
            <Switch checked={x.on} label={x.label} onChange={x.toggle} />
          </div>
        ))}
      </div>
    </div>
  );
}
