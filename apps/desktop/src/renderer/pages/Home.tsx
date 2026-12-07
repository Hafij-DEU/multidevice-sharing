import { useEffect, useState, type CSSProperties } from 'react';
import { DeviceDeck } from '../components/DeviceDeck.tsx';
import type { Settings as S } from '../../shared/api.ts';
import type { AppState } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { HubBanner } from '../components/HubBanner.tsx';
import { mark, t } from '../i18n.ts';
import { PageIcon, Switch, useSettings } from '../components/Kit.tsx';
import type { PageId } from '../registry.ts';
import { Devices } from './Devices.tsx';
import { openAndroidDesk } from './Remote.tsx';

const WINDOWS = /Windows NT/.test(navigator.userAgent);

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

/** The home page: what is going on, and every feature one tap away. */
export function Home({ state, run, go, wide, frequent = [] }: { state: AppState; run: Run; go: Go; wide: boolean; frequent?: { label: string; icon: string; onOpen: () => void }[] }) {
  const android = state.platform === 'android';
  const waiting = state.outbox.length;
  const unseen = state.received.length;
  // The Share to Xiaomi add-on gets a tile only once it is switched on in Settings.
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
    { id: 'remote', title: android ? t('Remote Control') : t('Remote'), hint: android ? t('Touchpad, keys, slides for your PC') : t('Control a device (experimental)'), icon: 'M7 3h10v18H7zM12 17h.01M10 7h4M9 11h6', hue: 280, onOpen: () => go({ sub: 'Remote' }) },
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
    { id: 'devices', title: t('Devices'), hint: android ? t('Paired devices') : t('Paired devices, set up a phone'), icon: 'M4 5h10v14H4zM16 9h4v10h-4M8 16h2', hue: 240, onOpen: () => go({ sub: 'Devices' }) },
    { id: 'mesh', title: t('Mesh'), hint: t('Reach your devices from anywhere'), icon: 'M5 12a2 2 0 1 0 0 .01M19 5a2 2 0 1 0 0 .01M19 19a2 2 0 1 0 0 .01M7 11l10-5M7 13l10 5', hue: 300, onOpen: () => go({ sub: 'Mesh' }) },
    ...(android ? [{ id: 'extendo', title: t('Second Screen'), hint: 'Extendo', icon: 'M3 5h12v9H3zM17 8h4v11h-9v-3', hue: 100, onOpen: () => void run(() => window.meshdrop.keepAliveAction!('extendo')) }] : []),
    ...(!android && !WINDOWS && window.meshdrop.openAndroidDesk ? [{ id: 'androiddesk', title: t('Phone Desktop'), hint: 'Android Desk', icon: 'M2 4h13v10H2zM6 18h5M8.5 14v4M17 7h5v13h-5zM19.5 17h.01', hue: 120, onOpen: () => void run(openAndroidDesk) }] : []),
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
      {wide && (
        <header className="welcome">
          <h1>
            {t('Welcome to')} <span className="grad-text">MeshDrop</span>
          </h1>
          <p className="muted">{t('Fast • Secure • Local • No Internet Required')}</p>
        </header>
      )}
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
      <h2 className="tools-head">{t('Your devices')}</h2>
      <DeviceDeck state={state} run={run} onPair={() => go({ sub: 'Devices' })} />
      <div className="tiles">{tiles.slice(0, 8).map(tile)}</div>
      <QuickSwitches state={state} run={run} go={go} />
      {wide && <Devices state={state} run={run} compact />}
      <h2 className="tools-head">{t('More tools')}</h2>
      <div className="tiles tools">{tiles.slice(8).map(tile)}</div>
    </section>
  );
}

/** The switches people flip most, right on Home (each also has its page: the arrow opens it). */
const QUICK: [keyof S, string, PageId][] = [
  ['clipboardSync', mark('Shared clipboard'), 'Clipboard'],
  ['discovery', mark('Finding devices'), 'Network'],
  ['bluetooth', mark('Bluetooth'), 'No Wi-Fi'],
  ['notifications', mark('Notifications'), 'Notifications'],
];
function QuickSwitches({ state, run, go }: { state: AppState; run: Run; go: Go }) {
  const [value, set] = useSettings(state, run);
  return (
    <section className="quick" aria-label={t('Quick switches')}>
      <div className="quick-head">
        <h2>{t('Quick switches')}</h2>
        <button className="link" onClick={() => go({ sub: 'General' })}>
          {t('All settings')} ›
        </button>
      </div>
      <div className="quick-row">
        {QUICK.map(([k, label, page]) => (
          <div key={k} className="quick-item">
            <button className="quick-open" onClick={() => go({ sub: page })} aria-label={t(label)}>
              <PageIcon id={page} />
              <span>{t(label)}</span>
            </button>
            <Switch checked={value[k] as boolean} label={t(label)} onChange={(on) => set({ [k]: on } as Partial<S>)} />
          </div>
        ))}
      </div>
    </section>
  );
}
