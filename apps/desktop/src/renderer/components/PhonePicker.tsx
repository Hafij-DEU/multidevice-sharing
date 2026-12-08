// The phone row on top of Calls and Messages: every phone the PC can reach, one click picks it.
import { useEffect, useState } from 'react';
import type { AppState } from '../../shared/api.ts';
import { t } from '../i18n.ts';

export interface PickPhone {
  /** Stable key: the adb serial, or "mesh:<deviceId>" for a phone reached only over the mesh. */
  key: string;
  name: string;
  /** adb serial: calls, SMS and keys go through it. */
  serial?: string;
  /** Mesh device id: chat-app replies go through it. */
  deviceId?: string;
  link: 'wifi' | 'usb' | 'mesh';
  model?: string;
}

const PICK_KEY = 'md.phone.pick';

/** adb phones (named after the paired device with the same IP), then mesh phones without adb. */
export function phonesOf(state: AppState): PickPhone[] {
  const adb = (state.kvm?.adb ?? []).filter((d) => d.state === 'device');
  const mesh = state.devices.filter((d) => d.trusted && (d.deviceType === 'mobile' || d.deviceType === 'tablet'));
  const out: PickPhone[] = [];
  const used = new Set<string>();
  for (const a of adb) {
    const ip = a.serial.includes(':') ? a.serial.split(':')[0] : undefined;
    const target = state.settings.kvm?.targets.find((x) => x.serial === a.serial)?.deviceId;
    const bare = (h?: string) => h?.replace(/^::ffff:/, '');
    const model = a.model?.replace(/_/g, ' ').toLowerCase();
    const dev =
      mesh.find((d) => d.deviceId === target) ??
      (ip ? mesh.find((d) => bare(d.host) === ip) : undefined) ??
      // last resort: one mesh phone/tablet not matched yet whose name is the adb model
      (model ? mesh.find((d) => !used.has(d.deviceId) && d.alias.toLowerCase() === model) : undefined);
    if (dev) used.add(dev.deviceId);
    out.push({
      key: a.serial,
      name: dev?.alias ?? a.model?.replace(/_/g, ' ') ?? a.serial,
      serial: a.serial,
      deviceId: dev?.deviceId,
      link: ip ? 'wifi' : 'usb',
      model: a.model,
    });
  }
  for (const d of mesh) {
    if (used.has(d.deviceId)) continue;
    out.push({ key: `mesh:${d.deviceId}`, name: d.alias, deviceId: d.deviceId, link: 'mesh' });
  }
  return out;
}

/** The picked phone, remembered across Calls and Messages. */
export function usePickedPhone(phones: PickPhone[]): [PickPhone | undefined, (key: string) => void] {
  const [picked, setPicked] = useState<string>(() => {
    try {
      return localStorage.getItem(PICK_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const pick = (key: string) => {
    setPicked(key);
    try {
      localStorage.setItem(PICK_KEY, key);
    } catch {
      /* no storage */
    }
  };
  const phone = phones.find((p) => p.key === picked) ?? phones.find((p) => p.serial) ?? phones[0];
  return [phone, pick];
}

/** SIM state of each adb phone, read once per phone (undefined until known). */
export function useSims(phones: PickPhone[]): Record<string, boolean | undefined> {
  const [sims, setSims] = useState<Record<string, boolean | undefined>>({});
  const serials = phones.map((p) => p.serial).filter(Boolean).join('|');
  useEffect(() => {
    let live = true;
    for (const s of serials.split('|').filter(Boolean)) {
      if (!window.meshdrop.phoneQuickState) break;
      void window.meshdrop.phoneQuickState(s).then(
        (q) => live && setSims((m) => ({ ...m, [s]: q.sim })),
        () => undefined,
      );
    }
    return () => {
      live = false;
    };
  }, [serials]);
  return sims;
}

const ICON_PHONE = 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2';
const ICON_TAB = 'M4 3h16a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM11 17h2';

function isTablet(p: PickPhone): boolean {
  return /pad|tab/i.test(`${p.name} ${p.model ?? ''}`);
}

export function PhoneBar({
  phones,
  phone,
  onPick,
  sims,
  onRefresh,
}: {
  phones: PickPhone[];
  phone?: PickPhone;
  onPick: (key: string) => void;
  sims: Record<string, boolean | undefined>;
  onRefresh: () => void;
}) {
  return (
    <div className="pbar" role="radiogroup" aria-label={t('Phone')}>
      {phones.map((p) => {
        const sim = p.serial ? sims[p.serial] : undefined;
        const on = p.key === phone?.key;
        const sub =
          p.link === 'mesh' ? t('Mesh only') : p.link === 'usb' ? t('USB') : t('Wi-Fi');
        return (
          <button key={p.key} type="button" role="radio" aria-checked={on} className={`pbar-chip${on ? ' on' : ''}`} onClick={() => onPick(p.key)}>
            <span className="pbar-ico" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d={isTablet(p) ? ICON_TAB : ICON_PHONE} />
              </svg>
            </span>
            <span className="pbar-text">
              <span className="pbar-name">{p.name}</span>
              <span className="pbar-sub">
                {sub}
                {sim === true && <span className="pbar-tag ok">{t('SIM')}</span>}
                {sim === false && <span className="pbar-tag">{t('No SIM')}</span>}
              </span>
            </span>
          </button>
        );
      })}
      <button type="button" className="pbar-more" onClick={onRefresh} title={t('Look again')} aria-label={t('Look again')}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5" />
        </svg>
      </button>
    </div>
  );
}

/** One letter in a coloured circle, the same colour for the same name every time. */
export function Avatar({ name, size = 38 }: { name: string; size?: number }) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  const ch = /[\p{L}\p{N}]/u.exec(name)?.[0]?.toUpperCase() ?? '#';
  return (
    <span className="pav" style={{ width: size, height: size, background: `linear-gradient(135deg, hsl(${h} 70% 58%), hsl(${(h + 40) % 360} 70% 48%))` }} aria-hidden="true">
      {/^\+?\d/.test(name) ? '#' : ch}
    </span>
  );
}

/** "14:05" today, "Mon" this week, "3 Dec" before that. */
export function shortTime(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (now.getTime() - ms < 6 * 86400000) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}
