// The building blocks every page is made of: a head (coloured icon, title, the line that says what the
// page does, and its main switch), the picture card, titled groups of rows, and rows (a label with a
// hint on the left, the control on the right). Settings rows save as soon as they change.
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import type { AppState, Settings as S } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { t } from '../i18n.ts';
import { PAGE, type PageId } from '../registry.ts';
import { PageArt, hasArt } from './PageArt.tsx';

export function Glyph({ d, className }: { d: string; className?: string }) {
  return (
    <svg className={className} aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

export function GoogleDriveLogo({ className }: { className?: string }) {
  return (
    <svg className={className} aria-hidden="true" viewBox="0 0 87.3 78" xmlns="http://www.w3.org/2000/svg">
      <path d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8h-27.5c0 1.55.4 3.1 1.2 4.5z" fill="#0066da" />
      <path d="m43.65 25-13.75-23.8c-1.35.8-2.5 1.9-3.3 3.3l-25.4 44a9.06 9.06 0 0 0 -1.2 4.5h27.5z" fill="#00ac47" />
      <path d="m73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5h-27.502l5.852 11.5z" fill="#ea4335" />
      <path d="m43.65 25 13.75-23.8c-1.35-.8-2.9-1.2-4.5-1.2h-18.5c-1.6 0-3.15.45-4.5 1.2z" fill="#00832d" />
      <path d="m59.8 53h-32.3l-13.75 23.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z" fill="#2684fc" />
      <path d="m73.4 26.5-12.7-22c-.8-1.4-1.95-2.5-3.3-3.3l-13.75 23.8 16.15 28h27.45c0-1.55-.4-3.1-1.2-4.5z" fill="#ffba00" />
    </svg>
  );
}

/** The coloured square with a page's icon (sidebar, More list, page head). */
export function PageIcon({ id, size = 'sm' }: { id: PageId; size?: 'sm' | 'md' | 'lg' }) {
  if (id === 'Google Drive') {
    return (
      <span className={`pico pico-${size} pico-gdrive`} aria-hidden="true">
        <GoogleDriveLogo />
      </span>
    );
  }
  const p = PAGE[id];
  return (
    <span className={`pico pico-${size}`} style={{ background: `linear-gradient(135deg, ${p.colors[0]}, ${p.colors[1]})` } as CSSProperties} aria-hidden="true">
      <Glyph d={p.icon} />
    </span>
  );
}

/** A switch (a checkbox drawn as one; role=switch for screen readers). */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (on: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <input
      type="checkbox"
      role="switch"
      className="switch"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

/** A status chip: On (green) or Needs attention (amber), or a text of its own. */
export function Chip({ ok, text }: { ok: boolean; text?: string }) {
  return <span className={`chip ${ok ? 'ok' : 'warn'}`}>{text ?? (ok ? t('On') : t('Needs attention'))}</span>;
}

// ---- pictures: shown until dismissed, remembered per page ------------------------------------------
const HIDDEN_KEY = 'md.introHidden';
function hiddenIntros(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
const introListeners = new Set<() => void>();
function setHidden(list: string[]): void {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(list));
  } catch {
    /* no storage: hidden until the window closes */
  }
  for (const f of introListeners) f();
}
/** Shows every page's picture again (Appearance). */
export function showAllIntros(): void {
  setHidden([]);
}
export function introsHidden(): number {
  return hiddenIntros().length;
}

/** The picture card: what this page does, drawn. */
export function Intro({ id, hint }: { id: PageId; hint?: string }) {
  if (!hasArt(id)) return null;
  const p = PAGE[id];
  return (
    <div className="intro" style={{ '--pa1': p.colors[0], '--pa2': p.colors[1] } as CSSProperties}>
      <PageArt id={id} />
      <div className="intro-text">
        <p className="intro-title">{t(p.name)}</p>
        <p className="muted">{t(hint ?? p.hint)}</p>
      </div>
    </div>
  );
}

/** A page's head: icon, title, what it does, and (optional) its main switch on the right. */
export function PageHead({ id, title, hint, back, onBack, toggle, extra }: {
  id: PageId;
  title?: string;
  hint?: string;
  back?: string;
  onBack?: () => void;
  toggle?: { checked: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean };
  extra?: ReactNode;
}) {
  const p = PAGE[id];
  const sub = hint ?? p.hint;
  return (
    <header className="phead">
      {back && onBack && (
        <button className="link phead-back" onClick={onBack}>
          ‹ {t(back)}
        </button>
      )}
      <div className="phead-main">
        <PageIcon id={id} size="md" />
        <div className="phead-text">
          <div className="phead-title">
            <h1>{t(title ?? p.name)}</h1>
            {toggle && (
              <label className={`phead-toggle${toggle.checked ? ' on' : ''}`}>
                <Switch checked={toggle.checked} onChange={toggle.onChange} label={t(toggle.label)} disabled={toggle.disabled} />
                <span className="phead-state">{toggle.checked ? t('On') : t('Off')}</span>
              </label>
            )}
          </div>
          {sub && <p className="muted">{t(sub)}</p>}
        </div>
        {extra}
      </div>
    </header>
  );
}

/** A titled group of rows (one card). `id` lets the in-page list and the search box jump to it. */
export function Group({ title, hint, children, find }: { title?: string; hint?: string; children: ReactNode; find?: string }) {
  return (
    <section className="sgroup" data-find={find ?? title}>
      {title && <h2 className="sgroup-title">{t(title)}</h2>}
      {hint && <p className="muted sgroup-hint">{hint}</p>}
      <div className="sgroup-card">{children}</div>
    </section>
  );
}

/** One row: label (+ hint) on the left, the control on the right. A switch row toggles from its text too. */
export function Row({ label, hint, children, find, stack, asLabel }: {
  label: string;
  hint?: ReactNode;
  children?: ReactNode;
  /** The search box's key for this row (default: the label). */
  find?: string;
  /** The control goes under the text (wide controls). */
  stack?: boolean;
  /** Clicking anywhere on the row hits its control (switch rows). */
  asLabel?: boolean;
}) {
  const body = (
    <>
      <span className="srow-text">
        <span className="srow-label">{t(label)}</span>
        {hint && <span className="srow-hint">{hint}</span>}
      </span>
      {children !== undefined && <span className="srow-ctl">{children}</span>}
    </>
  );
  const cls = `srow${stack ? ' stack' : ''}`;
  return asLabel ? (
    <label className={cls} data-find={find ?? label}>
      {body}
    </label>
  ) : (
    <div className={cls} data-find={find ?? label}>
      {body}
    </div>
  );
}

/**
 * The settings as they show (saved ones, plus a change on its way) and a setter that saves at once.
 * A failed save shows its error and puts the old value back.
 */
export function useSettings(state: AppState, run: Run): [S, (patch: Partial<S>) => void] {
  const [over, setOver] = useState<Partial<S>>({});
  const [saved, setSaved] = useState<{ from: S; value: S } | null>(null);
  const base = saved && saved.from === state.settings ? saved.value : state.settings;
  const value = { ...base, ...over } as S;
  const set = (patch: Partial<S>) => {
    const from = state.settings;
    setOver((o) => ({ ...o, ...patch }));
    void run(() => window.meshdrop.setSettings(patch)).then((r) => {
      setOver((o) => Object.fromEntries(Object.entries(o).filter(([k]) => !(k in patch))) as Partial<S>);
      if (r) setSaved({ from, value: r });
    });
  };
  return [value, set];
}

/** A row with a switch bound to one boolean setting. */
export function SettingSwitch({ k, label, hint, value, set, disabled }: {
  k: keyof S;
  label: string;
  hint?: string;
  value: S;
  set: (patch: Partial<S>) => void;
  disabled?: boolean;
}) {
  return (
    <Row label={label} hint={hint} asLabel>
      <Switch checked={value[k] as boolean} disabled={disabled} onChange={(on) => set({ [k]: on } as Partial<S>)} />
    </Row>
  );
}

/** A text box that saves when it loses focus or on Enter (not on every key). */
export function SaveField({ value, onSave, label, type = 'text', min, max, maxLength, className }: {
  value: string | number;
  onSave: (v: string) => void;
  label: string;
  type?: 'text' | 'number';
  min?: number;
  max?: number;
  maxLength?: number;
  className?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    if (draft !== String(value)) onSave(draft);
  };
  return (
    <input
      className={className}
      aria-label={t(label)}
      type={type}
      min={min}
      max={max}
      maxLength={maxLength}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setDraft(String(value));
      }}
    />
  );
}

/** A page made of groups, with a list of its groups on the left on a wide window (jumps to one). */
export function SectionedPage({ sections, children }: { sections: string[]; children: ReactNode }) {
  const [active, setActive] = useState(sections[0]);
  return (
    <div className={`spage${sections.length > 2 ? ' with-nav' : ''}`}>
      {sections.length > 2 && (
        <nav className="spage-nav" aria-label={t('Sections')}>
          {sections.map((s) => (
            <button
              key={s}
              className={active === s ? 'active' : ''}
              onClick={() => {
                setActive(s);
                document.querySelector(`.sgroup[data-find="${CSS.escape(s)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
            >
              {t(s)}
            </button>
          ))}
        </nav>
      )}
      <div className="spage-body">{children}</div>
    </div>
  );
}
