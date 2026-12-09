import { useState, type ReactNode } from 'react';
import type { AppState } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { t } from '../i18n.ts';

type ExtendoHost = { name: string; host: string; port: number };
type ExtendoBridge = {
  extendoScan?: () => Promise<ExtendoHost[]>;
  extendoLaunch?: (host: string, port: number, name: string) => Promise<boolean>;
};

/**
 * The phone's "Mirror" (With your PC) page: streamlined to PC connection (Wi-Fi / USB),
 * Android Desk wireless debugging, and inbuilt Second Screen (Extendo).
 */
export function WithPc({ state, run, onOpen }: { state: AppState; run: Run; onOpen: (p: 'Devices' | 'Remote' | 'Webcam' | 'Sound') => void }) {
  const pcs = state.devices.filter((d) => d.trusted && d.role !== 'localsend' && d.deviceType !== 'mobile');
  const online = pcs.filter((d) => d.reach !== 'offline');
  const act = (id: string) => () => void run(() => window.meshdrop.keepAliveAction!(id));
  const ext = window.meshdrop as ExtendoBridge;
  const [hosts, setHosts] = useState<ExtendoHost[]>([]);
  const [scanning, setScanning] = useState(false);

  const scanWifi = () => {
    if (!ext.extendoScan) return;
    setScanning(true);
    void run(async () => {
      try {
        const list = await ext.extendoScan!();
        setHosts(list);
        if (list.length === 1) {
          const h = list[0]!;
          await ext.extendoLaunch?.(h.host, h.port, h.name);
          return t('Connecting to {name}…', { name: h.name });
        }
        return list.length > 0 ? t('Found {n} PC(s)', { n: list.length }) : t('No Extendo host found on Wi-Fi. Start Extendo on your PC first.');
      } finally {
        setScanning(false);
      }
    });
  };

  const connectHost = (host: string, port: number, name: string) =>
    void run(async () => {
      await ext.extendoLaunch?.(host, port, name);
    });

  return (
    <section className="withpc">
      <Card
        icon="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"
        hue={220}
        title={t('PC connection')}
        text={
          online.length > 0
            ? t('Connected over Wi-Fi or USB with {name}.', { name: online.map((d) => d.alias).join(', ') })
            : pcs.length > 0
              ? t('{name} is offline. Reconnect over Wi-Fi or plug in a USB cable.', { name: pcs.map((d) => d.alias).join(', ') })
              : t('Connect this phone to your PC over Wi-Fi or USB cable first.')
        }
        ok={online.length > 0}
      >
        <button className="primary" onClick={() => onOpen('Devices')}>
          {online.length > 0 ? t('Manage PCs') : t('Reconnect to PC')}
        </button>
      </Card>

      <Card
        icon="M2 4h13v10H2zM6 18h5M8.5 14v4M17 7h5v13h-5zM19.5 17h.01"
        hue={150}
        title={t('Android Desk & Mirroring')}
        text={t('Mirror this phone or open its apps on your PC. Turn on Wireless debugging over Wi-Fi, or connect a USB cable.')}
      >
        <button className="primary" onClick={act('kvm-developer')}>
          {t('Wireless debugging settings')}
        </button>
      </Card>

      <Card
        icon="M3 5h12v9H3zM17 8h4v11h-9v-3"
        hue={100}
        title={t('Second screen (Built-in)')}
        text={t('Use this phone or tablet directly as a second monitor for your PC over Wi-Fi or USB cable—no separate app needed.')}
      >
        <div className="row wrap" style={{ gap: 8 }}>
          <button className="primary" disabled={scanning} onClick={scanWifi}>
            {scanning ? t('Scanning Wi-Fi…') : t('Connect via Wi-Fi')}
          </button>
          <button onClick={() => connectHost('127.0.0.1', 41955, 'USB')}>
            {t('Connect via USB')}
          </button>
        </div>
        {hosts.length > 0 && (
          <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
            {hosts.map((h) => (
              <button key={`${h.host}:${h.port}`} onClick={() => connectHost(h.host, h.port, h.name)}>
                {h.name} ({h.host})
              </button>
            ))}
          </div>
        )}
      </Card>
    </section>
  );
}

function Card({ icon, hue, title, text, ok, children }: { icon: string; hue: number; title: string; text: string; ok?: boolean; children: ReactNode }) {
  return (
    <div className="rcard withpc-card" style={{ '--h': hue } as React.CSSProperties}>
      <div className="withpc-head">
        <span className="withpc-ico" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d={icon} />
          </svg>
        </span>
        <h2>{title}</h2>
        {ok !== undefined && <span className={`withpc-chip${ok ? ' on' : ''}`}>{ok ? t('Ready') : t('Needs setup')}</span>}
      </div>
      <p className="muted">{text}</p>
      {children}
    </div>
  );
}
