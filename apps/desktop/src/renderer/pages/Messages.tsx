// Messages: pick a phone on top, then its SMS conversations (left) and the open thread (right),
// plus replies to chat-app notifications that phone forwards over the mesh.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, PhoneNote } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { t } from '../i18n.ts';
import { errorText } from '../format.ts';
import { Avatar, PhoneBar, phonesOf, shortTime, usePickedPhone, useSims } from '../components/PhonePicker.tsx';

interface SmsItem {
  address: string;
  body: string;
  date: number;
  type: number;
}

interface Convo {
  address: string;
  items: SmsItem[];
  last: SmsItem;
}

type Open = { kind: 'sms'; address: string } | { kind: 'new' } | { kind: 'chat'; key: string } | null;

export function Messages({ state, run }: { state: AppState; run: Run }) {
  const phones = phonesOf(state);
  const [phone, pick] = usePickedPhone(phones);
  const sims = useSims(phones);
  // adb when the phone has it, else MeshDrop itself (the phone's SMS permission, no USB debugging)
  const serial = phone?.serial ?? (phone?.deviceId ? `mesh:${phone.deviceId}` : undefined);
  const sim = serial ? sims[serial] : undefined;
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<'sms' | 'chat'>('sms');
  const [sms, setSms] = useState<SmsItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Open>(null);
  const [to, setTo] = useState('');
  const [text, setText] = useState('');

  const load = (s: string | undefined) => {
    if (!s || !window.meshdrop.phoneSms) return setSms([]);
    setLoading(true);
    void window.meshdrop
      .phoneSms(s)
      .then(
        (r) => {
          setSms(r);
          setErr('');
        },
        (e: unknown) => {
          setSms([]);
          setErr(errorText(e));
        },
      )
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    void window.meshdrop.kvmAdbRefresh().catch(() => undefined);
  }, []);

  useEffect(() => {
    setOpen(null);
    setText('');
    load(serial);
  }, [serial]);

  const convos = useMemo<Convo[]>(() => {
    const by = new Map<string, SmsItem[]>();
    for (const m of sms) by.set(m.address, [...(by.get(m.address) ?? []), m]);
    return [...by.entries()]
      .map(([address, items]) => {
        const sorted = [...items].sort((a, b) => a.date - b.date);
        return { address, items: sorted, last: sorted[sorted.length - 1]! };
      })
      .sort((a, b) => b.last.date - a.last.date);
  }, [sms]);

  const notes = (state.phoneNotes ?? []).filter((n) => n.replyable && !!phone?.deviceId && n.from === phone.deviceId);
  const q = query.trim().toLowerCase();
  const shownConvos = q ? convos.filter((c) => c.address.toLowerCase().includes(q) || c.items.some((m) => m.body.toLowerCase().includes(q))) : convos;
  const shownNotes = q ? notes.filter((n) => `${n.app} ${n.title} ${n.text}`.toLowerCase().includes(q)) : notes;

  const send = (address: string) => {
    if (!serial || !address.trim() || !text.trim()) return;
    void run(async () => {
      await window.meshdrop.phoneSendSms!(serial, address.trim(), text.trim());
      setText('');
    }, t('Opened on phone'));
  };

  const openConvo = open?.kind === 'sms' ? convos.find((c) => c.address === open.address) : undefined;
  const openNote = open?.kind === 'chat' ? notes.find((n) => n.key === open.key) : undefined;

  return (
    <section className="modern-stack pmsg">
      {phones.length === 0 ? (
        <div className="rcard pempty">
          <p className="pempty-title">{t('No phone yet')}</p>
          <p className="muted">{t('Connect a phone by USB or pair Wireless debugging on Home to read and send SMS.')}</p>
          <button onClick={() => void run(() => window.meshdrop.kvmAdbRefresh())}>{t('Look again')}</button>
        </div>
      ) : (
        <>
          <PhoneBar phones={phones} phone={phone} onPick={pick} sims={sims} onRefresh={() => void run(() => window.meshdrop.kvmAdbRefresh())} />
          {serial && sim === false && (
            <p className="pnote">{t('{name} has no SIM. Messages it already holds still show here; sending SMS needs a phone with a SIM.', { name: phone!.name })}</p>
          )}
          {err && <p className="pnote">{err}</p>}
          <div className="pmsg-main">
            <aside className="pmsg-list">
              <div className="pmsg-tabs" role="tablist">
                <button role="tab" aria-selected={tab === 'sms'} className={tab === 'sms' ? 'on' : ''} onClick={() => setTab('sms')}>
                  {t('SMS')} <span className="pmsg-count">{convos.length}</span>
                </button>
                <button role="tab" aria-selected={tab === 'chat'} className={tab === 'chat' ? 'on' : ''} onClick={() => setTab('chat')}>
                  {t('Chat apps')} <span className="pmsg-count">{notes.length}</span>
                </button>
              </div>
              <div className="pmsg-tools">
                <input className="grow" type="search" placeholder={t('Search')} value={query} onChange={(e) => setQuery(e.target.value)} />
                {tab === 'sms' && (
                  <button className="primary" disabled={!serial} onClick={() => { setOpen({ kind: 'new' }); setTo(''); }} title={t('New message')}>
                    {t('New')}
                  </button>
                )}
              </div>
              <ul className="pmsg-items">
                {tab === 'sms' &&
                  (shownConvos.length === 0 ? (
                    <li className="pmsg-empty muted">
                      {!serial ? t('SMS needs USB or Wireless debugging.') : loading ? t('Loading…') : err ? err : t('No SMS messages loaded (Android may restrict SMS read over ADB on some phones).')}
                    </li>
                  ) : (
                    shownConvos.map((c) => (
                      <li key={c.address}>
                        <button className={`pmsg-item${open?.kind === 'sms' && open.address === c.address ? ' on' : ''}`} onClick={() => setOpen({ kind: 'sms', address: c.address })}>
                          <Avatar name={c.address} />
                          <span className="pmsg-item-text">
                            <span className="pmsg-item-top">
                              <strong>{c.address}</strong>
                              <span className="muted">{shortTime(c.last.date)}</span>
                            </span>
                            <span className="pmsg-snip muted">
                              {c.last.type === 2 ? `${t('You')}: ` : ''}
                              {c.last.body}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))
                  ))}
                {tab === 'chat' &&
                  (shownNotes.length === 0 ? (
                    <li className="pmsg-empty muted">{t('Chats from WhatsApp, Telegram and other apps show here when this phone forwards notifications.')}</li>
                  ) : (
                    shownNotes.map((n) => (
                      <li key={`${n.from}:${n.key}`}>
                        <button className={`pmsg-item${open?.kind === 'chat' && open.key === n.key ? ' on' : ''}`} onClick={() => setOpen({ kind: 'chat', key: n.key })}>
                          <Avatar name={n.title || n.app} />
                          <span className="pmsg-item-text">
                            <span className="pmsg-item-top">
                              <strong>{n.title}</strong>
                              <span className="muted">{shortTime(n.time)}</span>
                            </span>
                            <span className="pmsg-snip muted">
                              <span className="pmsg-app">{n.app}</span> {n.text}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))
                  ))}
              </ul>
              {tab === 'sms' && serial && (
                <button className="link pmsg-reload" disabled={loading} onClick={() => load(serial)}>
                  {loading ? t('Loading…') : t('Refresh')}
                </button>
              )}
            </aside>

            <div className="pmsg-thread">
              {open?.kind === 'new' && (
                <>
                  <div className="pmsg-head">
                    <p className="pmsg-head-title">{t('New message')}</p>
                  </div>
                  <div className="pmsg-to">
                    <span className="muted">{t('To')}</span>
                    <input className="grow" autoFocus placeholder={t('Phone number')} value={to} onChange={(e) => setTo(e.target.value)} />
                  </div>
                  <div className="pmsg-bubbles pmsg-blank muted">{t('Write below and press Send: the phone opens the message, ready to go.')}</div>
                  <Compose text={text} setText={setText} disabled={!serial || !to.trim()} onSend={() => send(to)} />
                </>
              )}
              {openConvo && serial && (
                <>
                  <div className="pmsg-head">
                    <Avatar name={openConvo.address} size={34} />
                    <p className="pmsg-head-title">{openConvo.address}</p>
                    <button
                      className="pmsg-call"
                      onClick={() => void run(() => window.meshdrop.phoneDial!(serial, openConvo.address), t('Calling {num}', { num: openConvo.address }))}
                    >
                      {t('Call')}
                    </button>
                  </div>
                  <Bubbles items={openConvo.items} />
                  <Compose text={text} setText={setText} disabled={!serial} onSend={() => send(openConvo.address)} />
                </>
              )}
              {openNote && <ChatThread note={openNote} run={run} />}
              {!open && (
                <div className="pmsg-blank">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
                  </svg>
                  <p className="pmsg-head-title">{phone?.name}</p>
                  <p className="muted">{t('Pick a conversation, or start a new one.')}</p>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function Bubbles({ items }: { items: SmsItem[] }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [items]);
  let day = '';
  return (
    <div className="pmsg-bubbles">
      {items.map((m, i) => {
        const d = new Date(m.date).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
        const sep = d !== day;
        day = d;
        return (
          <div key={`${m.date}-${i}`} className="pmsg-row-wrap">
            {sep && <p className="pmsg-day">{d}</p>}
            <div className={`pmsg-bubble ${m.type === 2 ? 'out' : 'in'}`}>
              <span>{m.body}</span>
              <time>{new Date(m.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
            </div>
          </div>
        );
      })}
      <div ref={end} />
    </div>
  );
}

function Compose({ text, setText, disabled, onSend }: { text: string; setText: (s: string) => void; disabled: boolean; onSend: () => void }) {
  return (
    <div className="pmsg-compose">
      <input
        className="grow"
        placeholder={t('Write a message…')}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && !disabled && text.trim() && onSend()}
      />
      <button className="primary" disabled={disabled || !text.trim()} onClick={onSend}>
        {t('Send')}
      </button>
    </div>
  );
}

function ChatThread({ note, run }: { note: PhoneNote; run: Run }) {
  const [reply, setReply] = useState('');
  return (
    <>
      <div className="pmsg-head">
        <Avatar name={note.title || note.app} size={34} />
        <p className="pmsg-head-title">{note.title}</p>
        <span className="pmsg-app">{note.app}</span>
      </div>
      <div className="pmsg-bubbles">
        <div className="pmsg-bubble in">
          <span>{note.text}</span>
          <time>{new Date(note.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
        </div>
      </div>
      <Compose
        text={reply}
        setText={setReply}
        disabled={false}
        onSend={() =>
          void run(async () => {
            await window.meshdrop.appSend(note.from, { kind: 'reply', key: note.key, text: reply });
            setReply('');
          }, t('Sent'))
        }
      />
    </>
  );
}
