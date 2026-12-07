import type { ReactNode } from 'react';
import type { AppState } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { KvmPhone } from '../components/Kvm.tsx';
import { t } from '../i18n.ts';

/**
 * The phone's "With your PC" page: everything a PC can do with this phone, one card each, with what
 * it needs here and one button to get there. Second screen (Extendo), the phone's apps on the PC
 * (Android Desk & Mirroring), the PC's mouse and keyboard, and camera and sound.
 */
export function WithPc({ state, run, onOpen }: { state: AppState; run: Run; onOpen: (p: 'Devices' | 'Remote' | 'Webcam' | 'Sound') => void }) {
  const pcs = state.devices.filter((d) => d.trusted && d.role !== 'localsend' && d.deviceType !== 'mobile');
  const online = pcs.filter((d) => d.reach !== 'offline');
  const act = (id: string) => () => void run(() => window.meshdrop.keepAliveAction!(id));
  const k = state.kvmPhone;
  return (
    <section className="withpc">
      {pcs.length === 0 ? (
        <div className="rcard withpc-none">
          <p>{t('Pair this phone with your PC first. Then everything on this page works with it.')}</p>
          <button className="primary" onClick={() => onOpen('Devices')}>
            {t('Connect to a PC')}
          </button>
        </div>
      ) : (
        <p className="muted withpc-pcs">
          {online.length > 0
            ? t('Ready with {name}', { name: online.map((d) => d.alias).join(', ') })
            : t('{name} is offline. Open MeshDrop on the PC.', { name: pcs.map((d) => d.alias).join(', ') })}
        </p>
      )}

      <Card
        icon="M3 5h12v9H3zM17 8h4v11h-9v-3"
        hue={100}
        title={t('Second screen')}
        text={t('Use this phone or tablet as a second monitor for the PC. Extendo shows it; start it on the PC too.')}
      >
        <button className="primary" onClick={act('extendo')}>
          {t('Open Extendo')}
        </button>
      </Card>

      <Card
        icon="M2 4h13v10H2zM6 18h5M8.5 14v4M17 7h5v13h-5zM19.5 17h.01"
        hue={150}
        title={t('This phone on the PC')}
        text={t("The PC runs this phone's apps in their own windows and mirrors its screen. Turn on Wireless debugging here (or plug in a USB cable), then open Android Desk & Mirroring on the PC.")}
      >
        <button className="primary" onClick={act('kvm-developer')}>
          {t('Wireless debugging settings')}
        </button>
      </Card>

      <Card
        icon="M3 6h12v8H3zM6 10h6M17 8a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM20 8v3"
        hue={260}
        title={t('PC mouse and keyboard')}
        text={t("Work this phone with the PC's mouse and keyboard.")}
        ok={k ? k.a11y && !k.a11yStopped : undefined}
      >
        {pcs.length > 0 && k ? (
          <div className="withpc-kvm">
            <KvmPhone state={state} run={run} pcs={pcs} />
          </div>
        ) : (
          <button onClick={() => onOpen('Remote')}>{t('Open')}</button>
        )}
      </Card>

      <Card
        icon="M23 7l-7 5 7 5V7zM1 5h15v14H1z"
        hue={330}
        title={t('Camera and sound')}
        text={t("Use this phone's camera as the PC's webcam, or play sound from one to the other.")}
      >
        <div className="row wrap">
          <button className="primary" onClick={() => onOpen('Webcam')}>
            {t('Webcam')}
          </button>
          <button onClick={() => onOpen('Sound')}>{t('Sound')}</button>
        </div>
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
