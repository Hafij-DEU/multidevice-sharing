import { useCallback, useEffect, useState } from 'react';
import type { AppState } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { fmtBytes, fmtTime } from '../format.ts';
import { t } from '../i18n.ts';

interface Entry {
  name: string;
  dir: boolean;
  size: number;
  mtime: number;
}

const DEV_KEY = 'md.fs.device';

/**
 * Device files: open a paired phone's or PC's folders and copy both ways, like a file manager. No QR or
 * code: the devices trust each other already (pairing), so a click opens them. The other side decides
 * with "Let my devices open my files" (and, on a phone, the one-time file access permission).
 */
export function DeviceFiles({ state, run }: { state: AppState; run: Run }) {
  const android = state.platform === 'android';
  const devices = state.devices.filter((d) => d.trusted && d.role !== 'localsend');
  const [dev, setDev] = useState<string>(() => localStorage.getItem(DEV_KEY) ?? '');
  const device = devices.find((d) => d.deviceId === dev) ?? devices.find((d) => d.reach !== 'offline') ?? devices[0];
  const [path, setPath] = useState<string>('');
  const [roots, setRoots] = useState<{ name: string; path: string }[]>([]);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string>('');
  const [busy, setBusy] = useState<string>('');
  const [hidden, setHidden] = useState(false);
  const [note, setNote] = useState('');
  const [edit, setEdit] = useState<{ kind: 'new' | 'rename'; name: string; from?: string } | null>(null);

  const load = useCallback(
    async (p: string) => {
      if (!device) return;
      setError('');
      setBusy(t('Opening…'));
      try {
        if (!p) {
          const r = await window.meshdrop.fsCall!(device.deviceId, { op: 'roots' });
          const rs = (r.roots ?? []) as { name: string; path: string }[];
          setRoots(rs);
          // one root (a phone without an SD card): straight into it
          if (rs.length === 1) {
            setPath(rs[0]!.path);
            const l = await window.meshdrop.fsCall!(device.deviceId, { op: 'list', path: rs[0]!.path });
            setEntries((l.entries ?? []) as Entry[]);
          } else {
            setPath('');
            setEntries(null);
          }
        } else {
          const l = await window.meshdrop.fsCall!(device.deviceId, { op: 'list', path: p });
          setPath(p);
          setEntries((l.entries ?? []) as Entry[]);
        }
      } catch (e) {
        setError(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
      } finally {
        setBusy('');
      }
    },
    [device?.deviceId],
  );

  useEffect(() => {
    setRoots([]);
    setEntries(null);
    setPath('');
    void load('');
  }, [device?.deviceId]);

  if (!window.meshdrop.fsCall) return <p className="muted">{t('Not available here.')}</p>;

  // Harbor Files when installed; else the PC's file manager, or (phone) this page with a hint
  const openApp = async () => {
    if (!device || !window.meshdrop.fsOpenApp) return;
    const how = await run(() => window.meshdrop.fsOpenApp!(device.deviceId));
    setNote(
      how === 'none'
        ? t('Harbor Files is not installed. Use the list below, or get Harbor Files from App Hub.')
        : how === 'old'
          ? t('Update Harbor Files to open devices from MeshDrop. Until then, use the list below.')
          : '',
    );
  };
  const pick = (id: string) => {
    localStorage.setItem(DEV_KEY, id);
    setDev(id);
  };
  const join = (name: string) => `${path.replace(/\/+$/, '')}/${name}`;
  const parts = path.split('/').filter(Boolean);
  const up = parts.length <= 1 ? (roots.length > 1 ? '' : null) : '/' + parts.slice(0, -1).join('/');
  const shown = (entries ?? [])
    .filter((e) => hidden || !e.name.startsWith('.'))
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) : a.dir ? -1 : 1));

  const open = async (e: Entry) => {
    if (e.dir) return load(join(e.name));
    if (!device) return;
    setBusy(t('Copying {name}…', { name: e.name }));
    const local = await run(() => window.meshdrop.fsGet!(device.deviceId, join(e.name)));
    setBusy('');
    if (local) await run(() => window.meshdrop.openFile(local));
  };
  const save = async (e: Entry) => {
    if (!device) return;
    setBusy(t('Copying {name}…', { name: e.name }));
    const local = await run(() => window.meshdrop.fsGet!(device.deviceId, join(e.name)), t('Saved in your received files'));
    setBusy('');
    if (local && !android) await run(() => window.meshdrop.reveal(local));
  };
  const upload = async () => {
    if (!device || !path) return;
    const files = await window.meshdrop.pickFiles();
    if (!files.length) return;
    setBusy(t('Copying {count} files…', { count: files.length }));
    await run(() => window.meshdrop.fsPut!(device.deviceId, path, files), t('Copied to {name}', { name: device.alias }));
    setBusy('');
    void load(path);
  };
  const remove = async (e: Entry) => {
    if (!device || !window.confirm(t('Delete "{name}" on {device}? This cannot be undone.', { name: e.name, device: device.alias }))) return;
    await run(() => window.meshdrop.fsCall!(device.deviceId, { op: 'delete', path: join(e.name) }), t('Deleted'));
    void load(path);
  };
  const commit = async () => {
    if (!device || !edit) return;
    const name = edit.name.trim();
    if (!name || name.includes('/') || name === '.' || name === '..') return setEdit(null);
    const ok =
      edit.kind === 'new'
        ? await run(() => window.meshdrop.fsCall!(device.deviceId, { op: 'mkdir', path: join(name) }))
        : edit.from === name
          ? {}
          : await run(() => window.meshdrop.fsCall!(device.deviceId, { op: 'rename', path: join(edit.from!), to: join(name) }));
    setEdit(null);
    if (ok) void load(path);
  };
  const editor = (
    <input
      className="dfiles-edit"
      autoFocus
      value={edit?.name ?? ''}
      aria-label={edit?.kind === 'new' ? t('New folder name') : t('New name')}
      onChange={(e) => setEdit(edit && { ...edit, name: e.target.value })}
      onKeyDown={(e) => {
        if (e.key === 'Enter') void commit();
        if (e.key === 'Escape') setEdit(null);
      }}
      onBlur={() => void commit()}
    />
  );

  return (
    <section className="dfiles">
      {android && state.fsAllowed === false && (
        <div className="rcard dfiles-perm">
          <p>{t("Your PC can open this phone's files once you allow it. Android asks once.")}</p>
          <button className="primary" onClick={() => void run(() => window.meshdrop.fsPermission!())}>
            {t('Allow file access')}
          </button>
        </div>
      )}

      {devices.length === 0 ? (
        <p className="muted">{t('Pair a device first. Then its files open here with one click.')}</p>
      ) : (
        <>
          <div className="dfiles-devs" role="radiogroup" aria-label={t('Device')}>
            {devices.map((d) => (
              <button
                key={d.deviceId}
                role="radio"
                aria-checked={d.deviceId === device?.deviceId}
                className={`dfiles-dev${d.deviceId === device?.deviceId ? ' on' : ''}${d.reach === 'offline' ? ' off' : ''}`}
                onClick={() => pick(d.deviceId)}
              >
                <span className="dfiles-dot" />
                {d.alias}
              </button>
            ))}
          </div>

          <div className="dfiles-bar">
            <button className="dfiles-ico" disabled={up === null || !!busy} onClick={() => up !== null && void load(up)} title={t('Up')} aria-label={t('Up')}>
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 19V5M5 12l7-7 7 7" />
              </svg>
            </button>
            <nav className="dfiles-crumbs" aria-label={t('Folder')}>
              {roots.length > 1 && (
                <button onClick={() => void load('')} className={!path ? 'on' : ''}>
                  {device?.alias}
                </button>
              )}
              {parts.map((p, i) => (
                <button key={i} onClick={() => void load('/' + parts.slice(0, i + 1).join('/'))} className={i === parts.length - 1 ? 'on' : ''}>
                  {p}
                </button>
              ))}
            </nav>
            <span className="dfiles-grow" />
            <label className="dfiles-hidden">
              <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
              {t('Hidden files')}
            </label>
            <button disabled={!path || !!busy} onClick={() => setEdit({ kind: 'new', name: t('New folder') })}>
              {t('New folder')}
            </button>
            <button className="primary" disabled={!path || !!busy} onClick={() => void upload()}>
              {t('Copy files here')}
            </button>
            {window.meshdrop.fsOpenApp && (
              <button onClick={() => void openApp()} title={t('Open in Harbor Files (or the file manager when it is not installed)')}>
                {t('Open in Harbor Files')}
              </button>
            )}
            <button className="dfiles-ico" disabled={!!busy} onClick={() => void load(path)} title={t('Refresh')} aria-label={t('Refresh')}>
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 12a8 8 0 0 1 14-5.3M20 4v4h-4M20 12a8 8 0 0 1-14 5.3M4 20v-4h4" />
              </svg>
            </button>
          </div>

          {note && <p className="muted dfiles-busy">{note}</p>}
          {busy && <p className="muted dfiles-busy">{busy}</p>}
          {error && (
            <div className="rcard dfiles-err">
              <p>{error}</p>
              <button onClick={() => void load(path)}>{t('Try again')}</button>
            </div>
          )}

          {!path && roots.length > 1 && (
            <div className="dfiles-list">
              {roots.map((r) => (
                <button key={r.path} className="dfiles-row" onClick={() => void load(r.path)}>
                  <Icon dir drive />
                  <span className="dfiles-name">{r.name}</span>
                </button>
              ))}
            </div>
          )}

          {path && entries && (
            <div className="dfiles-list" role="list">
              {edit?.kind === 'new' && (
                <div className="dfiles-row" role="listitem">
                  <Icon dir />
                  {editor}
                </div>
              )}
              {shown.length === 0 && !edit && <p className="muted dfiles-empty">{t('This folder is empty.')}</p>}
              {shown.map((e) => (
                <div key={e.name} className="dfiles-row" role="listitem">
                  {edit?.kind === 'rename' && edit.from === e.name ? (
                    <>
                      <Icon dir={e.dir} />
                      {editor}
                    </>
                  ) : (
                    <button className="dfiles-open" onClick={() => void open(e)} title={e.dir ? t('Open folder') : t('Open')}>
                      <Icon dir={e.dir} />
                      <span className="dfiles-name">{e.name}</span>
                      <span className="dfiles-meta">{e.dir ? '' : fmtBytes(e.size)}</span>
                      <span className="dfiles-meta dfiles-when">{e.mtime ? fmtTime(e.mtime) : ''}</span>
                    </button>
                  )}
                  <span className="dfiles-acts">
                    {!e.dir && (
                      <button onClick={() => void save(e)} title={t('Copy to this device')} aria-label={t('Copy to this device')}>
                        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M12 4v12M7 11l5 5 5-5M5 20h14" />
                        </svg>
                      </button>
                    )}
                    <button onClick={() => setEdit({ kind: 'rename', name: e.name, from: e.name })} title={t('Rename')} aria-label={t('Rename')}>
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4" />
                      </svg>
                    </button>
                    <button onClick={() => void remove(e)} title={t('Delete')} aria-label={t('Delete')}>
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
                      </svg>
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Icon({ dir, drive }: { dir?: boolean; drive?: boolean }) {
  return (
    <span className={`dfiles-icon${dir ? ' dir' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d={drive ? 'M3 7h18v10H3zM7 13h.01M11 13h6' : dir ? 'M3 6h6l2 2h10v11H3z' : 'M6 3h8l4 4v14H6zM14 3v4h4'} />
      </svg>
    </span>
  );
}
