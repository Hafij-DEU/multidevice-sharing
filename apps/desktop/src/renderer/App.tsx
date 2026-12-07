import { useCallback, useEffect, useRef, useState } from 'react';
import { BgArt } from './components/BgArt.tsx';
import type { AppState } from '../shared/api.ts';
import { Toasts, type ToastItem } from './components/Toast.tsx';
import { errorText } from './format.ts';
import { mark, t } from './i18n.ts';
import { GuestOffer } from './components/GuestOffer.tsx';
import { QuickPrefs } from './components/QuickPrefs.tsx';
import { Glyph, Intro, PageHead, PageIcon, useSettings } from './components/Kit.tsx';
import { Search } from './components/Search.tsx';
import { SETUP_EVENT, Setup, permissionsMissing, setupPending } from './components/Permissions.tsx';
import { GROUP_NAME, PAGE, PAGES, type PageId, type PageInfo } from './registry.ts';
import { Devices } from './pages/Devices.tsx';
import { Guests } from './pages/Guests.tsx';
import { Home } from './pages/Home.tsx';
import { Inbox } from './pages/Inbox.tsx';
import { Mesh } from './pages/Mesh.tsx';
import { PairedDevices } from './pages/PairedDevices.tsx';
import { AndroidDeskPage, ExtendoPage, KvmPage, Remote, SoundPage, WebcamPage } from './pages/Remote.tsx';
import { WatchParty } from './pages/WatchParty.tsx';
import { Handoff } from './pages/Handoff.tsx';
import { About, AppearancePage, ClipboardPage, FilesPage, GeneralPage, MAIN_SWITCH, NetworkPage, NoWifiPage, NotificationsPage } from './pages/Settings.tsx';
import { Sync } from './pages/Sync.tsx';
import { Transfers } from './pages/Transfers.tsx';
import { QrShare } from './pages/QrShare.tsx';

/** Home, Send, Received are tabs; every other page is a "sub" page (under More on a phone). */
type Tab = 'Home' | 'Send' | 'Received' | 'More';
type Sub = Exclude<PageId, 'Home' | 'Send' | 'Received'>;

const WIDE = matchMedia('(min-width: 860px)');
/** True while the window is wide enough for the sidebar layout (PC); false on phones. */
function useWide(): boolean {
  const [wide, setWide] = useState(WIDE.matches);
  useEffect(() => {
    const on = () => setWide(WIDE.matches);
    WIDE.addEventListener('change', on);
    return () => WIDE.removeEventListener('change', on);
  }, []);
  return wide;
}

/** How often each page was opened on this device (Home's "Most used" row); kept in this device's storage only. */
const USAGE_KEY = 'md.usage';
function readUsage(): Record<string, number> {
  try {
    const j = JSON.parse(localStorage.getItem(USAGE_KEY) ?? '{}') as unknown;
    return j && typeof j === 'object' ? (j as Record<string, number>) : {};
  } catch {
    return {};
  }
}
function countUse(page: string): Record<string, number> {
  const u = readUsage();
  u[page] = (u[page] ?? 0) + 1;
  try {
    localStorage.setItem(USAGE_KEY, JSON.stringify(u));
  } catch {
    /* private mode: the row just stays empty */
  }
  return u;
}

/** Runs an action; shows its error (or `ok`, or a string it returns) as a toast. Resolves undefined on error. */
export type Run = <T>(fn: () => Promise<T>, ok?: string) => Promise<T | undefined>;

/** Scrolls to the row or group the search picked and makes it glow for a moment. */
function flash(key: string): void {
  let tries = 0;
  const go = () => {
    const el = document.querySelector<HTMLElement>(`[data-find="${CSS.escape(key)}"]`);
    if (!el) {
      if (tries++ < 10) setTimeout(go, 60);
      return;
    }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  };
  setTimeout(go, 30);
}

/** One sub page: its head (with the main switch on settings pages), picture and body. */
function SubPage({ sub, state, run, back, onBack, go }: { sub: Sub; state: AppState; run: Run; back?: string; onBack?: () => void; go: (s: Sub) => void }) {
  const [value, set] = useSettings(state, run);
  const main = MAIN_SWITCH[sub];
  return (
    <div className={`subpage page-${sub.replace(/ /g, '-')}`}>
      <PageHead
        id={sub}
        back={back}
        onBack={onBack}
        toggle={main ? { checked: value[main[0]] as boolean, onChange: (on) => set({ [main[0]]: on }), label: main[1] } : undefined}
      />
      <Intro id={sub} />
      {sub === 'Remote' ? (
        <Remote state={state} run={run} />
      ) : sub === 'Keyboard and mouse' ? (
        <KvmPage state={state} run={run} />
      ) : sub === 'Android Desk' ? (
        <AndroidDeskPage run={run} />
      ) : sub === 'Extendo' ? (
        <ExtendoPage run={run} />
      ) : sub === 'Webcam' ? (
        <WebcamPage state={state} run={run} />
      ) : sub === 'Sound' ? (
        <SoundPage state={state} run={run} />
      ) : sub === 'Continue' ? (
        <Handoff state={state} run={run} />
      ) : sub === 'Watch party' ? (
        <WatchParty state={state} run={run} />
      ) : sub === 'Share to Xiaomi' ? (
        <QrShare state={state} run={run} />
      ) : sub === 'Devices' ? (
        <PairedDevices state={state} run={run} />
      ) : sub === 'Sync' ? (
        <Sync state={state} run={run} />
      ) : sub === 'Guests' ? (
        <Guests state={state} run={run} />
      ) : sub === 'Mesh' ? (
        <Mesh state={state} run={run} />
      ) : sub === 'Transfers' ? (
        <Transfers state={state} run={run} />
      ) : sub === 'About' ? (
        <section className="about sgroup-card sgroup-pad">
          <About />
        </section>
      ) : sub === 'General' ? (
        <GeneralPage state={state} run={run} />
      ) : sub === 'Appearance' ? (
        <AppearancePage />
      ) : sub === 'Files' ? (
        <FilesPage state={state} run={run} />
      ) : sub === 'Clipboard' ? (
        <ClipboardPage value={value} set={set} />
      ) : sub === 'Notifications' ? (
        <NotificationsPage state={state} value={value} set={set} go={go} />
      ) : sub === 'Network' ? (
        <NetworkPage state={state} run={run} value={value} set={set} />
      ) : (
        <NoWifiPage state={state} run={run} value={value} set={set} />
      )}
    </div>
  );
}

export function App() {
  const wide = useWide();
  const [tab, setTab] = useState<Tab>('Home');
  const [sub, setSub] = useState<Sub | null>(null);
  // Where a page's back step goes: Home when it was opened from Home, else the More list.
  const [backTo, setBackTo] = useState<'Home' | 'More'>('More');
  const [usage, setUsage] = useState(readUsage);
  const [setup, setSetup] = useState(setupPending);
  useEffect(() => {
    const on = () => setSetup(true);
    window.addEventListener(SETUP_EVENT, on);
    return () => window.removeEventListener(SETUP_EVENT, on);
  }, []);
  const open = (to: Tab, s: Sub | null = null, from: 'Home' | 'More' = 'More') => {
    setTab(to);
    setSub(s);
    setBackTo(from);
    if (s) setUsage(countUse(s));
    else if (to === 'Send' || to === 'Received') setUsage(countUse(to));
  };
  const openPage = (id: PageId, from: 'Home' | 'More' = 'More') =>
    id === 'Home' || id === 'Send' || id === 'Received' ? open(id) : open('More', id, from);
  const [state, setState] = useState<AppState | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const toast = useCallback((text: string, kind: ToastItem['kind']) => {
    const id = nextId.current++;
    setToasts((l) => [...l.slice(-3), { id, text, kind }]);
    setTimeout(() => setToasts((l) => l.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 3000);
  }, []);

  const run: Run = useCallback(
    async (fn, ok) => {
      try {
        const r = await fn();
        if (typeof r === 'string') toast(r, 'info');
        else if (ok) toast(ok, 'info');
        return r;
      } catch (x) {
        toast(errorText(x), 'error');
        return undefined;
      }
    },
    [toast],
  );

  // Android back button: the page steps back first (a page opened from Home → Home, a More page →
  // More, another tab → Home); only on Home itself does the app go to the background (MainActivity
  // asks window.__mdBack).
  const nav = useRef({ tab, sub, backTo });
  nav.current = { tab, sub, backTo };
  useEffect(() => {
    const w = window as unknown as { __mdBack?: () => boolean };
    w.__mdBack = () => {
      const { tab: cur, sub: s, backTo: b } = nav.current;
      // nav.current moves at once too: a second back before the next render must see this step.
      if (s !== null && b === 'More') {
        nav.current = { tab: cur, sub: null, backTo: b };
        setSub(null);
        return true;
      }
      if (cur !== 'Home' || s !== null) {
        nav.current = { tab: 'Home', sub: null, backTo: 'More' };
        open('Home');
        return true;
      }
      return false;
    };
    return () => {
      delete w.__mdBack;
    };
  }, []);

  // Android: its engine does not ask other devices for their battery, storage and signal (the
  // desktop's does), so the app asks: each online paired device, at most once a minute.
  const asked = useRef(new Map<string, number>());
  const devs = useRef(state?.devices);
  devs.current = state?.devices;
  useEffect(() => {
    if (state?.platform !== 'android') return;
    const tick = () => {
      const now = Date.now();
      for (const d of devs.current ?? []) {
        if (!d.trusted || d.reach === 'offline' || d.role === 'localsend' || d.role === 'addon') {
          asked.current.delete(d.deviceId); // asked again as soon as it is back
          continue;
        }
        if (now - (asked.current.get(d.deviceId) ?? 0) < 60_000) continue;
        asked.current.set(d.deviceId, now);
        window.meshdrop.appSend(d.deviceId, { kind: 'status' }).catch(() => {});
      }
    };
    tick();
    const timer = setInterval(tick, 10_000);
    return () => clearInterval(timer);
  }, [state?.platform]);

  // Files shared into MeshDrop (Android share menu, Files → Send with MeshDrop): show the Send page.
  useEffect(() => {
    if ((state?.sharedPending ?? 0) > 0) open('Send');
  }, [state?.sharedPending]);

  // Android: an invite link opened the app: show the Mesh page with it in the join box.
  useEffect(() => {
    if (state?.joinLink) open('More', 'Mesh');
  }, [state?.joinLink]);

  useEffect(() => {
    const off = window.meshdrop.onState(setState);
    const poll = () =>
      void window.meshdrop.getState().then(setState, () => {
        setTimeout(poll, 300); // the controller is still starting
      });
    poll();
    return off;
  }, []);

  /** The pages this device has (some need a platform part or an add-on switched on). */
  const has = (p: PageInfo): boolean =>
    !(p.id === 'Guests' && !state?.guest) &&
    !(p.id === 'Sync' && !state?.sync) &&
    !(p.id === 'Watch party' && !window.meshdrop.watchCreate) &&
    !(p.id === 'Share to Xiaomi' && !window.meshdrop.qrShareStatus) &&
    // Android Desk runs on a Linux PC; Extendo on the phone or tablet that becomes the second screen
    !(p.id === 'Android Desk' && (!window.meshdrop.openAndroidDesk || /Windows NT/.test(navigator.userAgent))) &&
    !(p.id === 'Extendo' && state?.platform !== 'android');
  const pages = PAGES.filter(has);
  const status = !state
    ? ''
    : state.mode === 'client-only'
      ? t('Receiving is handled by the MeshDrop background service')
      : state.error
        ? t('Not receiving')
        : state.receiving
          ? t('Receiving as {name}', { name: state.self.alias })
          : t('Receiving paused');
  const trusted = state ? state.devices.filter((d) => d.trusted && d.role !== 'localsend' && d.role !== 'addon') : [];
  const online = trusted.filter((d) => d.reach !== 'offline').length;
  const notes = (state?.phoneNotes ?? []).length;
  const missing = state ? permissionsMissing(state) : 0;
  const isActive = (id: PageId) => (id === 'Home' || id === 'Send' || id === 'Received' ? tab === id : tab === 'More' && sub === id);
  // Home's "Most used": the four pages opened most here (at least 3 times), only those this device shows.
  const shown = new Set<string>(pages.map((p) => p.id));
  const frequent = Object.entries(usage)
    .filter(([p, n]) => n >= 3 && shown.has(p))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([p]) => ({ label: PAGE[p as PageId].name, icon: PAGE[p as PageId].icon, onOpen: () => openPage(p as PageId, 'Home') }));

  const dot = (id: PageId) =>
    id === 'General' && missing > 0 ? <span className="nav-dot warn" aria-label={t('Needs attention')} /> :
    id === 'Remote' && notes > 0 ? <span className="nav-count">{notes}</span> :
    id === 'Transfers' && (state?.outbox.length ?? 0) > 0 ? <span className="nav-count">{state!.outbox.length}</span> :
    null;
  const navButton = (p: PageInfo, core = false) => (
    <button key={p.id} className={`nav-item${isActive(p.id) ? ' active' : ''}${core ? '' : ' side-only'}`} onClick={() => openPage(p.id)} aria-current={isActive(p.id) ? 'page' : undefined}>
      <PageIcon id={p.id} />
      <span className="nav-label">{t(p.name)}</span>
      {dot(p.id)}
    </button>
  );
  const groups = (['main', 'tools', 'devices', 'settings', 'end'] as const).map((g) => ({ g, list: pages.filter((p) => p.group === g) })).filter((x) => x.list.length > 0);
  const search = <Search pages={pages} onPick={(id, key) => { openPage(id); if (key) flash(key); }} />;

  return (
    <div className="app">
      <BgArt />
      <QuickPrefs className="qp-float" />
      <aside className="sidebar">
        <div className="brand">
          <span className="logo" aria-hidden="true" />
          <span className="brand-text">
            MeshDrop
            {state && (
              <span className="brand-status">
                <span className={`status-dot${state.receiving ? ' on' : ''}`} aria-hidden="true" />
                {online === 1 ? t('1 device online') : t('{n} devices online', { n: online })}
              </span>
            )}
          </span>
        </div>
        <div className="side-only side-search">{search}</div>
        <nav className="nav" aria-label={t('Pages')}>
          {groups.map(({ g, list }) => (
            <div key={g} className={`nav-group${g === 'main' ? '' : ' side-only'}`}>
              {GROUP_NAME[g] && <div className="nav-group-title">{t(GROUP_NAME[g])}</div>}
              {list.map((p) => navButton(p, g === 'main'))}
            </div>
          ))}
          <button className={`nav-item more-tab${tab === 'More' ? ' active' : ''}`} onClick={() => open('More')} aria-current={tab === 'More' && !sub ? 'page' : undefined}>
            <Glyph d="M5 12h.01M12 12h.01M19 12h.01" className="nav-icon dots" />
            <span>{t('More')}</span>
          </button>
        </nav>
        {state && <div className="side-only side-status muted">{status}</div>}
      </aside>
      <header className="appbar">
        <span className="brand">
          <span className="logo" aria-hidden="true" />
          MeshDrop
        </span>
        <QuickPrefs />
        <button className="icon-btn" aria-label={notes ? t('{n} notifications from your phone', { n: notes }) : t('Notifications')} onClick={() => open('More', 'Remote')}>
          <Glyph d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />
          {notes > 0 && <span className="icon-badge">{notes}</span>}
        </button>
        <button className="icon-btn" aria-label={t('Menu')} onClick={() => open('More')}>
          <Glyph d="M12 5h.01M12 12h.01M12 19h.01" className="dots" />
        </button>
      </header>
      <main className="content">
        {state?.error && (
          <div className="banner error" role="alert">
            {state.error}
          </div>
        )}
        {!state ? (
          <p className="muted">{t('Starting…')}</p>
        ) : tab === 'Home' ? (
          <Home state={state} run={run} wide={wide} frequent={frequent} go={(to) => ('tab' in to ? open(to.tab) : openPage(to.sub === 'Settings' ? 'General' : (to.sub as PageId), 'Home'))} />
        ) : tab === 'Send' ? (
          <Devices state={state} run={run} />
        ) : tab === 'Received' ? (
          <Inbox state={state} run={run} />
        ) : sub === null ? (
          <>
            <h1 className="page-title">{t('More')}</h1>
            <div className="more-search">{search}</div>
            {groups
              .filter(({ g }) => g !== 'main')
              .map(({ g, list }) => (
                <section key={g} className="more-group">
                  {GROUP_NAME[g] && <h2 className="sgroup-title">{t(GROUP_NAME[g])}</h2>}
                  <ul className="menu">
                    {list.map((p) => (
                      <li key={p.id}>
                        <button className="menu-item" onClick={() => open('More', p.id as Sub)}>
                          <PageIcon id={p.id} size="lg" />
                          <span className="menu-text">
                            <span className="menu-title">{t(p.name)}</span>
                            <span className="muted">{t(p.hint)}</span>
                          </span>
                          {dot(p.id)}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
          </>
        ) : (
          <SubPage
            key={sub}
            sub={sub}
            state={state}
            run={run}
            back={wide ? undefined : backTo === 'Home' ? mark('Home') : mark('More')}
            onBack={() => (backTo === 'Home' ? open('Home') : setSub(null))}
            go={(s) => open('More', s)}
          />
        )}
      </main>
      {state && setup && <Setup state={state} run={run} onDone={() => setSetup(false)} />}
      {state?.guest?.offers[0] && <GuestOffer key={state.guest.offers[0].id} offer={state.guest.offers[0]} run={run} />}
      <Toasts items={toasts} onClose={(id) => setToasts((l) => l.filter((x) => x.id !== id))} />
    </div>
  );
}
