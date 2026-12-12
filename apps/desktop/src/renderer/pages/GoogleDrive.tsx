import { useCallback, useEffect, useRef, useState } from 'react';
import type { GDriveFileView, GDriveStateView, GDriveTransferView, GDriveVerifyReportView } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { NewStamp } from '../components/ReleaseNotes.tsx';
import { DriveDestinationPicker } from '../components/DriveDestinationPicker.tsx';
import { fmtBytes, fmtTime, formatDriveUploadResult } from '../format.ts';

export type DriveSubTab = 'browse' | 'uploads' | 'downloads' | 'live' | 'history' | 'setup';
type SubTab = DriveSubTab;

import { fmtEta } from '../../shared/drive-summary.ts';
export { summarizeDrive } from '../../shared/drive-summary.ts';

interface Crumb { id: string; name: string }

const ANDROID_TOKEN_KEY = 'md.gdrive.token';
const ANDROID_REFRESH_KEY = 'md.gdrive.refresh';
type AndroidDriveJob = {
  id: string;
  direction: 'upload' | 'download';
  fileName: string;
  totalBytes: number;
  doneBytes: number;
  status: 'active' | 'paused' | 'completed' | 'failed';
  error?: string;
  verified?: boolean;
  verifiedAlgo?: string;
  rustEngine?: boolean;
};
type AndroidDriveBridge = {
  gdriveAndroidAuth?: () => Promise<{ accessToken?: string; refreshToken?: string; expiresIn?: number }>;
  gdriveAndroidRefresh?: (refreshToken: string) => Promise<{ accessToken?: string; expiresIn?: number }>;
  gdriveAndroidSetToken?: (accessToken: string, refreshToken: string) => Promise<boolean>;
  gdriveAndroidList?: (parentId: string, search: string) => Promise<GDriveFileView[]>;
  gdriveAndroidCreateFolder?: (name: string, parentId: string) => Promise<{ id: string; name: string }>;
  gdriveAndroidTransfers?: () => Promise<AndroidDriveJob[]>;
  gdriveAndroidUpload?: (uris: string[], parentId: string) => Promise<{ queued: number }>;
  gdriveAndroidDownload?: (fileId: string, fileName: string, size: number) => Promise<{ id: string; path: string }>;
  gdriveAndroidDownloadFolder?: (folderId: string, folderName: string) => Promise<{ queued: number; path: string }>;
  gdriveAndroidPause?: (id: string) => Promise<boolean>;
  gdriveAndroidResume?: (id: string) => Promise<boolean>;
  gdriveAndroidCancel?: (id: string) => Promise<boolean>;
  gdriveAndroidClearDone?: () => Promise<boolean>;
};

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



function parentDirOf(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i > 0 ? p.slice(0, i) : p;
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

const HIDE_DONE_KEY = 'md.gdrive.hideDoneBatches';

function BatchQueueView({
  direction,
  labelOverride,
  items,
  selectedBatch,
  onSelectBatch,
  onOpenHistory,
  onVerifyBatch,
  verifying,
  run,
  setGd,
}: {
  direction: 'upload' | 'download';
  labelOverride?: string;
  items: GDriveTransferView[];
  selectedBatch: string;
  onSelectBatch: (b: string) => void;
  onOpenHistory?: () => void;
  onVerifyBatch?: (localDir: string, driveFolderId: string, driveFolderName: string) => void;
  verifying?: boolean;
  run: Run;
  setGd: (s: GDriveStateView) => void;
}) {
  const desktopApi = window.meshdrop.gdriveState ? window.meshdrop : null;
  const [hideDoneFiles, setHideDoneFiles] = useState<boolean>(() => localStorage.getItem(HIDE_DONE_KEY) !== '0');
  const toggleHideDoneFiles = () => {
    setHideDoneFiles((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(HIDE_DONE_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  };
  const rank = (s: string) => (s === 'active' ? 0 : s === 'paused' ? 1 : s === 'failed' ? 2 : 3);

  // Group into distinct upload/download batches; only unfinished batches live on the active screen
  // (100% completed folders move automatically to the dedicated History tab)
  const batchMap = new Map<string, { id: string; name: string; priority: number; items: GDriveTransferView[] }>();
  for (const t of items) {
    const key = t.batchId || t.id;
    let entry = batchMap.get(key);
    if (!entry) {
      entry = { id: key, name: t.batchName || t.fileName, priority: t.priority ?? 0, items: [] };
      batchMap.set(key, entry);
    } else if ((t.priority ?? 0) > entry.priority) {
      entry.priority = t.priority ?? 0;
    }
    entry.items.push(t);
  }
  const batches = Array.from(batchMap.values()).sort((a, b) => {
    const aLive = a.items.some((x) => x.status === 'active' || x.status === 'paused' || x.status === 'failed') ? 0 : 1;
    const bLive = b.items.some((x) => x.status === 'active' || x.status === 'paused' || x.status === 'failed') ? 0 : 1;
    if (aLive !== bLive) return aLive - bLive;
    return b.priority - a.priority;
  });
  const completedBatches = batches.filter((b) => b.items.every((x) => x.status === 'completed'));
  const unfinishedBatches = batches.filter((b) => b.items.some((x) => x.status !== 'completed'));
  const unfinishedItems = unfinishedBatches.flatMap((b) => b.items);
  const activeTab = selectedBatch !== 'all' && unfinishedBatches.some((b) => b.id === selectedBatch) ? selectedBatch : 'all';
  const activeBatch = activeTab !== 'all' ? batchMap.get(activeTab) : undefined;
  const scopeItems = activeTab === 'all' ? unfinishedItems : activeBatch?.items ?? [];
  const completedInScope = scopeItems.filter((t) => t.status === 'completed').length;
  const visible = (hideDoneFiles ? scopeItems.filter((t) => t.status !== 'completed') : scopeItems)
    .slice()
    .sort((a, b) => rank(a.status) - rank(b.status) || (b.priority ?? 0) - (a.priority ?? 0));
  const [filePage, setFilePage] = useState(0);
  useEffect(() => setFilePage(0), [hideDoneFiles, activeTab]);
  const filesPerPage = 100;
  const lastFilePage = Math.max(0, Math.ceil(visible.length / filesPerPage) - 1);
  const currentFilePage = Math.min(filePage, lastFilePage);
  const setPrio = (batchId: string, batchName: string, prio: number) => {
    if (!desktopApi?.gdriveSetBatchPriority) return;
    const tag = prio > 0 ? 'High priority (uploading first)' : prio < 0 ? 'Low priority (background)' : 'Normal priority';
    void run(async () => setGd(await desktopApi.gdriveSetBatchPriority!(batchId, prio)), `${batchName}: ${tag}`);
  };

  const ongoing = scopeItems.filter((t) => t.status === 'active' || t.status === 'paused');
  // Sum across ALL files in the active batch(es) (completed + ongoing) so total size and progress never drop as files finish
  const totalBytes = scopeItems.reduce((s, t) => s + t.totalBytes, 0);
  const doneBytes = scopeItems.reduce((s, t) => s + (t.status === 'completed' ? t.totalBytes : t.doneBytes), 0);
  const speedBps = ongoing.reduce((s, t) => s + (t.status === 'active' ? t.speedBps : 0), 0);
  const pct = totalBytes > 0 ? Math.min(100, (doneBytes / totalBytes) * 100) : 0;
  const eta = fmtEta(totalBytes - doneBytes, speedBps);
  const label = labelOverride ?? (direction === 'upload' ? 'Upload' : 'Download');

  if (unfinishedBatches.length === 0) {
    return (
      <div className="card row space" style={{ flexWrap: 'wrap', gap: 8 }}>
        <p className="muted" style={{ margin: 0 }}>
          {completedBatches.length > 0
            ? `No active ${label.toLowerCase()}s right now. ${completedBatches.length} completed folder${completedBatches.length === 1 ? '' : 's'} moved to History.`
            : `No active ${label.toLowerCase()}s. Open Online Drive to start a fast parallel ${direction} (survives PC restarts automatically).`}
        </p>
        {completedBatches.length > 0 && onOpenHistory && (
          <button type="button" className="gdrive-btn-sm" onClick={onOpenHistory}>
            View History ({completedBatches.length})
          </button>
        )}
      </div>
    );
  }

  return (
    <div>
      {/* Per-batch tabs (active/paused folders only; finished folders live in History) */}
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
        <button className={activeTab === 'all' ? 'primary' : ''} onClick={() => onSelectBatch('all')}>
          All Active ({unfinishedItems.filter((t) => t.status !== 'completed').length})
        </button>
        {unfinishedBatches.map((b) => {
          const bActive = b.items.some((x) => x.status === 'active');
          const bPaused = !bActive && b.items.some((x) => x.status === 'paused');
          const bDone = b.items.filter((x) => x.status === 'completed').length;
          const prioBadge = b.priority > 0 ? '⚡ ' : b.priority < 0 ? '↓ ' : '';
          return (
            <button key={b.id} className={activeTab === b.id ? 'primary' : ''} onClick={() => onSelectBatch(b.id)}>
              {prioBadge}
              {b.name} ({bDone}/{b.items.length})
              {bActive ? ' • Live' : bPaused ? ' • Paused' : ''}
            </button>
          );
        })}
        <div className="row" style={{ marginInlineStart: 'auto', gap: 6 }}>
          {completedInScope > 0 && (
            <button
              type="button"
              className="gdrive-btn-sm"
              onClick={toggleHideDoneFiles}
              title="Hide or show individual completed files inside active batches"
            >
              {hideDoneFiles ? `Show ${completedInScope} done files` : `Hide done files (${completedInScope})`}
            </button>
          )}
          {completedBatches.length > 0 && onOpenHistory && (
            <button type="button" className="gdrive-btn-sm" onClick={onOpenHistory}>
              History ({completedBatches.length})
            </button>
          )}
        </div>
      </div>

      {/* Compact Overall / Batch summary bar */}
      <div className="card gdrive-summary-card">
        <div className="gdrive-summary-left">
          <div className="gdrive-summary-line">
            <strong>
              {activeTab === 'all' ? `Overall ${label} Progress` : `${label}: ${batchMap.get(activeTab)?.name}`}
            </strong>
            <span className="muted gdrive-summary-meta">
              {ongoing.length > 0 ? (
                <>
                  <strong>{pct.toFixed(1)}%</strong> · {fmtBytes(doneBytes)} / {fmtBytes(totalBytes)}
                  {speedBps > 0 ? ` · ${fmtBytes(speedBps)}/s` : ''}
                  {eta ? ` · ${eta}` : ''}
                </>
              ) : (
                `${visible.length} item(s) finished`
              )}
            </span>
          </div>
          {ongoing.length > 0 && (
            <div className="gdrive-slim-bar">
              <span style={{ width: `${Math.max(1.5, pct)}%` }} />
            </div>
          )}
        </div>

        <div className="row gdrive-summary-actions">
          {activeTab !== 'all' && activeBatch ? (
            <>
              {desktopApi?.gdriveSetBatchPriority && visible.some((t) => t.status !== 'completed') && (
                <div className="gdrive-prio-seg" role="group" aria-label="Batch priority">
                  <button
                    className={activeBatch.priority > 0 ? 'on' : ''}
                    onClick={() => setPrio(activeBatch.id, activeBatch.name, 2)}
                    title="Upload/download first (preempts lower-priority batches after current chunk)"
                  >
                    {activeBatch.priority > 0 ? '✓ High' : 'High'}
                  </button>
                  <button
                    className={activeBatch.priority === 0 ? 'on' : ''}
                    onClick={() => setPrio(activeBatch.id, activeBatch.name, 0)}
                  >
                    {activeBatch.priority === 0 ? '✓ Normal' : 'Normal'}
                  </button>
                  <button
                    className={activeBatch.priority < 0 ? 'on' : ''}
                    onClick={() => setPrio(activeBatch.id, activeBatch.name, -1)}
                  >
                    {activeBatch.priority < 0 ? '✓ Low' : 'Low'}
                  </button>
                </div>
              )}
              {desktopApi?.gdrivePauseBatch && visible.some((t) => t.status === 'active') && (
                <button className="gdrive-btn-sm" onClick={() => void run(async () => setGd(await desktopApi.gdrivePauseBatch!(activeTab)), `Paused ${activeBatch.name}`)}>
                  ⏸ Pause
                </button>
              )}
              {desktopApi?.gdriveResumeBatch && visible.some((t) => t.status === 'paused' || t.status === 'failed') && (
                <button className="primary gdrive-btn-sm" onClick={() => void run(async () => setGd(await desktopApi.gdriveResumeBatch!(activeTab)), `Resumed ${activeBatch.name}`)}>
                  ▶ Resume
                </button>
              )}
              {direction === 'upload' && desktopApi?.gdriveRemoveUploadBatch && (
                <button className="danger" type="button" onClick={() => void run(async () => {
                  const next = await desktopApi.gdriveRemoveUploadBatch!(activeTab, activeBatch.name);
                  if (!next) return;
                  setGd(next);
                  return 'Upload removed.';
                })}>Remove</button>
              )}
              {desktopApi?.gdriveCancelBatch && visible.some((t) => t.status !== 'completed') && (
                <button
                  className="danger gdrive-btn-sm"
                  onClick={() => {
                    if (!window.confirm(`Cancel only "${activeBatch.name}"? Other uploads/downloads will keep running.`)) return;
                    void run(async () => setGd(await desktopApi.gdriveCancelBatch!(activeTab)), `Cancelled ${activeBatch.name}`);
                  }}
                >
                  ✕ Cancel
                </button>
              )}
              {desktopApi?.gdriveClearCompleted && visible.every((t) => t.status === 'completed') && (
                <button
                  className="gdrive-btn-sm"
                  onClick={() =>
                    void run(async () => {
                      setGd(await desktopApi.gdriveClearCompleted!(direction, activeBatch.id));
                      onSelectBatch('all');
                    }, `Cleared completed batch "${activeBatch.name}" from list`)
                  }
                  title="Remove this finished folder from the transfer history list (does not delete any files)"
                >
                  Clear Finished
                </button>
              )}
              {direction === 'upload' && onVerifyBatch && (() => {
                const withRoot = activeBatch.items.find((x) => x.batchRootLocal && x.batchRootDriveId);
                if (!withRoot?.batchRootLocal || !withRoot.batchRootDriveId) return null;
                return (
                  <button
                    className="gdrive-btn-sm"
                    disabled={verifying}
                    onClick={() => onVerifyBatch(withRoot.batchRootLocal!, withRoot.batchRootDriveId!, activeBatch.name)}
                    title="Recursively verify every file in this local folder against Google Drive using SHA-256 checksums"
                  >
                    {verifying ? 'Verifying…' : '🛡️ Verify SHA-256'}
                  </button>
                );
              })()}
            </>
          ) : (
            <>
              {desktopApi?.gdrivePauseAll && visible.some((t) => t.status === 'active') && (
                <button className="gdrive-btn-sm" onClick={() => void run(async () => setGd(await desktopApi.gdrivePauseAll!()), 'Paused all')}>
                  ⏸ Pause All
                </button>
              )}
              {desktopApi?.gdriveResumeAll && visible.some((t) => t.status === 'paused' || t.status === 'failed') && (
                <button className="primary gdrive-btn-sm" onClick={() => void run(async () => setGd(await desktopApi.gdriveResumeAll!()), 'Resumed all')}>
                  ▶ Resume All
                </button>
              )}
              {desktopApi?.gdriveCancelAll && scopeItems.some((t) => t.status !== 'completed') && (
                <button
                  className="danger gdrive-btn-sm"
                  onClick={() => {
                    if (!window.confirm('Cancel all active/paused transfers?')) return;
                    void run(async () => setGd(await desktopApi.gdriveCancelAll!()), 'Cancelled all');
                  }}
                >
                  ✕ Cancel All
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Compact Batch Priority Queue card (All tab, 2+ unfinished batches) */}
      {activeTab === 'all' && desktopApi?.gdriveSetBatchPriority && unfinishedBatches.length > 1 && (
        <div className="card gdrive-prio-card">
          <div className="gdrive-prio-head">
            <strong>Batch Priority Queue</strong>
            <HelpTip text="Set any batch to High to upload/download it first. Lower-priority batches yield cleanly after their current chunk and auto-resume when it completes." />
          </div>
          <div className="gdrive-prio-list">
            {unfinishedBatches.map((b) => {
              const bDone = b.items.filter((x) => x.status === 'completed').length;
              const bTotalBytes = b.items.reduce((s, x) => s + x.totalBytes, 0);
              const bDoneBytes = b.items.reduce((s, x) => s + (x.status === 'completed' ? x.totalBytes : x.doneBytes), 0);
              const bPct = bTotalBytes > 0 ? Math.min(100, (bDoneBytes / bTotalBytes) * 100) : (bDone / Math.max(1, b.items.length)) * 100;
              const isLiveSync = b.id.startsWith('live:');
              return (
                <div key={b.id} className="gdrive-prio-row">
                  <button type="button" className="gdrive-prio-name" onClick={() => onSelectBatch(b.id)} title={`Open ${b.name} tab`}>
                    <span className="gdrive-prio-ico" aria-hidden="true">
                      {b.priority > 0 ? (
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
                        </svg>
                      ) : isLiveSync ? (
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M4 12a8 8 0 0 1 14-5.3M20 4v4h-4M20 12a8 8 0 0 1-14 5.3M4 20v-4h4" />
                        </svg>
                      ) : (
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                        </svg>
                      )}
                    </span>
                    <span className="gdrive-prio-label">
                      {b.name} ({bDone}/{b.items.length})
                    </span>
                  </button>

                  <span className="gdrive-prio-stats muted">
                    <strong>{bPct.toFixed(1)}%</strong> ({fmtBytes(bDoneBytes)} / {fmtBytes(bTotalBytes)})
                  </span>

                  <div className="gdrive-slim-bar gdrive-prio-bar" aria-label={`${bPct.toFixed(1)}%`}>
                    <span style={{ width: `${Math.max(2, bPct)}%` }} />
                  </div>

                  <div className="gdrive-prio-seg" role="group" aria-label={`Priority for ${b.name}`}>
                    <button className={b.priority > 0 ? 'on' : ''} onClick={() => setPrio(b.id, b.name, 2)}>
                      {b.priority > 0 ? '✓ High' : 'High'}
                    </button>
                    <button className={b.priority === 0 ? 'on' : ''} onClick={() => setPrio(b.id, b.name, 0)}>
                      {b.priority === 0 ? '✓ Normal' : 'Normal'}
                    </button>
                    <button className={b.priority < 0 ? 'on' : ''} onClick={() => setPrio(b.id, b.name, -1)}>
                      {b.priority < 0 ? '✓ Low' : 'Low'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Individual files in this tab (active at top, completed at bottom) */}
      <ul className="list">
        {visible.slice(currentFilePage * filesPerPage, (currentFilePage + 1) * filesPerPage).map((t) => {
          const fPct = t.totalBytes > 0 ? Math.min(100, (t.doneBytes / t.totalBytes) * 100) : t.status === 'completed' ? 100 : 0;
          const fEta = t.status === 'active' ? fmtEta(t.totalBytes - t.doneBytes, t.speedBps) : '';
          return (
            <li key={t.id} className="card" style={{ marginBottom: 8, opacity: t.status === 'completed' ? 0.72 : 1 }}>
              <div className="row space" style={{ flexWrap: 'wrap', gap: 6 }}>
                <span className="row" style={{ gap: 6, alignItems: 'center' }}>
                  <strong>{t.fileName}</strong>
                  {t.verified === 'sha256' && (
                    <span className="badge" style={{ background: 'rgba(16,185,129,0.16)', color: '#059669', fontSize: 11, fontWeight: 700 }} title={t.verifiedHash ? `SHA-256: ${t.verifiedHash}` : 'SHA-256 verified'}>
                      ✓ SHA-256
                    </span>
                  )}
                  {t.verified === 'md5' && (
                    <span className="badge" style={{ background: 'rgba(16,185,129,0.16)', color: '#059669', fontSize: 11, fontWeight: 700 }} title={t.verifiedHash ? `MD5: ${t.verifiedHash}` : 'MD5 verified'}>
                      ✓ MD5
                    </span>
                  )}
                  {t.verified === 'mismatch' && (
                    <span className="badge" style={{ background: 'rgba(239,68,68,0.16)', color: '#dc2626', fontSize: 11, fontWeight: 700 }}>
                      ✕ Checksum mismatch
                    </span>
                  )}
                </span>
                <span className="muted">
                  {t.status} · <strong>{fPct.toFixed(1)}%</strong> ({fmtBytes(t.doneBytes)} / {fmtBytes(t.totalBytes)})
                  {t.speedBps > 0 ? ` · ${fmtBytes(t.speedBps)}/s` : ''}
                  {fEta ? ` · ${fEta}` : ''}
                </span>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                {direction === 'upload' ? (
                  <>
                    From: <code>{parentDirOf(t.localPath)}</code>
                    {t.driveFolderName ? <> → To: <strong>{t.driveFolderName}</strong></> : null}
                  </>
                ) : (
                  <>
                    From: <strong>{t.driveFolderName || 'Google Drive'}</strong> → To: <code>{parentDirOf(t.localPath)}</code>
                  </>
                )}
              </div>
              <div style={{ width: '100%', height: 7, borderRadius: 999, background: 'rgba(148,163,184,0.2)', overflow: 'hidden', marginTop: 8 }}>
                <div style={{ width: `${fPct}%`, height: '100%', background: 'linear-gradient(90deg,#3b82f6,#10b981)', transition: 'width 0.25s' }} />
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
      {lastFilePage > 0 && (
        <div className="row">
          <button disabled={currentFilePage === 0} onClick={() => setFilePage(currentFilePage - 1)}>Previous files</button>
          <span>{currentFilePage + 1} / {lastFilePage + 1}</span>
          <button disabled={currentFilePage === lastFilePage} onClick={() => setFilePage(currentFilePage + 1)}>Next files</button>
        </div>
      )}
    </div>
  );
}

export function GoogleDrive({ run, initialTab }: { run: Run; initialTab?: { tab: DriveSubTab; seq: number } }) {
  const desktopApi = window.meshdrop.gdriveState ? window.meshdrop : null;
  const [subTab, setSubTab] = useState<SubTab>(initialTab?.tab ?? 'browse');
  useEffect(() => {
    if (initialTab?.tab) setSubTab(initialTab.tab);
  }, [initialTab?.seq, initialTab?.tab]);
  const [selectedUploadBatch, setSelectedUploadBatch] = useState('all');
  const [selectedDownloadBatch, setSelectedDownloadBatch] = useState('all');
  const [selectedSyncBatch, setSelectedSyncBatch] = useState('all');
  const [liveSyncSource, setLiveSyncSource] = useState<string | null>(null);
  const [historyFilter, setHistoryFilter] = useState<'all' | 'upload' | 'download' | 'live'>('all');
  const [expandedProofId, setExpandedProofId] = useState<string | null>(null);
  const [proofPage, setProofPage] = useState(0);
  const [gd, setDriveState] = useState<GDriveStateView | null>(null);
  const stateRevision = useRef<number | undefined>(undefined);
  const setGd = useCallback((next: GDriveStateView) => {
    if ((next.revision ?? 0) < (stateRevision.current ?? 0)) return;
    stateRevision.current = next.revision;
    setDriveState((previous) => {
      if (!previous || !next.delta) return next;
      if (!next.transfers.length && !next.delta.removed.length) {
        return { ...next, transfers: previous.transfers };
      }
      const changed = new Map(next.transfers.map((t) => [t.id, t]));
      const removed = new Set(next.delta.removed);
      const retained = previous.transfers.filter((t) => !removed.has(t.id)).map((t) => {
        const current = changed.get(t.id);
        changed.delete(t.id);
        return current ?? t;
      });
      return { ...next, transfers: [...changed.values()].concat(retained) };
    });
  }, []);
  const [crumbs, setCrumbs] = useState<Crumb[]>([{ id: 'root', name: 'My Drive' }]);
  const [files, setFiles] = useState<GDriveFileView[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [deleteAfter, setDeleteAfter] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verifyReport, setVerifyReport] = useState<GDriveVerifyReportView | null>(null);

  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [savingTransferSetting, setSavingTransferSetting] = useState(false);
  const [wifiOnly, setWifiOnly] = useState(true);
  const [mountPath, setMountPath] = useState('');
  const [rcloneRemote, setRcloneRemote] = useState('gdrive:');
  const [androidToken, setAndroidToken] = useState(() => localStorage.getItem(ANDROID_TOKEN_KEY) ?? '');
  const [androidJobs, setAndroidJobs] = useState<AndroidDriveJob[]>([]);
  const [androidListErr, setAndroidListErr] = useState('');
  const androidBridge = !desktopApi ? (window.meshdrop as AndroidDriveBridge) : null;

  useEffect(() => {
    if (!androidBridge) return;
    const at = localStorage.getItem(ANDROID_TOKEN_KEY)?.trim() ?? '';
    const rt = localStorage.getItem(ANDROID_REFRESH_KEY)?.trim() ?? '';
    if (at || rt) void androidBridge.gdriveAndroidSetToken?.(at, rt).catch(() => {});
    const poll = () => void androidBridge.gdriveAndroidTransfers?.().then(setAndroidJobs, () => {});
    poll();
    const id = setInterval(poll, 1500);
    return () => clearInterval(id);
  }, [androidToken]);

  const currentFolder = crumbs[crumbs.length - 1]!;

  const refreshState = useCallback(async () => {
    if (!desktopApi?.gdriveState) return;
    const s = await desktopApi.gdriveState();
    setGd(s);
    setClientId((prev) => prev || s.config.clientId);
    setWifiOnly(s.config.wifiOnly !== false);
    setMountPath((prev) => prev || s.config.mountPath);
    setRcloneRemote((prev) => prev || s.config.rcloneRemote);
  }, [desktopApi, setGd]);

  const saveTransferSetting = (
    field: 'smallConcurrency' | 'largeConcurrency' | 'chunkSizeMb',
    value: number,
  ) => {
    if (!desktopApi?.gdriveSaveConfig || savingTransferSetting) return;
    setSavingTransferSetting(true);
    void run(async () => {
      try {
        const updated = await desktopApi.gdriveSaveConfig!({ [field]: value }, 'summary');
        setDriveState((current) => current && { ...current, config: updated.config, running: updated.running });
        return 'Transfer setting applied';
      } finally {
        setSavingTransferSetting(false);
      }
    });
  };

  const loadFiles = useCallback(
    async (folderId = currentFolder.id, q = search) => {
      setLoading(true);
      setAndroidListErr('');
      try {
        if (desktopApi?.gdriveList) {
          setFiles(await desktopApi.gdriveList(folderId, q));
        } else if (androidToken.trim()) {
          const bridge = window.meshdrop as AndroidDriveBridge;
          const rt = localStorage.getItem(ANDROID_REFRESH_KEY)?.trim() ?? '';
          if (bridge.gdriveAndroidList) {
            await bridge.gdriveAndroidSetToken?.(androidToken.trim(), rt).catch(() => {});
            try {
              const items = await bridge.gdriveAndroidList(folderId, q);
              setFiles(Array.isArray(items) ? items : []);
              return;
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              setAndroidListErr(msg);
              throw e;
            }
          }
          try {
            setFiles(await directList(androidToken.trim(), folderId, q));
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (msg.includes('401') && rt && bridge.gdriveAndroidRefresh) {
              const refreshed = await bridge.gdriveAndroidRefresh(rt);
              if (refreshed?.accessToken && refreshed.accessToken !== androidToken.trim()) {
                localStorage.setItem(ANDROID_TOKEN_KEY, refreshed.accessToken);
                setAndroidToken(refreshed.accessToken);
                setFiles(await directList(refreshed.accessToken, folderId, q));
                return;
              }
            }
            setAndroidListErr(msg);
            throw e;
          }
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

  const transferActive = gd?.transfers.some((t) => t.status === 'active') ?? false;
  useEffect(() => {
    if (!desktopApi?.gdriveState) return;
    const delay = transferActive || subTab === 'uploads' || subTab === 'downloads' || subTab === 'live' ? 1500 : 5000;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await desktopApi.gdriveState!(stateRevision.current);
        if (!stopped) setGd(next);
      } catch {
        // Retry on the next refresh.
      } finally {
        if (!stopped) timer = setTimeout(() => void poll(), delay);
      }
    };
    timer = setTimeout(() => void poll(), delay);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [desktopApi, setGd, subTab, transferActive]);

  const runVerifyFolder = useCallback(
    (localDir: string, driveFolderId: string, driveFolderName: string) => {
      if (!desktopApi?.gdriveVerifyFolder) return;
      setVerifying(true);
      setVerifyReport(null);
      void run(async () => {
        try {
          const rep = await desktopApi.gdriveVerifyFolder!(localDir, driveFolderId, driveFolderName);
          setVerifyReport(rep);
          return rep.safeToDelete
            ? `100% Verified (${rep.verifiedFiles}/${rep.totalLocalFiles} files match by ${rep.algorithm})`
            : `Audit found ${rep.missing.length} missing & ${rep.mismatched.length} mismatched file(s)`;
        } finally {
          setVerifying(false);
        }
      });
    },
    [desktopApi, run],
  );

  const uploads = (gd?.transfers ?? []).filter((t) => t.direction === 'upload' && !t.batchId.startsWith('live:'));
  const liveSyncTransfers = (gd?.transfers ?? []).filter((t) => t.direction === 'upload' && t.batchId.startsWith('live:'));
  const downloads = (gd?.transfers ?? []).filter((t) => t.direction === 'download');
  const usagePct = gd && gd.quotaLimitBytes > 0 ? Math.min(100, (gd.quotaUsageBytes / gd.quotaLimitBytes) * 100) : 0;

  // Build compact History log (1 entry per 100%-completed folder/batch across Uploads, Downloads & Live Sync)
  const finishedBatches = (() => {
    const map = new Map<
      string,
      {
        id: string;
        name: string;
        kind: 'upload' | 'download' | 'live';
        direction: 'upload' | 'download';
        items: GDriveTransferView[];
        updatedAt: number;
      }
    >();
    for (const t of gd?.transfers ?? []) {
      const key = t.batchId || t.id;
      const kind: 'upload' | 'download' | 'live' =
        t.direction === 'download' ? 'download' : key.startsWith('live:') ? 'live' : 'upload';
      let e = map.get(key);
      if (!e) {
        e = { id: key, name: t.batchName || t.fileName, kind, direction: t.direction, items: [], updatedAt: t.updatedAt };
        map.set(key, e);
      }
      e.items.push(t);
      if (t.updatedAt > e.updatedAt) e.updatedAt = t.updatedAt;
    }
    return Array.from(map.values())
      .filter((e) => e.items.length > 0 && e.items.every((x) => x.status === 'completed'))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  })();
  const cancelRemaining = (batchId: string, name: string) => {
    if (!desktopApi?.gdriveCancelBatch || !window.confirm(`Cancel the remaining uploads for “${name}”? Completed files will be kept.`)) return;
    void run(async () => setGd(await desktopApi.gdriveCancelBatch!(batchId)), 'Remaining upload canceled.');
  };
  const removeUpload = (batchId: string, name: string) => {
    if (!desktopApi?.gdriveRemoveUploadBatch) return;
    void run(async () => {
      const next = await desktopApi.gdriveRemoveUploadBatch!(batchId, name);
      if (!next) return;
      setGd(next);
      return 'Upload removed.';
    });
  };
  const cancelledFolders = new Set(gd?.cancelledFolderBatches ?? []);
  const pendingFolders = gd?.folderUploads ?? [];
  const pendingIds = new Set(pendingFolders.map((item) => item.batchId));
  const incompleteUploads = finishedBatches.filter((batch) => batch.kind === 'upload'
    && batch.items.some((t) => (t.batchExpectedFiles ?? 0) > batch.items.length));
  const incompleteIds = new Set(incompleteUploads.map((item) => item.id));
  const [uploadSourceWarnings, setUploadSourceWarnings] = useState<Record<string, string>>({});
  const sourceCheckKey = subTab === 'uploads' ? JSON.stringify([...new Set([
    ...pendingFolders.map((item) => item.batchId),
    ...incompleteUploads.filter((item) => item.items.some((t) => t.batchRootLocal)).map((item) => item.id),
  ])].slice(0, 1000)) : '[]';
  useEffect(() => {
    if (!desktopApi?.gdriveCheckUploadSources) return;
    const ids = JSON.parse(sourceCheckKey) as string[];
    if (!ids.length) return;
    let stopped = false;
    let running = false;
    const check = async () => {
      if (running) return;
      running = true;
      try {
        const warnings = await desktopApi.gdriveCheckUploadSources!(ids);
        if (!stopped) setUploadSourceWarnings(warnings);
      } catch {
        // The next refresh will check again.
      } finally {
        running = false;
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 10_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [desktopApi, sourceCheckKey]);
  const historyEntries = finishedBatches.filter((item) => !incompleteIds.has(item.id) && !pendingIds.has(item.id));
  const androidUploads = androidJobs.filter((j) => j.direction === 'upload');
  const androidDownloads = androidJobs.filter((j) => j.direction === 'download');
  const activeUploadCount = desktopApi
    ? uploads.filter((t) => t.status !== 'completed').length + incompleteUploads.filter((b) => !pendingIds.has(b.id) && !cancelledFolders.has(b.id)).length + pendingFolders.length
    : androidUploads.filter((j) => j.status !== 'completed').length;
  const activeDownloadCount = desktopApi
    ? downloads.filter((t) => t.status !== 'completed').length
    : androidDownloads.filter((j) => j.status !== 'completed').length;

  return (
    <section>
      <div className="row space" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <button className={subTab === 'browse' ? 'primary' : ''} onClick={() => setSubTab('browse')}>
            Online Drive
          </button>
          <button className={subTab === 'uploads' ? 'primary' : ''} onClick={() => setSubTab('uploads')}>
            Uploads ({activeUploadCount}){uploads.some((t) => t.status === 'active') ? ' • Live' : ''} {desktopApi && <NewStamp feature="driveUploads" />}
          </button>
          <button className={subTab === 'downloads' ? 'primary' : ''} onClick={() => setSubTab('downloads')}>
            Downloads ({activeDownloadCount}){downloads.some((t) => t.status === 'active') ? ' • Live' : ''}
          </button>
          {desktopApi && (
            <button className={subTab === 'live' ? 'primary' : ''} onClick={() => setSubTab('live')}>
              Live Sync ({gd?.liveRules.length ?? 0}){liveSyncTransfers.some((t) => t.status === 'active') ? ' • Live' : ''}
            </button>
          )}
          <button className={subTab === 'history' ? 'primary' : ''} onClick={() => setSubTab('history')}>
            History ({historyEntries.length})
          </button>
          <button className={subTab === 'setup' ? 'primary' : ''} onClick={() => setSubTab('setup')}>
            Harbor Files &amp; Setup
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

      {/* Verification status / verdict banner */}
      {verifying && (
        <div className="card" style={{ marginBottom: 12, borderColor: 'rgba(59,130,246,0.45)', background: 'rgba(59,130,246,0.06)' }}>
          <strong>🛡️ Verifying folder with SHA-256 checksums…</strong>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Comparing every local file (including small files &amp; subfolders) against Google Drive by exact byte size and SHA-256 hash. Large folders can take a moment.
          </div>
        </div>
      )}

      {verifyReport && !verifying && (
        <div
          className="card"
          style={{
            marginBottom: 12,
            borderColor: verifyReport.safeToDelete ? 'rgba(16,185,129,0.55)' : 'rgba(239,68,68,0.55)',
            background: verifyReport.safeToDelete ? 'rgba(16,185,129,0.08)' : 'rgba(239,68,68,0.06)',
          }}
        >
          <div className="row space" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div>
              <strong>
                {verifyReport.safeToDelete
                  ? `✅ 100% Verified (${verifyReport.algorithm}) — Safe to delete local copy`
                  : `⚠️ Incomplete / Mismatch — ${verifyReport.missing.length} missing, ${verifyReport.mismatched.length} mismatched`}
              </strong>
              <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                Local: <code>{verifyReport.localDir}</code> → Drive: <strong>{verifyReport.driveFolderName}</strong>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                <strong>{verifyReport.verifiedFiles} / {verifyReport.totalLocalFiles}</strong> files verified ({fmtBytes(verifyReport.verifiedBytes)} / {fmtBytes(verifyReport.totalLocalBytes)})
                {verifyReport.extraRemoteFiles > 0 ? ` · ${verifyReport.extraRemoteFiles} extra file(s) already on Drive` : ''}
              </div>
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {!verifyReport.safeToDelete && desktopApi?.gdriveUploadMissing && (verifyReport.missing.length + verifyReport.mismatched.length) > 0 && (
                <button
                  className="primary gdrive-btn-sm"
                  onClick={() =>
                    void run(async () => {
                      const rels = [...verifyReport.missing, ...verifyReport.mismatched].map((x) => x.relPath);
                      const res = await desktopApi.gdriveUploadMissing!(
                        verifyReport.localDir,
                        verifyReport.driveFolderId,
                        verifyReport.driveFolderName,
                        rels,
                      );
                      await refreshState();
                      setSelectedUploadBatch(res.batchId);
                      setSubTab('uploads');
                      return `Queued ${res.queued} missing/mismatched file(s) at High priority`;
                    })
                  }
                >
                  Upload {verifyReport.missing.length + verifyReport.mismatched.length} Missing / Mismatched
                </button>
              )}
              <button className="gdrive-btn-sm" onClick={() => setVerifyReport(null)}>Dismiss</button>
            </div>
          </div>
          {(verifyReport.missing.length > 0 || verifyReport.mismatched.length > 0) && (
            <ul className="list" style={{ marginTop: 8, maxHeight: 180, overflowY: 'auto', fontSize: 12 }}>
              {verifyReport.missing.map((m) => (
                <li key={`m:${m.relPath}`} className="row space" style={{ padding: '3px 0' }}>
                  <code>{m.relPath}</code>
                  <span style={{ color: '#dc2626', fontWeight: 600 }}>Missing on Drive ({fmtBytes(m.size)})</span>
                </li>
              ))}
              {verifyReport.mismatched.map((m) => (
                <li key={`x:${m.relPath}`} className="row space" style={{ padding: '3px 0' }}>
                  <code>{m.relPath}</code>
                  <span style={{ color: '#d97706', fontWeight: 600 }}>{m.reason || 'Checksum mismatch'}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {subTab === 'browse' && (
        <>
          {!isSignedIn ? (
            <div className="card">
              <p>
                <strong>Sign in with Google</strong> to browse all 5 TB online-only, run parallel uploads &amp; downloads that survive PC restarts,
                live-sync folders, and mount Drive in Harbor Files.
              </p>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {desktopApi?.gdriveAuthStart ? (
                  <button
                    className="primary"
                    onClick={() =>
                      void run(async () => {
                        await desktopApi.gdriveAuthStart!();
                        return 'Browser opened — sign in with Google, then click Refresh';
                      })
                    }
                  >
                    Sign in with Google
                  </button>
                ) : (
                  <button
                    className="primary"
                    onClick={() =>
                      void run(async () => {
                        const res = await (window.meshdrop as AndroidDriveBridge).gdriveAndroidAuth?.();
                        if (res?.accessToken) {
                          localStorage.setItem(ANDROID_TOKEN_KEY, res.accessToken);
                          if (res.refreshToken) localStorage.setItem(ANDROID_REFRESH_KEY, res.refreshToken);
                          setAndroidToken(res.accessToken);
                          return 'Signed in with Google Drive';
                        }
                        setSubTab('setup');
                        return 'Sign in on the Setup tab';
                      })
                    }
                  >
                    Sign in with Google
                  </button>
                )}
                {desktopApi && <button onClick={() => void run(() => refreshState(), 'Refreshed')}>Refresh</button>}
                <button onClick={() => setSubTab('setup')}>{desktopApi ? 'Setup & Harbor Files' : 'Manual Token / Setup'}</button>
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
                          if (!r.queued && !r.deferred) return;
                          await refreshState();
                          setSelectedUploadBatch(r.batchId);
                          setSubTab('uploads');
                          if (r.deferred) return 'Waiting for Drive. MeshDrop will retry automatically.';
                          return `Started upload tab (${r.queued} files) into "${currentFolder.name}"`;
                        })
                      }
                    >
                      Upload Folder Here
                    </button>
                    <HelpTip text="Uploads a local folder and its subfolders into the open Drive folder in its own Upload tab so you can pause or cancel just this upload." />
                  </span>
                )}
                {desktopApi?.gdriveUploadFiles && (
                  <span className="row" style={{ gap: 4 }}>
                    <button
                      onClick={() =>
                        void run(async () => {
                          const picked = await window.meshdrop.pickFiles();
                          if (!picked.length) return;
                          const destLabel = crumbs.map((c) => c.name).join(' / ');
                          const result = await desktopApi.gdriveUploadFiles!(picked, currentFolder.id, deleteAfter, destLabel);
                          if (result.queued) {
                            await refreshState();
                            setSelectedUploadBatch(result.batchId);
                            setSubTab('uploads');
                          }
                          return formatDriveUploadResult(result, picked);
                        })
                      }
                    >
                      Upload File(s) Here
                    </button>
                    <HelpTip text="Upload one or more files (even 100–200 GB) in their own Upload tab. Progress saves every chunk and resumes automatically after PC restart." />
                  </span>
                )}
                {!desktopApi && androidBridge?.gdriveAndroidUpload && (
                  <button
                    className="primary"
                    onClick={() =>
                      void run(async () => {
                        const picked = await window.meshdrop.pickFiles();
                        if (!picked.length) return;
                        const r = await androidBridge.gdriveAndroidUpload!(picked, currentFolder.id);
                        const list = await androidBridge.gdriveAndroidTransfers?.();
                        if (list) setAndroidJobs(list);
                        return `Started restart-safe upload (${r.queued} file(s)) into "${currentFolder.name}"`;
                      })
                    }
                  >
                    Upload into &ldquo;{currentFolder.name}&rdquo;
                  </button>
                )}
                {(desktopApi?.gdriveCreateFolder || androidBridge?.gdriveAndroidCreateFolder) && (
                  <button onClick={() => setNewFolderOpen((v) => !v)}>+ New Folder</button>
                )}
                {desktopApi?.gdriveVerifyFolder && (
                  <span className="row" style={{ gap: 4, alignItems: 'center' }}>
                    <button
                      disabled={verifying}
                      onClick={() =>
                        void run(async () => {
                          const localDir = await window.meshdrop.pickFolder();
                          if (!localDir) return;
                          runVerifyFolder(localDir, currentFolder.id, currentFolder.name);
                        })
                      }
                    >
                      {verifying ? 'Verifying…' : '🛡️ Verify Folder (SHA-256)'}
                    </button>
                    <HelpTip text="Pick any local folder to compare every file recursively against this Google Drive folder using SHA-256 checksums. Proves zero files were skipped or corrupted before you delete local copies." />
                  </span>
                )}
              </div>

              {newFolderOpen && (desktopApi?.gdriveCreateFolder || androidBridge?.gdriveAndroidCreateFolder) && (
                <div className="card row" style={{ marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
                  <input
                    className="grow"
                    autoFocus
                    placeholder={`New folder name inside "${currentFolder.name}"...`}
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newFolderName.trim()) {
                        const name = newFolderName.trim();
                        void run(async () => {
                          if (desktopApi?.gdriveCreateFolder) {
                            await desktopApi.gdriveCreateFolder(name, currentFolder.id);
                          } else if (androidBridge?.gdriveAndroidCreateFolder) {
                            await androidBridge.gdriveAndroidCreateFolder(name, currentFolder.id);
                          }
                          setNewFolderName('');
                          setNewFolderOpen(false);
                          await loadFiles();
                          return `Created folder "${name}"`;
                        });
                      }
                    }}
                  />
                  <button
                    className="primary"
                    disabled={!newFolderName.trim()}
                    onClick={() => {
                      const name = newFolderName.trim();
                      if (!name) return;
                      void run(async () => {
                        if (desktopApi?.gdriveCreateFolder) {
                          await desktopApi.gdriveCreateFolder(name, currentFolder.id);
                        } else if (androidBridge?.gdriveAndroidCreateFolder) {
                          await androidBridge.gdriveAndroidCreateFolder(name, currentFolder.id);
                        }
                        setNewFolderName('');
                        setNewFolderOpen(false);
                        await loadFiles();
                        return `Created folder "${name}"`;
                      });
                    }}
                  >
                    Create
                  </button>
                  <button onClick={() => setNewFolderOpen(false)}>Cancel</button>
                </div>
              )}

              {desktopApi && (
                <div className="row" style={{ marginBottom: 10, gap: 8, alignItems: 'center' }}>
                  <label className="toggle" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input type="checkbox" checked={deleteAfter} onChange={(e) => setDeleteAfter(e.target.checked)} />
                    <span>Delete local offline copies after SHA-256 verification (keep online-only on Drive)</span>
                  </label>
                  <HelpTip text="Off by default for safety. When enabled, MeshDrop verifies every file's SHA-256 checksum against Google Drive BEFORE deleting the local copy, and saves a full verification receipt in History." />
                </div>
              )}

              <div className="row space" style={{ marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
                <div className="row" style={{ gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="muted" style={{ fontSize: 12 }}>Current folder:</span>
                  {crumbs.map((c, idx) => (
                    <span key={c.id}>
                      {idx > 0 && ' / '}
                      <button className="link" onClick={() => setCrumbs(crumbs.slice(0, idx + 1))}>
                        {c.name}
                      </button>
                    </span>
                  ))}
                  <HelpTip text="Click any folder below to open it. Uploads and New Folder always go inside the folder shown here." />
                </div>
                <span className="muted">
                  Online-only · {files.length} items{!desktopApi ? ' · Downloads → Download/MeshDrop' : ''}
                </span>
              </div>

              {!desktopApi && androidListErr && (
                <div className="card row space" style={{ marginBottom: 12, gap: 8, borderColor: 'rgba(239,68,68,0.45)' }}>
                  <span style={{ fontSize: 13, color: '#ef4444' }}>Drive error: {androidListErr}</span>
                  <div className="row" style={{ gap: 6 }}>
                    <button onClick={() => void run(() => loadFiles(currentFolder.id, search))}>Retry</button>
                    <button
                      onClick={() =>
                        void run(async () => {
                          const res = await androidBridge?.gdriveAndroidAuth?.();
                          if (res?.accessToken) {
                            localStorage.setItem(ANDROID_TOKEN_KEY, res.accessToken);
                            if (res.refreshToken) localStorage.setItem(ANDROID_REFRESH_KEY, res.refreshToken);
                            setAndroidToken(res.accessToken);
                            return 'Re-signed in to Google Drive';
                          }
                        })
                      }
                    >
                      Re-sign in
                    </button>
                  </div>
                </div>
              )}

              {!desktopApi && androidJobs.length > 0 && (
                <div className="card" style={{ marginBottom: 12 }}>
                  <div className="row space" style={{ marginBottom: 8 }}>
                    <strong>Uploads &amp; Downloads (restart-safe)</strong>
                    {androidJobs.some((j) => j.status === 'completed') && (
                      <button
                        onClick={() =>
                          void run(async () => {
                            await androidBridge?.gdriveAndroidClearDone?.();
                            const list = await androidBridge?.gdriveAndroidTransfers?.();
                            if (list) setAndroidJobs(list);
                          })
                        }
                      >
                        Clear done
                      </button>
                    )}
                  </div>
                  <ul className="list">
                    {androidJobs.map((j) => {
                      const pct = j.totalBytes > 0 ? Math.min(100, Math.round((j.doneBytes / j.totalBytes) * 100)) : j.status === 'completed' ? 100 : 0;
                      return (
                        <li key={j.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <div className="row space" style={{ gap: 6 }}>
                            <span className="grow" style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {j.direction === 'upload' ? '⬆ ' : '⬇ '}
                              {j.fileName}
                            </span>
                            <span className="muted" style={{ fontSize: 12 }}>
                              {j.status === 'completed'
                                ? j.verified
                                  ? `✓ ${(j.verifiedAlgo || 'SHA-256').toUpperCase()}${j.rustEngine ? ' · Rust' : ''}`
                                  : 'Done'
                                : j.status === 'failed'
                                  ? `Failed${j.error ? `: ${j.error}` : ''}`
                                  : `${pct}% · ${fmtBytes(j.doneBytes)}${j.totalBytes ? ` / ${fmtBytes(j.totalBytes)}` : ''}`}
                            </span>
                          </div>
                          <div style={{ height: 5, borderRadius: 99, background: 'color-mix(in srgb, var(--muted) 25%, transparent)', overflow: 'hidden' }}>
                            <div style={{ width: `${pct}%`, height: '100%', background: j.status === 'failed' ? '#ef4444' : j.status === 'completed' ? 'var(--ok)' : 'var(--accent)' }} />
                          </div>
                          <div className="row" style={{ gap: 6 }}>
                            {j.status === 'active' && (
                              <button onClick={() => void androidBridge?.gdriveAndroidPause?.(j.id).then(() => androidBridge?.gdriveAndroidTransfers?.().then(setAndroidJobs))}>
                                Pause
                              </button>
                            )}
                            {(j.status === 'paused' || j.status === 'failed') && (
                              <button className="primary" onClick={() => void androidBridge?.gdriveAndroidResume?.(j.id).then(() => androidBridge?.gdriveAndroidTransfers?.().then(setAndroidJobs))}>
                                Resume
                              </button>
                            )}
                            {j.status !== 'completed' && (
                              <button onClick={() => void androidBridge?.gdriveAndroidCancel?.(j.id).then(() => androidBridge?.gdriveAndroidTransfers?.().then(setAndroidJobs))}>
                                Cancel
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {loading ? (
                <p className="muted">Loading Google Drive folder…</p>
              ) : files.length === 0 ? (
                <p className="muted">This folder is empty.</p>
              ) : (
                <ul className="list">
                  {files.map((f) => (
                    <li key={f.id} className="row space" style={{ gap: 6 }}>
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
                      {f.isFolder && desktopApi?.gdriveVerifyFolder && (
                        <button
                          disabled={verifying}
                          onClick={() =>
                            void run(async () => {
                              const localDir = await window.meshdrop.pickFolder();
                              if (!localDir) return;
                              runVerifyFolder(localDir, f.id, f.name);
                            })
                          }
                          title={`Verify a local folder against "${f.name}" on Drive using SHA-256`}
                        >
                          🛡️ Verify
                        </button>
                      )}
                      {f.isFolder && desktopApi?.gdriveDownloadFolder && (
                        <button
                          onClick={() =>
                            void run(async () => {
                              const dest = await window.meshdrop.pickFolder();
                              if (!dest) return;
                              const r = await desktopApi.gdriveDownloadFolder!(f.id, f.name, dest);
                              await refreshState();
                              setSelectedDownloadBatch(r.batchId);
                              setSubTab('downloads');
                              return `Started fast reboot-safe download (${r.queued} files) for "${f.name}"`;
                            })
                          }
                        >
                          Download Folder
                        </button>
                      )}
                      {f.isFolder && !desktopApi && androidBridge?.gdriveAndroidDownloadFolder && (
                        <button
                          onClick={() =>
                            void run(async () => {
                              const r = await androidBridge.gdriveAndroidDownloadFolder!(f.id, f.name);
                              const list = await androidBridge.gdriveAndroidTransfers?.();
                              if (list) setAndroidJobs(list);
                              if (!r.queued) return `"${f.name}" has no downloadable files`;
                              setSubTab('downloads');
                              return `Downloading folder "${f.name}" (${r.queued} file(s)) to Download/MeshDrop/${f.name}`;
                            })
                          }
                        >
                          Download Folder
                        </button>
                      )}
                      {!f.isFolder && !desktopApi && androidBridge?.gdriveAndroidDownload && (
                        <button
                          onClick={() =>
                            void run(async () => {
                              await androidBridge.gdriveAndroidDownload!(f.id, f.name, f.size);
                              const list = await androidBridge.gdriveAndroidTransfers?.();
                              if (list) setAndroidJobs(list);
                              return `Downloading "${f.name}" to Download/MeshDrop`;
                            })
                          }
                        >
                          Download
                        </button>
                      )}
                      {!f.isFolder && desktopApi?.gdriveDownloadFile && (
                        <button
                          onClick={() =>
                            void run(async () => {
                              const dest = await window.meshdrop.pickFolder();
                              const t = await desktopApi.gdriveDownloadFile!(f.id, f.name, f.size, dest || undefined);
                              await refreshState();
                              setSelectedDownloadBatch(t.batchId);
                              setSubTab('downloads');
                              return `Started fast reboot-safe download: ${f.name}`;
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

      {subTab === 'uploads' &&
        (desktopApi ? (
          <>
            {pendingFolders.map((item) => (
              <div className="card row space" style={{ flexWrap: 'wrap', gap: 8 }} key={item.batchId}>
                <span><strong>{item.name}</strong>{' · '}
                  {uploadSourceWarnings[item.batchId]
                    ? <span role="status" style={{ color: 'var(--bad)' }}>{uploadSourceWarnings[item.batchId]}</span>
                    : item.error || (item.paused ? 'Paused' : 'Preparing uploads or waiting for Drive. MeshDrop will retry automatically.')}
                </span>
                <div className="row" style={{ gap: 6 }}>
                  {(item.error || item.paused) && <button type="button" onClick={() => void run(async () => {
                    setGd(await desktopApi.gdriveResumeBatch!(item.batchId));
                  })}>Retry</button>}
                  <button className="danger" type="button" onClick={() => cancelRemaining(item.batchId, item.name)}>Cancel remaining</button>
                  <button className="danger" type="button" onClick={() => removeUpload(item.batchId, item.name)}>Remove</button>
                </div>
              </div>
            ))}
            {incompleteUploads.filter((item) => !pendingIds.has(item.id)).map((item) => {
              const total = item.items.reduce((max, t) => Math.max(max, t.batchExpectedFiles ?? 0), 0);
              const cancelled = cancelledFolders.has(item.id);
              const canContinue = item.items.some((t) => t.batchRootLocal && t.batchRootDriveId);
              return (
                <div className="card row space" style={{ flexWrap: 'wrap', gap: 8 }} key={item.id}>
                  <span><strong>{item.name}</strong>{' · '}{item.items.length.toLocaleString()} / {total.toLocaleString()} files uploaded
                    {cancelled && ' · Remaining upload canceled'}
                    {uploadSourceWarnings[item.id] && (
                      <span role="status" style={{ color: 'var(--bad)', display: 'block' }}>{uploadSourceWarnings[item.id]}</span>
                    )}
                  </span>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {!cancelled && <button className="danger" type="button" onClick={() => cancelRemaining(item.id, item.name)}>Cancel remaining</button>}
                    <button className="danger" type="button" onClick={() => removeUpload(item.id, item.name)}>Remove</button>
                    {canContinue && desktopApi.gdriveUploadRemaining && (
                      <button className={cancelled ? undefined : 'primary'} type="button" onClick={() => void run(async () => {
                        const result = await desktopApi.gdriveUploadRemaining!(item.id, item.name);
                        await refreshState();
                        if (!result.queued && !result.deferred) return;
                        setSelectedUploadBatch(result.batchId);
                        return result.deferred ? 'Waiting for Drive. MeshDrop will retry automatically.' : `Queued ${result.queued.toLocaleString()} remaining files.`;
                      })}>Upload remaining</button>
                    )}
                  </div>
                </div>
              );
            })}
            <BatchQueueView
              direction="upload"
              items={uploads.filter((item) => !incompleteIds.has(item.batchId))}
              selectedBatch={selectedUploadBatch}
              onSelectBatch={setSelectedUploadBatch}
              onOpenHistory={() => setSubTab('history')}
              onVerifyBatch={runVerifyFolder}
              verifying={verifying}
              run={run}
              setGd={setGd}
            />
          </>
        ) : (
          <div className="card">
            <div className="row space" style={{ marginBottom: 8 }}>
              <strong>Phone Uploads → &ldquo;{currentFolder.name}&rdquo;</strong>
              <button
                className="primary"
                onClick={() =>
                  void run(async () => {
                    const picked = await window.meshdrop.pickFiles();
                    if (!picked.length) return;
                    const r = await androidBridge?.gdriveAndroidUpload?.(picked, currentFolder.id);
                    const list = await androidBridge?.gdriveAndroidTransfers?.();
                    if (list) setAndroidJobs(list);
                    return `Queued ${r?.queued ?? 0} file(s) into "${currentFolder.name}"`;
                  })
                }
              >
                + Upload into &ldquo;{currentFolder.name}&rdquo;
              </button>
            </div>
            {androidUploads.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>
                Open any folder in Online Drive, then tap Upload — progress survives phone restarts and verifies via Rust SHA-256.
              </p>
            ) : (
              <ul className="list">
                {androidUploads.map((j) => {
                  const pct = j.totalBytes > 0 ? Math.min(100, Math.round((j.doneBytes / j.totalBytes) * 100)) : j.status === 'completed' ? 100 : 0;
                  return (
                    <li key={j.id} className="row space" style={{ gap: 8 }}>
                      <span className="grow" style={{ fontWeight: 600 }}>⬆ {j.fileName}</span>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {j.status === 'completed'
                          ? j.verified
                            ? `✓ ${(j.verifiedAlgo || 'SHA-256').toUpperCase()}${j.rustEngine ? ' · Rust' : ''}`
                            : 'Done'
                          : j.status === 'failed'
                            ? `Failed${j.error ? `: ${j.error}` : ''}`
                            : `${pct}% · ${fmtBytes(j.doneBytes)}`}
                      </span>
                      {j.status === 'active' && (
                        <button onClick={() => void androidBridge?.gdriveAndroidPause?.(j.id).then(() => androidBridge?.gdriveAndroidTransfers?.().then(setAndroidJobs))}>Pause</button>
                      )}
                      {(j.status === 'paused' || j.status === 'failed') && (
                        <button className="primary" onClick={() => void androidBridge?.gdriveAndroidResume?.(j.id).then(() => androidBridge?.gdriveAndroidTransfers?.().then(setAndroidJobs))}>Resume</button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ))}

      {subTab === 'downloads' &&
        (desktopApi ? (
          <BatchQueueView
            direction="download"
            items={downloads}
            selectedBatch={selectedDownloadBatch}
            onSelectBatch={setSelectedDownloadBatch}
            onOpenHistory={() => setSubTab('history')}
            run={run}
            setGd={setGd}
          />
        ) : (
          <div className="card">
            <div className="row space" style={{ marginBottom: 8 }}>
              <strong>Phone Downloads → Download/MeshDrop</strong>
              {androidDownloads.some((j) => j.status === 'completed') && (
                <button onClick={() => void androidBridge?.gdriveAndroidClearDone?.().then(() => androidBridge?.gdriveAndroidTransfers?.().then(setAndroidJobs))}>
                  Clear done
                </button>
              )}
            </div>
            {androidDownloads.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>
                Tap Download on any file in Online Drive to save it to Download/MeshDrop (restart-safe, verified by Rust SHA-256).
              </p>
            ) : (
              <ul className="list">
                {androidDownloads.map((j) => {
                  const pct = j.totalBytes > 0 ? Math.min(100, Math.round((j.doneBytes / j.totalBytes) * 100)) : j.status === 'completed' ? 100 : 0;
                  return (
                    <li key={j.id} className="row space" style={{ gap: 8 }}>
                      <span className="grow" style={{ fontWeight: 600 }}>⬇ {j.fileName}</span>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {j.status === 'completed'
                          ? j.verified
                            ? `✓ ${(j.verifiedAlgo || 'SHA-256').toUpperCase()}${j.rustEngine ? ' · Rust' : ''}`
                            : 'Saved to Download/MeshDrop'
                          : j.status === 'failed'
                            ? `Failed${j.error ? `: ${j.error}` : ''}`
                            : `${pct}% · ${fmtBytes(j.doneBytes)}`}
                      </span>
                      {j.status === 'active' && (
                        <button onClick={() => void androidBridge?.gdriveAndroidPause?.(j.id).then(() => androidBridge?.gdriveAndroidTransfers?.().then(setAndroidJobs))}>Pause</button>
                      )}
                      {(j.status === 'paused' || j.status === 'failed') && (
                        <button className="primary" onClick={() => void androidBridge?.gdriveAndroidResume?.(j.id).then(() => androidBridge?.gdriveAndroidTransfers?.().then(setAndroidJobs))}>Resume</button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ))}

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
                  if (localPath) setLiveSyncSource(localPath);
                })
              }
            >
              Add Live Sync Folder
            </button>
            <HelpTip text="Watches a folder in real time. Whenever you add or edit a file inside it (or reboot your PC), MeshDrop automatically uploads the changes to that Google Drive folder." />
          </div>
          {liveSyncSource && desktopApi.gdriveList && (
            <DriveDestinationPicker
              localPath={liveSyncSource}
              listFiles={desktopApi.gdriveList}
              createFolder={desktopApi.gdriveCreateFolder}
              onCancel={() => setLiveSyncSource(null)}
              onChoose={(destination) => {
                const localPath = liveSyncSource;
                setLiveSyncSource(null);
                void run(async () => {
                  const s = await desktopApi.gdriveLiveAdd!(localPath, destination.id, destination.name, deleteAfter);
                  setGd(s);
                  return s.liveRules.find((rule) => rule.localPath === localPath && rule.driveFolderId === destination.id)?.lastStatus;
                });
              }}
            />
          )}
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
                      {desktopApi?.gdriveVerifyFolder && (
                        <button
                          disabled={verifying}
                          onClick={() => runVerifyFolder(r.localPath, r.driveFolderId, r.driveFolderName)}
                          title="Verify every local file against Google Drive using SHA-256 checksums"
                        >
                          {verifying ? 'Verifying…' : '🛡️ Verify SHA-256'}
                        </button>
                      )}
                      <button onClick={() => void run(async () => {
                        const s = await desktopApi.gdriveLiveSyncNow!(r.id);
                        setGd(s);
                        return s.liveRules.find((rule) => rule.id === r.id)?.lastStatus;
                      })}>Sync now</button>
                      <button className="danger" onClick={() => void run(async () => setGd(await desktopApi.gdriveLiveRemove!(r.id)), 'Stopped')}>
                        Remove
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {liveSyncTransfers.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <h4 style={{ margin: '0 0 8px' }}>Live Sync Activity</h4>
              <BatchQueueView
                direction="upload"
                labelOverride="Live Sync"
                items={liveSyncTransfers}
                selectedBatch={selectedSyncBatch}
                onSelectBatch={setSelectedSyncBatch}
                onOpenHistory={() => setSubTab('history')}
                onVerifyBatch={runVerifyFolder}
                verifying={verifying}
                run={run}
                setGd={setGd}
              />
            </div>
          )}
        </div>
      )}

      {subTab === 'history' && (
        <div>
          <div className="row space" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button className={historyFilter === 'all' ? 'primary gdrive-btn-sm' : 'gdrive-btn-sm'} onClick={() => setHistoryFilter('all')}>
                All ({historyEntries.length})
              </button>
              <button className={historyFilter === 'upload' ? 'primary gdrive-btn-sm' : 'gdrive-btn-sm'} onClick={() => setHistoryFilter('upload')}>
                Uploads ({historyEntries.filter((e) => e.kind === 'upload').length})
              </button>
              <button className={historyFilter === 'download' ? 'primary gdrive-btn-sm' : 'gdrive-btn-sm'} onClick={() => setHistoryFilter('download')}>
                Downloads ({historyEntries.filter((e) => e.kind === 'download').length})
              </button>
              <button className={historyFilter === 'live' ? 'primary gdrive-btn-sm' : 'gdrive-btn-sm'} onClick={() => setHistoryFilter('live')}>
                Live Sync ({historyEntries.filter((e) => e.kind === 'live').length})
              </button>
            </div>
            {desktopApi?.gdriveClearCompleted && historyEntries.length > 0 && (
              <button
                className="gdrive-btn-sm"
                onClick={() =>
                  void run(
                    async () => setGd(await desktopApi.gdriveClearCompleted!()),
                    'Cleared transfer history (cloud and local files untouched)',
                  )
                }
                title="Removes entries from this history log only — never deletes any files from Google Drive or your PC"
              >
                Clear All History
              </button>
            )}
          </div>
          {(() => {
            const shown = historyFilter === 'all' ? historyEntries : historyEntries.filter((e) => e.kind === historyFilter);
            if (shown.length === 0) {
              return <p className="muted">No completed folders in history yet. Finished uploads, downloads, and live sync sessions appear here automatically.</p>;
            }
            return (
              <div className="gdrive-prio-list">
                {shown.map((e) => {
                  const totalBytes = e.items.reduce((s, x) => s + x.totalBytes, 0);
                  const verifiedCount = e.items.filter((x) => x.verified === 'sha256' || x.verified === 'md5').length;
                  const sha256Count = e.items.filter((x) => x.verified === 'sha256').length;
                  const deletedCount = e.items.filter((x) => x.deletedLocal).length;
                  const expectedTotal = e.items.reduce((m, x) => Math.max(m, x.batchExpectedFiles ?? 0), 0);
                  const allAccounted = expectedTotal === 0 || e.items.length >= expectedTotal;
                  const verifiedAll = e.items.length > 0 && verifiedCount === e.items.length && allAccounted;
                  const withRoot = e.items.find((x) => x.batchRootLocal && x.batchRootDriveId);
                  const kindTag = e.kind === 'upload' ? (allAccounted ? '↑ Uploaded' : '↑ Incomplete upload') : e.kind === 'download' ? '↓ Downloaded' : '↻ Live Sync';
                  const isOpen = expandedProofId === e.id;
                  return (
                    <div key={e.id} style={{ borderBottom: '1px solid var(--border)' }}>
                      <div className="row space" style={{ padding: '8px 12px', gap: 10, flexWrap: 'wrap', fontSize: 13 }}>
                        <span className="row" style={{ gap: 8, alignItems: 'center', minWidth: 0, flexWrap: 'wrap' }}>
                          <span style={{ color: '#059669', fontWeight: 700 }}>✓</span>
                          <strong>{e.name}</strong>
                          <span className="muted" style={{ fontSize: 12 }}>
                            {kindTag} · {e.items.length}{expectedTotal > 0 ? `/${expectedTotal}` : ''} file{e.items.length === 1 ? '' : 's'} · {fmtBytes(totalBytes)}
                            {e.updatedAt ? ` · ${fmtTime(e.updatedAt)}` : ''}
                          </span>
                          {verifiedAll ? (
                            <span
                              className="badge"
                              style={{ background: 'rgba(16,185,129,0.16)', color: '#059669', fontSize: 11, fontWeight: 700 }}
                              title="Every single file in this batch matched Google Drive by checksum (0 missing)"
                            >
                              ✓ 100% {sha256Count > 0 ? 'SHA-256' : 'MD5'} verified · 0 missing
                              {deletedCount > 0 ? ` · ${deletedCount} deleted after verify` : ''}
                            </span>
                          ) : verifiedCount > 0 ? (
                            <span
                              className="badge"
                              style={{ background: 'rgba(59,130,246,0.14)', color: '#2563eb', fontSize: 11, fontWeight: 700 }}
                            >
                              ✓ {verifiedCount}/{e.items.length} checksum verified
                              {deletedCount > 0 ? ` · ${deletedCount} deleted after verify` : ''}
                            </span>
                          ) : (
                            <span className="muted" style={{ fontSize: 11 }}>
                              (uploaded before SHA-256 receipts — click Verify)
                            </span>
                          )}
                        </span>
                        <div className="row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="gdrive-btn-sm"
                            onClick={() => { setExpandedProofId(isOpen ? null : e.id); setProofPage(0); }}
                            title="Inspect per-file SHA-256 verification receipt"
                          >
                            {isOpen ? 'Hide Proof' : 'View Proof'}
                          </button>
                          {e.direction === 'upload' && withRoot?.batchRootLocal && withRoot.batchRootDriveId && (
                            <button
                              type="button"
                              className="gdrive-btn-sm"
                              disabled={verifying}
                              onClick={() => runVerifyFolder(withRoot.batchRootLocal!, withRoot.batchRootDriveId!, e.name)}
                            >
                              🛡️ Verify
                            </button>
                          )}
                          {desktopApi?.gdriveClearCompleted && (
                            <button
                              type="button"
                              className="gdrive-btn-sm"
                              onClick={() =>
                                void run(
                                  async () => setGd(await desktopApi.gdriveClearCompleted!(e.direction, e.id)),
                                  `Removed "${e.name}" from history`,
                                )
                              }
                              title="Removes from this history log only — never deletes files from Google Drive or your PC"
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      </div>
                      {isOpen && (
                        <div style={{ padding: '6px 14px 10px', background: 'color-mix(in srgb, var(--bg, transparent) 45%, var(--panel))', fontSize: 12 }}>
                          <div className="muted" style={{ marginBottom: 6 }}>
                            Verification Receipt: <strong>{verifiedCount}/{e.items.length}</strong> files checksum-matched
                            {expectedTotal > 0 ? ` (expected ${expectedTotal} files, ${Math.max(0, expectedTotal - e.items.length)} missing)` : ''}
                            {deletedCount > 0 ? ` · ${deletedCount} local copy deleted ONLY after SHA-256 match` : ' · local copies kept'}.
                          </div>
                          <div style={{ maxHeight: 200, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3 }}>
                            {e.items.slice(proofPage * 100, (proofPage + 1) * 100).map((f) => (
                              <div key={f.id} className="row space" style={{ gap: 8, padding: '2px 0' }}>
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  <strong>{f.fileName}</strong> <span className="muted">({fmtBytes(f.totalBytes)})</span>
                                </span>
                                <span className="muted" style={{ whiteSpace: 'nowrap', fontSize: 11.5 }}>
                                  {f.verified === 'sha256' ? (
                                    <span style={{ color: '#059669', fontWeight: 600 }} title={f.verifiedHash}>
                                      ✓ SHA-256 {f.verifiedHash ? `${f.verifiedHash.slice(0, 12)}…` : ''}
                                    </span>
                                  ) : f.verified === 'md5' ? (
                                    <span style={{ color: '#059669', fontWeight: 600 }} title={f.verifiedHash}>
                                      ✓ MD5 {f.verifiedHash ? `${f.verifiedHash.slice(0, 12)}…` : ''}
                                    </span>
                                  ) : (
                                    'No hash recorded'
                                  )}
                                  {f.deletedLocal ? ' · Deleted locally after match' : ''}
                                </span>
                              </div>
                            ))}
                          </div>
                          {e.items.length > 100 && (
                            <div className="row">
                              <button disabled={proofPage === 0} onClick={() => setProofPage(proofPage - 1)}>Previous receipts</button>
                              <span>{proofPage + 1} / {Math.ceil(e.items.length / 100)}</span>
                              <button disabled={(proofPage + 1) * 100 >= e.items.length} onClick={() => setProofPage(proofPage + 1)}>Next receipts</button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
      )}

      {subTab === 'setup' && (
        <div className="card">
          {desktopApi ? (
            <>
              <h3 style={{ marginTop: 0 }}>Google Drive Account &amp; Parallel Engine</h3>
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
                {([
                  { field: 'smallConcurrency', label: 'Small workers', min: 1, max: 16, help: 'Maximum parallel uploads for files smaller than 5 MB.' },
                  { field: 'largeConcurrency', label: 'Large streams', min: 1, max: 8, help: 'Limits large uploads and downloads separately. When you lower the limit, transfers already running finish normally.' },
                  { field: 'chunkSizeMb', label: 'Chunk MB', min: 4, max: 64, help: 'Size of each chunk for large resumable uploads. Running uploads use the new size from their next chunk.' },
                ] as const).map(({ field, label, min, max, help }) => (
                  <div className="row" key={field} style={{ gap: 4 }}>
                    <label className="row" style={{ gap: 4 }}>
                      {label}
                      <select
                        value={gd?.config[field] ?? ''}
                        disabled={!gd || savingTransferSetting}
                        onChange={(e) => saveTransferSetting(field, Number(e.target.value))}
                      >
                        {!gd && <option value="">Loading…</option>}
                        {Array.from({ length: max - min + 1 }, (_, index) => {
                          const value = min + index;
                          return <option key={value} value={value}>{value}</option>;
                        })}
                      </select>
                    </label>
                    <HelpTip text={help} />
                  </div>
                ))}
                {gd?.running && (
                  <small className="muted" style={{ width: '100%' }}>
                    Running now · Small uploads {gd.running.smallUploads}/{gd.config.smallConcurrency}
                    {' · '}Large uploads {gd.running.largeUploads}/{gd.config.largeConcurrency}
                    {' · '}Downloads {gd.running.downloads}/{gd.config.largeConcurrency}
                  </small>
                )}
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
                  Save Drive Settings
                </button>
              </div>

              <hr />
              <h3>
                Harbor Files Virtual Drive{' '}
                <HelpTip text="Lets Harbor Files (or any file manager) browse and open all 5 TB of your online Google Drive without storing offline copies on your SSD." />
              </h3>
              <p className="muted">
                <strong>Option 1 — Built-in WebDAV (works immediately):</strong> Open{' '}
                <code>{gd?.config.webdavUrl ?? 'dav://127.0.0.1:47295/webdav/'}</code> in Harbor Files (or click <em>Google Drive</em> in Harbor Files&apos; sidebar).
              </p>
              <div className="row" style={{ marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
                <button
                  onClick={() => {
                    void navigator.clipboard?.writeText(gd?.config.webdavUrl ?? 'dav://127.0.0.1:47295/webdav/');
                  }}
                >
                  Copy WebDAV URL
                </button>
                <button
                  className="danger"
                  onClick={() =>
                    void run(async () => {
                      setGd(await desktopApi.gdriveMountStop!());
                      return 'Unmounted Google Drive from Harbor Files';
                    })
                  }
                >
                  Unmount Drive
                </button>
                <HelpTip text="Cleanly unmounts Google Drive from Harbor Files (both WebDAV GVFS mount and rclone FUSE mount)." />
              </div>
              <p className="muted">
                <strong>Option 2 — Native FUSE Folder (rclone):</strong>{' '}
                {gd?.mount.rcloneInstalled ? 'rclone detected.' : 'Install rclone to mount as a native folder.'}
              </p>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input value={rcloneRemote} onChange={(e) => setRcloneRemote(e.target.value)} style={{ width: 110 }} />
                <input className="grow" value={mountPath} onChange={(e) => setMountPath(e.target.value)} />
                <button onClick={() => void run(async () => setGd(await desktopApi.gdriveMountStart!()), 'Mounted for Harbor Files')}>
                  Mount for Harbor Files
                </button>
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
