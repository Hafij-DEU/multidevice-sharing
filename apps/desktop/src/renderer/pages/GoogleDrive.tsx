import { useCallback, useEffect, useState } from 'react';
import type { GDriveFileView, GDriveStateView } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { fmtBytes, fmtTime } from '../format.ts';

type SubTab = 'browse' | 'transfers' | 'live' | 'setup';
interface Crumb { id: string; name: string }

const ANDROID_TOKEN_KEY = 'md.gdrive.token';

function HelpTip({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
      <button
        type="button"
        title={text}
        aria-label="What does this do?"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        style={{
          width: 20,
          height: 20,
          padding: 0,
          borderRadius: '50%',
          fontSize: 12,
          fontWeight: 700,
          lineHeight: '18px',
          textAlign: 'center',
          opacity: 0.85,
        }}
      >
        ?
      </button>
      {open && (
        <span
          role="note"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(false);
          }}
          style={{
            position: 'absolute',
            top: 26,
            left: 0,
            zIndex: 30,
            minWidth: 240,
            maxWidth: 320,
            padding: '8px 10px',
            borderRadius: 10,
            background: '#0f172a',
            color: '#f1f5f9',
            border: '1px solid rgba(148,163,184,0.35)',
            boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
            fontSize: 12,
            lineHeight: 1.45,
            fontWeight: 400,
            cursor: 'pointer',
          }}
        >
          {text}
        </span>
      )}
    </span>
  );
}

async function directList(token: string, parentId: string, search?: string): Promise<GDriveFileView[]> {
  const q = search?.trim()
    ? `trashed = false and name contains '${search.trim().replace(/'/g, "\\'")}'`
    : `'${parentId}' in parents and trashed = false`;
  const u = new URL('https://www.googleapis.com/drive/v3/files');
  u.searchParams.set('q', q);
  u.searchParams.set('pageSize', '200');
  u.searchParams.set('orderBy', 'folder,name_natural');
  u.searchParams.set('fields', 'files(id,name,mimeType,size,md5Checksum,modifiedTime)');
  const r = await fetch(u.toString(), { headers: { Authorization: `Bearer ${token}` } });
  const j = (await r.json()) as { files?: Array<Record<string, string>>; error?: { message?: string } };
  if (!r.ok) throw new Error(j.error?.message || `Drive error (${r.status})`);
  return (j.files ?? []).map((f) => ({
    id: f.id ?? '',
    name: f.name ?? '',
    mimeType: f.mimeType ?? '',
    size: Number(f.size ?? 0),
    md5Checksum: f.md5Checksum,
    modifiedTime: f.modifiedTime,
    isFolder: f.mimeType === 'application/vnd.google-apps.folder',
  }));
}

function fmtEta(remBytes: number, speedBps: number): string {
  if (!speedBps || speedBps <= 0 || remBytes <= 0) return '';
  const sec = Math.ceil(remBytes / speedBps);
  if (sec < 60) return `~${sec}s left`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return `~${min}m ${remSec}s left`;
  const hr = Math.floor(min / 60);
  return `~${hr}h ${min % 60}m left`;
}

function parentDirOf(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i > 0 ? p.slice(0, i) : p;
}

export function GoogleDrive({ run }: { run: Run }) {
  const desktopApi = window.meshdrop.gdriveState ? window.meshdrop : null;
  const [subTab, setSubTab] = useState<SubTab>('browse');
  const [gd, setGd] = useState<GDriveStateView | null>(null);
  const [crumbs, setCrumbs] = useState<Crumb[]>([{ id: 'root', name: 'My Drive' }]);
  const [files, setFiles] = useState<GDriveFileView[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [deleteAfter, setDeleteAfter] = useState(false);

  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [smallConc, setSmallConc] = useState(8);
  const [largeConc, setLargeConc] = useState(4);
  const [chunkMb, setChunkMb] = useState(64);
  const [wifiOnly, setWifiOnly] = useState(true);
  const [mountPath, setMountPath] = useState('');
  const [rcloneRemote, setRcloneRemote] = useState('gdrive:');
  const [androidToken, setAndroidToken] = useState(() => localStorage.getItem(ANDROID_TOKEN_KEY) ?? '');

  const currentFolder = crumbs[crumbs.length - 1]!;

  const refreshState = useCallback(async () => {
    if (!desktopApi?.gdriveState) return;
    const s = await desktopApi.gdriveState();
    setGd(s);
    setClientId((prev) => prev || s.config.clientId);
    setSmallConc(s.config.smallConcurrency);
    setLargeConc(s.config.largeConcurrency);
    setChunkMb(s.config.chunkSizeMb);
    setWifiOnly(s.config.wifiOnly !== false);
    setMountPath((prev) => prev || s.config.mountPath);
    setRcloneRemote((prev) => prev || s.config.rcloneRemote);
  }, [desktopApi]);

  const loadFiles = useCallback(
    async (folderId = currentFolder.id, q = search) => {
      setLoading(true);
      try {
        if (desktopApi?.gdriveList) {
          setFiles(await desktopApi.gdriveList(folderId, q));
        } else if (androidToken.trim()) {
          setFiles(await directList(androidToken.trim(), folderId, q));
        }
      } finally {
        setLoading(false);
      }
    },
    [desktopApi, currentFolder.id, search, androidToken],
  );

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  const isSignedIn = desktopApi ? Boolean(gd?.authenticated) : Boolean(androidToken.trim());

  useEffect(() => {
    if (isSignedIn) void loadFiles(currentFolder.id, search);
  }, [isSignedIn, currentFolder.id, loadFiles]);

  useEffect(() => {
    if (!desktopApi?.gdriveState) return;
    const active = gd?.transfers.some((t) => t.status === 'active');
    if (!active && subTab !== 'transfers' && subTab !== 'live') return;
    const id = setInterval(() => void desktopApi.gdriveState!().then(setGd).catch(() => {}), 1500);
    return () => clearInterval(id);
  }, [desktopApi, gd?.transfers, subTab]);

  const usagePct = gd && gd.quotaLimitBytes > 0 ? Math.min(100, (gd.quotaUsageBytes / gd.quotaLimitBytes) * 100) : 0;

  return (
    <section>
      <div className="row space" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <button className={subTab === 'browse' ? 'primary' : ''} onClick={() => setSubTab('browse')}>
            Online Drive
          </button>
          <button className={subTab === 'transfers' ? 'primary' : ''} onClick={() => setSubTab('transfers')}>
            Transfers {gd?.transfers.some((t) => t.status === 'active') ? '• Live' : ''}
          </button>
          {desktopApi && (
            <button className={subTab === 'live' ? 'primary' : ''} onClick={() => setSubTab('live')}>
              Live Sync ({gd?.liveRules.length ?? 0})
            </button>
          )}
          <button className={subTab === 'setup' ? 'primary' : ''} onClick={() => setSubTab('setup')}>
            Harbor Files & Setup
          </button>
        </div>
        {gd?.authenticated && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4, minWidth: 220 }}>
            <span className="muted" style={{ fontSize: 12 }}>
              <strong>{gd.accountEmail ?? 'Connected'}</strong> · {fmtBytes(gd.quotaUsageBytes)} / {fmtBytes(gd.quotaLimitBytes)} ({usagePct.toFixed(1)}%)
              {gd.totalFreedBytes > 0 ? ` · Freed ${fmtBytes(gd.totalFreedBytes)}` : ''}
            </span>
            <div style={{ width: '100%', height: 6, borderRadius: 999, background: 'rgba(148,163,184,0.2)', overflow: 'hidden' }}>
              <div style={{ width: `${usagePct}%`, height: '100%', background: 'linear-gradient(90deg,#3b82f6,#10b981)', transition: 'width 0.25s' }} />
            </div>
          </div>
        )}
      </div>

      {subTab === 'browse' && (
        <>
          {!isSignedIn ? (
            <div className="card">
              <p>
                <strong>Sign in with Google</strong> to browse all 5 TB online-only, run dual-lane parallel uploads, auto-resume 100–200 GB files
                across PC reboots, and free up local disk space.
              </p>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {desktopApi?.gdriveAuthStart && (
                  <button
                    className="primary"
                    onClick={() =>
                      void run(async () => {
                        await desktopApi.gdriveAuthStart!();
                        return 'Browser opened — sign in with Google, then click Refresh';
                      })
                    }
                  >
                    Connect Google Drive
                  </button>
                )}
                {desktopApi && (
                  <button onClick={() => void run(() => refreshState(), 'Refreshed')}>Refresh</button>
                )}
                <button onClick={() => setSubTab('setup')}>Setup & Harbor Files</button>
              </div>
            </div>
          ) : (
            <>
              <div className="row" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
                <input
                  className="grow"
                  placeholder="Search all 5 TB on Google Drive..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void run(() => loadFiles(currentFolder.id, search));
                  }}
                />
                <button onClick={() => void run(() => loadFiles(currentFolder.id, search))}>Search</button>
                {desktopApi?.gdriveUploadFolder && (
                  <span className="row" style={{ gap: 4 }}>
                    <button
                      className="primary"
                      onClick={() =>
                        void run(async () => {
                          const folder = await window.meshdrop.pickFolder();
                          if (!folder) return;
                          const destLabel = crumbs.map((c) => c.name).join(' / ');
                          const r = await desktopApi.gdriveUploadFolder!(folder, currentFolder.id, deleteAfter, destLabel);
                          await refreshState();
                          setSubTab('transfers');
                          return `Queued ${r.queued} file(s) into "${currentFolder.name}"${deleteAfter ? ' (will verify MD5 & free local space)' : ''}`;
                        })
                      }
                    >
                      Upload Folder Here
                    </button>
                    <HelpTip text="Uploads a local folder and all its subfolders into the Google Drive folder you currently have open, using fast parallel lanes." />
                  </span>
                )}
                {desktopApi?.gdriveUploadFile && (
                  <span className="row" style={{ gap: 4 }}>
                    <button
                      onClick={() =>
                        void run(async () => {
                          const picked = await window.meshdrop.pickFiles();
                          if (!picked.length) return;
                          const destLabel = crumbs.map((c) => c.name).join(' / ');
                          for (const p of picked) await desktopApi.gdriveUploadFile!(p, currentFolder.id, deleteAfter, destLabel);
                          await refreshState();
                          setSubTab('transfers');
                          return `Queued ${picked.length} reboot-safe file upload(s)`;
                        })
                      }
                    >
                      Upload Huge File(s)
                    </button>
                    <HelpTip text="Best for 100–200 GB files. Saves progress every chunk so if you shut down your PC, it resumes automatically from the exact byte when you boot back up." />
                  </span>
                )}
                {desktopApi?.gdriveCreateFolder && (
                  <button
                    onClick={() => {
                      const name = window.prompt('New folder name inside ' + currentFolder.name + ':');
                      if (!name?.trim()) return;
                      void run(async () => {
                        await desktopApi.gdriveCreateFolder!(name.trim(), currentFolder.id);
                        await loadFiles();
                        return `Created "${name.trim()}"`;
                      });
                    }}
                  >
                    New Folder
                  </button>
                )}
              </div>

              {desktopApi && (
                <div className="row" style={{ marginBottom: 10, gap: 8, alignItems: 'center' }}>
                  <label className="toggle" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input type="checkbox" checked={deleteAfter} onChange={(e) => setDeleteAfter(e.target.checked)} />
                    <span>Delete local offline copies after MD5 verification (keep online-only on Drive)</span>
                  </label>
                  <HelpTip text="After each file finishes uploading, MeshDrop checks its MD5 hash against Google Drive. Only when they match 100% does it delete the local copy to free up your disk." />
                </div>
              )}

              <div className="row space" style={{ marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
                <div className="row" style={{ gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="muted" style={{ fontSize: 12 }}>Upload target:</span>
                  {crumbs.map((c, idx) => (
                    <span key={c.id}>
                      {idx > 0 && ' / '}
                      <button className="link" onClick={() => setCrumbs(crumbs.slice(0, idx + 1))}>
                        {c.name}
                      </button>
                    </span>
                  ))}
                  <HelpTip text="Click any folder below (or New Folder) to open it first—uploads always go inside the folder shown here." />
                </div>
                <span className="muted">Online-only · {files.length} items</span>
              </div>

              {loading ? (
                <p className="muted">Loading Google Drive folder…</p>
              ) : files.length === 0 ? (
                <p className="muted">This folder is empty.</p>
              ) : (
                <ul className="list">
                  {files.map((f) => (
                    <li key={f.id} className="row space">
                      <span
                        className="grow"
                        style={{ cursor: f.isFolder ? 'pointer' : 'default', fontWeight: f.isFolder ? 600 : 400 }}
                        onClick={() => {
                          if (f.isFolder) {
                            setSearch('');
                            setCrumbs([...crumbs, { id: f.id, name: f.name }]);
                          }
                        }}
                      >
                        {f.isFolder ? '📁 ' : '📄 '}
                        {f.name}
                      </span>
                      <span className="muted">{f.isFolder ? 'Folder' : fmtBytes(f.size)}</span>
                      {!f.isFolder && desktopApi?.gdriveDownloadFile && (
                        <button
                          onClick={() =>
                            void run(async () => {
                              await desktopApi.gdriveDownloadFile!(f.id, f.name, f.size);
                              await refreshState();
                              setSubTab('transfers');
                              return `Started reboot-safe download: ${f.name}`;
                            })
                          }
                        >
                          Download
                        </button>
                      )}
                      {desktopApi?.gdriveTrash && (
                        <button
                          className="danger"
                          onClick={() => {
                            if (!window.confirm(`Move "${f.name}" to Google Drive Trash?`)) return;
                            void run(async () => {
                              await desktopApi.gdriveTrash!(f.id);
                              await loadFiles();
                              return `Moved "${f.name}" to Trash`;
                            });
                          }}
                        >
                          Trash
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}

      {subTab === 'transfers' && (
        <div>
          <div className="row space" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
            <p className="muted" style={{ margin: 0 }}>
              Large uploads and downloads persist across PC shutdowns and automatically resume from the exact byte when MeshDrop starts on boot.
            </p>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {desktopApi?.gdrivePauseAll && gd?.transfers.some((t) => t.status === 'active') && (
                <span className="row" style={{ gap: 4 }}>
                  <button onClick={() => void run(async () => setGd(await desktopApi.gdrivePauseAll!()), 'Paused all transfers')}>
                    Pause All
                  </button>
                  <HelpTip text="Temporarily pauses all active uploads and downloads. You can resume them later from the exact byte." />
                </span>
              )}
              {desktopApi?.gdriveResumeAll && gd?.transfers.some((t) => t.status === 'paused' || t.status === 'failed') && (
                <span className="row" style={{ gap: 4 }}>
                  <button className="primary" onClick={() => void run(async () => setGd(await desktopApi.gdriveResumeAll!()), 'Resumed all transfers')}>
                    Resume All
                  </button>
                  <HelpTip text="Resumes all paused or failed uploads and downloads cleanly in parallel." />
                </span>
              )}
              {desktopApi?.gdriveCancelAll && gd?.transfers.some((t) => t.status !== 'completed') && (
                <span className="row" style={{ gap: 4 }}>
                  <button
                    className="danger"
                    onClick={() => {
                      if (!window.confirm('Cancel and remove all active/queued uploads and downloads permanently?')) return;
                      void run(async () => {
                        setGd(await desktopApi.gdriveCancelAll!());
                        return 'Cancelled all active transfers';
                      });
                    }}
                  >
                    Cancel All
                  </button>
                  <HelpTip text="Permanently stops and removes all active, paused, or failed transfers from the queue." />
                </span>
              )}
            </div>
          </div>
          {!gd?.transfers.length ? (
            <p className="muted">No active or recent Drive transfers yet.</p>
          ) : (() => {
            const rank = (s: string) => (s === 'active' ? 0 : s === 'paused' ? 1 : s === 'failed' ? 2 : 3);
            const sorted = [...gd.transfers].sort((a, b) => rank(a.status) - rank(b.status));
            const batch = gd.transfers.filter((t) => t.status === 'active' || t.status === 'paused');
            const batchTotal = batch.reduce((s, t) => s + t.totalBytes, 0);
            const batchDone = batch.reduce((s, t) => s + t.doneBytes, 0);
            const batchSpeed = batch.reduce((s, t) => s + (t.status === 'active' ? t.speedBps : 0), 0);
            const batchPct = batchTotal > 0 ? Math.min(100, (batchDone / batchTotal) * 100) : 0;
            const batchEta = fmtEta(batchTotal - batchDone, batchSpeed);
            return (
              <>
                {batch.length > 0 && (
                  <div className="card" style={{ marginBottom: 12 }}>
                    <div className="row space" style={{ flexWrap: 'wrap', gap: 6 }}>
                      <strong>Overall Progress ({batch.length} remaining)</strong>
                      <span className="muted">
                        <strong>{batchPct.toFixed(1)}%</strong> · {fmtBytes(batchDone)} / {fmtBytes(batchTotal)}
                        {batchSpeed > 0 ? ` · ${fmtBytes(batchSpeed)}/s` : ''}
                        {batchEta ? ` · Total ${batchEta}` : ''}
                      </span>
                    </div>
                    <div style={{ width: '100%', height: 8, borderRadius: 999, background: 'rgba(148,163,184,0.2)', overflow: 'hidden', marginTop: 8 }}>
                      <div style={{ width: `${batchPct}%`, height: '100%', background: 'linear-gradient(90deg,#3b82f6,#10b981)', transition: 'width 0.25s' }} />
                    </div>
                  </div>
                )}
                <ul className="list">
                  {sorted.map((t) => {
                    const pct = t.totalBytes > 0 ? Math.min(100, (t.doneBytes / t.totalBytes) * 100) : t.status === 'completed' ? 100 : 0;
                    const eta = t.status === 'active' ? fmtEta(t.totalBytes - t.doneBytes, t.speedBps) : '';
                    return (
                      <li key={t.id} className="card" style={{ marginBottom: 8, opacity: t.status === 'completed' ? 0.72 : 1 }}>
                        <div className="row space" style={{ flexWrap: 'wrap', gap: 6 }}>
                          <strong>
                            [{t.direction.toUpperCase()}] {t.fileName}
                          </strong>
                          <span className="muted">
                            {t.status} · <strong>{pct.toFixed(1)}%</strong> ({fmtBytes(t.doneBytes)} / {fmtBytes(t.totalBytes)})
                            {t.speedBps > 0 ? ` · ${fmtBytes(t.speedBps)}/s` : ''}
                            {eta ? ` · ${eta}` : ''}
                          </span>
                        </div>
                        <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                          From: <code>{parentDirOf(t.localPath)}</code>
                          {t.driveFolderName ? <> → To: <strong>{t.driveFolderName}</strong></> : null}
                        </div>
                        <div style={{ width: '100%', height: 7, borderRadius: 999, background: 'rgba(148,163,184,0.2)', overflow: 'hidden', marginTop: 8 }}>
                          <div style={{ width: `${pct}%`, height: '100%', background: 'linear-gradient(90deg,#3b82f6,#10b981)', transition: 'width 0.25s' }} />
                        </div>
                        <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                          {t.message}
                          {t.deleteLocalAfter ? ' · Auto-delete local after MD5 verify' : ''}
                        </div>
                        <div className="row" style={{ marginTop: 8, gap: 6 }}>
                          {t.status === 'active' && desktopApi?.gdrivePause && (
                            <button onClick={() => void run(async () => setGd(await desktopApi.gdrivePause!(t.id)))}>Pause</button>
                          )}
                          {(t.status === 'paused' || t.status === 'failed') && desktopApi?.gdriveResume && (
                            <button className="primary" onClick={() => void run(async () => setGd(await desktopApi.gdriveResume!(t.id)))}>
                              Resume
                            </button>
                          )}
                          {desktopApi?.gdriveRemoveTransfer && (
                            <button onClick={() => void run(async () => setGd(await desktopApi.gdriveRemoveTransfer!(t.id)))}>Remove</button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            );
          })()}
        </div>
      )}

      {subTab === 'live' && desktopApi && (
        <div>
          <p className="muted">
            Watch local folders live and automatically sync new or modified files into a specific Google Drive folder (including catch-up on boot).
          </p>
          <div className="row" style={{ marginBottom: 12, gap: 8 }}>
            <button
              className="primary"
              disabled={!isSignedIn}
              onClick={() =>
                void run(async () => {
                  const localPath = await window.meshdrop.pickFolder();
                  if (!localPath) return;
                  const s = await desktopApi.gdriveLiveAdd!(localPath, currentFolder.id, currentFolder.name, deleteAfter);
                  setGd(s);
                  return `Watching ${localPath} → Drive "${currentFolder.name}"`;
                })
              }
            >
              Add Live Sync Folder → &ldquo;{currentFolder.name}&rdquo;
            </button>
            <HelpTip text="Watches a folder in real time. Whenever you add or edit a file inside it (or reboot your PC), MeshDrop automatically uploads the changes to that Google Drive folder." />
          </div>
          {!gd?.liveRules.length ? (
            <p className="muted">No live sync folders configured yet.</p>
          ) : (
            <ul className="list">
              {gd.liveRules.map((r) => (
                <li key={r.id} className="card" style={{ marginBottom: 8 }}>
                  <div className="row space">
                    <div>
                      <strong>{r.localPath}</strong>
                      <div className="muted" style={{ fontSize: 12 }}>
                        → Google Drive: {r.driveFolderName} {r.deleteLocalAfter ? '· Auto-free local space' : ''}
                      </div>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {r.lastStatus ?? 'Watching'}
                        {r.lastSyncAt ? ` · ${fmtTime(r.lastSyncAt)}` : ''}
                      </div>
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      <button onClick={() => void run(async () => setGd(await desktopApi.gdriveLiveSyncNow!(r.id)), 'Synced')}>
                        Sync now
                      </button>
                      <button className="danger" onClick={() => void run(async () => setGd(await desktopApi.gdriveLiveRemove!(r.id)), 'Stopped')}>
                        Remove
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {subTab === 'setup' && (
        <div className="card">
          {desktopApi ? (
            <>
              <h3 style={{ marginTop: 0 }}>Google Drive Account & Parallel Engine</h3>
              <p className="muted">
                OAuth is pre-configured—just click <strong>Connect Google Drive</strong> to sign in with any Google account.
              </p>
              <div className="row" style={{ gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
                <button
                  className="primary"
                  onClick={() =>
                    void run(async () => {
                      await desktopApi.gdriveAuthStart!();
                      return 'Sign in via browser, then click Refresh';
                    })
                  }
                >
                  Connect Google Drive
                </button>
                <button onClick={() => void run(() => refreshState(), 'Refreshed')}>Refresh</button>
                {gd?.authenticated && (
                  <button className="danger" onClick={() => void run(async () => setGd(await desktopApi.gdriveLogout!()), 'Signed out')}>
                    Sign Out
                  </button>
                )}
              </div>

              <div className="row" style={{ marginBottom: 10, gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <label className="row" style={{ gap: 4 }}>
                  Small workers:{' '}
                  <input type="number" min={1} max={16} value={smallConc} onChange={(e) => setSmallConc(Number(e.target.value))} style={{ width: 64 }} />
                  <HelpTip text="How many small files (< 5 MB) upload at the same time in parallel." />
                </label>
                <label className="row" style={{ gap: 4 }}>
                  Large streams:{' '}
                  <input type="number" min={1} max={8} value={largeConc} onChange={(e) => setLargeConc(Number(e.target.value))} style={{ width: 64 }} />
                  <HelpTip text="How many large files (>= 5 MB) upload simultaneously in parallel." />
                </label>
                <label className="row" style={{ gap: 4 }}>
                  Chunk MB:{' '}
                  <input type="number" min={4} max={64} step={4} value={chunkMb} onChange={(e) => setChunkMb(Number(e.target.value))} style={{ width: 64 }} />
                  <HelpTip text="Size of each resumable chunk (16–64 MB). Bigger chunks are faster on fast internet; progress is saved after every chunk." />
                </label>
                <label className="row" style={{ gap: 6, width: '100%' }}>
                  <input type="checkbox" checked={wifiOnly} onChange={(e) => setWifiOnly(e.target.checked)} />
                  <span>Unmetered Wi-Fi only (pause on phone hotspots &amp; cellular)</span>
                  <HelpTip text="On by default. Automatically pauses Drive uploads when connected to a phone hotspot or metered cellular network. Uncheck if you want to upload using mobile data." />
                </label>
                <button
                  onClick={() =>
                    void run(async () => {
                      const s = await desktopApi.gdriveSaveConfig!({
                        clientId,
                        clientSecret: clientSecret || undefined,
                        smallConcurrency: smallConc,
                        largeConcurrency: largeConc,
                        chunkSizeMb: chunkMb,
                        wifiOnly,
                        mountPath,
                        rcloneRemote,
                      });
                      setClientSecret('');
                      setGd(s);
                      return 'Google Drive settings saved';
                    })
                  }
                >
                  Save Performance Settings
                </button>
              </div>

              <hr />
              <h3>
                Harbor Files Virtual Drive{' '}
                <HelpTip text="Lets Harbor Files (or any file manager) browse and open all 5 TB of your online Google Drive without storing offline copies on your SSD." />
              </h3>
              <p className="muted">
                <strong>Option 1 — Built-in WebDAV (works immediately):</strong> Open{' '}
                <code>{gd?.config.webdavUrl ?? 'dav://127.0.0.1:47295/webdav/'}</code> in Harbor Files (or click <em>Google Drive (MeshDrop)</em> in Harbor Files&apos; sidebar).
              </p>
              <div className="row" style={{ marginBottom: 10, gap: 8 }}>
                <button
                  onClick={() => {
                    void navigator.clipboard?.writeText(gd?.config.webdavUrl ?? 'dav://127.0.0.1:47295/webdav/');
                  }}
                >
                  Copy WebDAV URL
                </button>
              </div>
              <p className="muted">
                <strong>Option 2 — Native FUSE Folder (rclone):</strong>{' '}
                {gd?.mount.rcloneInstalled ? 'rclone detected.' : 'Install rclone to mount as a native folder.'}
              </p>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input value={rcloneRemote} onChange={(e) => setRcloneRemote(e.target.value)} style={{ width: 110 }} />
                <input className="grow" value={mountPath} onChange={(e) => setMountPath(e.target.value)} />
                {gd?.mount.mounted ? (
                  <button className="danger" onClick={() => void run(async () => setGd(await desktopApi.gdriveMountStop!()), 'Unmounted')}>
                    Unmount
                  </button>
                ) : (
                  <button onClick={() => void run(async () => setGd(await desktopApi.gdriveMountStart!()), 'Mounted for Harbor Files')}>
                    Mount for Harbor Files
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <h3 style={{ marginTop: 0 }}>Android Google Drive Access</h3>
              <p className="muted">Paste a Google Drive OAuth access token to browse your 5 TB Drive directly from MeshDrop on Android.</p>
              <div className="row" style={{ gap: 8 }}>
                <input
                  className="grow"
                  type="password"
                  placeholder="ya29...."
                  value={androidToken}
                  onChange={(e) => setAndroidToken(e.target.value)}
                />
                <button
                  className="primary"
                  onClick={() => {
                    localStorage.setItem(ANDROID_TOKEN_KEY, androidToken.trim());
                    setSubTab('browse');
                  }}
                >
                  Save Token
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
