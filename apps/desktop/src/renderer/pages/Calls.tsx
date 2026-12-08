// Calls: pick a phone on top, then its dial pad (left) and its call history (right).
import { useEffect, useMemo, useState } from 'react';
import type { AppState } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { t } from '../i18n.ts';
import { errorText } from '../format.ts';
import { Avatar, PhoneBar, phonesOf, shortTime, usePickedPhone, useSims } from '../components/PhonePicker.tsx';

interface CallEntry {
  number: string;
  name?: string;
  date: number;
  type: number;
  duration: number;
}

type Filter = 'all' | 'missed' | 'in' | 'out';

const KEYS: [string, string][] = [
  ['1', ''], ['2', 'ABC'], ['3', 'DEF'],
  ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'],
  ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'],
  ['*', ''], ['0', '+'], ['#', ''],
];

// Android CallLog types: 1 incoming, 2 outgoing, 3 missed, 5 rejected, 6 blocked.
const isMissed = (tp: number) => tp === 3 || tp === 5 || tp === 6;

function fmtDur(sec: number): string {
  if (!sec) return '';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

const ICON = {
  in: 'M16 2v6h6M22 2l-6 6',
  out: 'M22 8V2h-6M16 8l6-6',
  missed: 'M23 1l-6 6M17 1l6 6',
  call: 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z',
};

function Ico({ d, className }: { d: string; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export function Calls({ state, run }: { state: AppState; run: Run }) {
  const phones = phonesOf(state);
  const [phone, pick] = usePickedPhone(phones);
  const sims = useSims(phones);
  // adb when the phone has it, else MeshDrop itself (the phone's Phone permission, no USB debugging)
  const serial = phone?.serial ?? (phone?.deviceId ? `mesh:${phone.deviceId}` : undefined);
  const adbSerial = phone?.serial; // answer / hang up keys still need adb
  const sim = serial ? sims[serial] : undefined;
  const [err, setErr] = useState('');
  const [num, setNum] = useState('');
  const [calls, setCalls] = useState<CallEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');

  const load = (s: string | undefined) => {
    if (!s || !window.meshdrop.phoneCalls) return setCalls([]);
    setLoading(true);
    void window.meshdrop
      .phoneCalls(s)
      .then(
        (r) => {
          setCalls(r);
          setErr('');
        },
        (e: unknown) => {
          setCalls([]);
          setErr(errorText(e));
        },
      )
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    void window.meshdrop.kvmAdbRefresh().catch(() => undefined);
  }, []);

  useEffect(() => load(serial), [serial]);

  const dial = (target = num) => {
    if (!serial || !target.trim()) return;
    void run(() => window.meshdrop.phoneDial!(serial, target.trim()), t('Calling {num}', { num: target.trim() }));
  };

  const shown = calls.filter((c) =>
    filter === 'all' ? true : filter === 'missed' ? isMissed(c.type) : filter === 'in' ? c.type === 1 : c.type === 2,
  );

  // Most-called numbers first: a quick row like a favourites strip.
  const frequent = useMemo(() => {
    const by = new Map<string, { number: string; name?: string; n: number }>();
    for (const c of calls) {
      const e = by.get(c.number) ?? { number: c.number, name: c.name, n: 0 };
      e.n += 1;
      e.name ??= c.name;
      by.set(c.number, e);
    }
    return [...by.values()].sort((a, b) => b.n - a.n).slice(0, 6);
  }, [calls]);

  // Group the log by day, newest first.
  const days: { label: string; items: CallEntry[] }[] = [];
  for (const c of [...shown].sort((a, b) => b.date - a.date)) {
    const d = new Date(c.date);
    const today = new Date();
    const yest = new Date(Date.now() - 86400000);
    const label =
      d.toDateString() === today.toDateString()
        ? t('Today')
        : d.toDateString() === yest.toDateString()
          ? t('Yesterday')
          : d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
    const last = days[days.length - 1];
    if (last?.label === label) last.items.push(c);
    else days.push({ label, items: [c] });
  }

  const typeLabel = (tp: number) => (tp === 1 ? t('Incoming') : tp === 2 ? t('Outgoing') : isMissed(tp) ? t('Missed') : t('Call'));
  const typeIcon = (tp: number) => (tp === 1 ? ICON.in : tp === 2 ? ICON.out : ICON.missed);
  const typeClass = (tp: number) => (tp === 1 ? 'in' : tp === 2 ? 'out' : 'missed');

  if (phones.length === 0) {
    return (
      <section className="modern-stack">
        <div className="rcard pempty">
          <p className="pempty-title">{t('No phone yet')}</p>
          <p className="muted">{t('Connect a phone by USB or pair Wireless debugging on Home.')}</p>
          <button onClick={() => void run(() => window.meshdrop.kvmAdbRefresh())}>{t('Look again')}</button>
        </div>
      </section>
    );
  }

  return (
    <section className="modern-stack pcall">
      <PhoneBar phones={phones} phone={phone} onPick={pick} sims={sims} onRefresh={() => void run(() => window.meshdrop.kvmAdbRefresh())} />
      {serial && sim === false && (
        <p className="pnote">{t('{name} has no SIM, so it cannot place calls. Pick a phone with a SIM, or use its calling apps from Android Desk.', { name: phone!.name })}</p>
      )}
      {err && <p className="pnote">{err}</p>}

      <div className="pcall-main">
        <div className="rcard pcall-dial">
          <div className="pcall-num">
            <input
              aria-label={t('Phone number')}
              placeholder={t('Phone number')}
              value={num}
              onChange={(e) => setNum(e.target.value.replace(/[^\d+*#,;\s()-]/g, ''))}
              onKeyDown={(e) => e.key === 'Enter' && dial()}
            />
            {num && (
              <button type="button" className="pcall-back" onClick={() => setNum((v) => v.slice(0, -1))} aria-label={t('Backspace')}>
                <Ico d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM18 9l-6 6M12 9l6 6" />
              </button>
            )}
          </div>
          <div className="pcall-pad">
            {KEYS.map(([k, sub]) => (
              <button key={k} type="button" className="pcall-key" onClick={() => setNum((v) => v + k)}>
                <span>{k}</span>
                <small>{sub}</small>
              </button>
            ))}
          </div>
          <button type="button" className="pcall-go" disabled={!serial || !num.trim()} onClick={() => dial()} aria-label={t('Call')}>
            <Ico d={ICON.call} />
          </button>
          <div className="pcall-now">
            <span className="muted">{t('During a call')}</span>
            <button type="button" disabled={!adbSerial} onClick={() => void run(() => window.meshdrop.deskKey!(adbSerial!, 5))}>
              {t('Answer')}
            </button>
            <button type="button" className="danger" disabled={!adbSerial} onClick={() => void run(() => window.meshdrop.deskKey!(adbSerial!, 6))}>
              {t('End call')}
            </button>
          </div>
        </div>

        <div className="rcard pcall-log">
          {frequent.length > 0 && (
            <div className="pcall-fav">
              {frequent.map((f) => (
                <button key={f.number} type="button" className="pcall-fav-item" onClick={() => setNum(f.number)} title={f.number}>
                  <Avatar name={f.name || f.number} size={44} />
                  <span>{f.name || f.number}</span>
                </button>
              ))}
            </div>
          )}
          <div className="pcall-bar">
            <div className="pseg" role="tablist">
              {(
                [
                  ['all', t('All')],
                  ['missed', t('Missed')],
                  ['in', t('Incoming')],
                  ['out', t('Outgoing')],
                ] as [Filter, string][]
              ).map(([k, label]) => (
                <button key={k} role="tab" aria-selected={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>
                  {label}
                </button>
              ))}
            </div>
            {serial && (
              <button className="link" disabled={loading} onClick={() => load(serial)}>
                {loading ? t('Loading…') : t('Refresh')}
              </button>
            )}
          </div>
          {!serial ? (
            <p className="muted pcall-empty">{t('Calls need USB or Wireless debugging.')}</p>
          ) : days.length === 0 ? (
            <p className="muted pcall-empty">{loading ? t('Loading…') : err || t('No recent calls loaded.')}</p>
          ) : (
            <div className="pcall-days">
              {days.map((g) => (
                <div key={g.label}>
                  <p className="pcall-day">{g.label}</p>
                  <ul className="pcall-list">
                    {g.items.map((c, i) => (
                      <li key={`${c.number}-${c.date}-${i}`} className="pcall-row">
                        <Avatar name={c.name || c.number} />
                        <span className="pcall-who">
                          <strong className={isMissed(c.type) ? 'pcall-missed' : ''}>{c.name || c.number}</strong>
                          <span className="muted">
                            <Ico d={typeIcon(c.type)} className={`pcall-ti ${typeClass(c.type)}`} />
                            {typeLabel(c.type)}
                            {c.name ? ` · ${c.number}` : ''}
                            {fmtDur(c.duration) ? ` · ${fmtDur(c.duration)}` : ''}
                          </span>
                        </span>
                        <span className="muted pcall-time">{shortTime(c.date)}</span>
                        <button type="button" className="pcall-cb" onClick={() => dial(c.number)} aria-label={t('Call {num}', { num: c.number })} title={t('Call')}>
                          <Ico d={ICON.call} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
