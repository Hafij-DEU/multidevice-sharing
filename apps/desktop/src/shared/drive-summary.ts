import type { GDriveStateView } from './api.ts';

export interface DriveLiveSummary {
  authenticated: boolean;
  email: string;
  quotaUsageBytes: number;
  quotaLimitBytes: number;
  liveRulesCount: number;
  activeUploads: number;
  pausedUploads: number;
  activeDownloads: number;
  pausedDownloads: number;
  ongoingCount: number;
  isSyncing: boolean;
  hasPaused: boolean;
  doneBytes: number;
  totalBytes: number;
  speedBps: number;
  pct: number;
  eta: string;
  activeBatchNames: string[];
  missingSources: number;
}

export function summarizeDrive(gd: GDriveStateView | null): DriveLiveSummary {
  if (gd?.summary) return gd.summary;
  const transfers = gd?.transfers ?? [];
  const activeUploads = transfers.filter((x) => x.direction === 'upload' && x.status === 'active');
  const pausedUploads = transfers.filter((x) => x.direction === 'upload' && x.status === 'paused');
  const activeDownloads = transfers.filter((x) => x.direction === 'download' && x.status === 'active');
  const pausedDownloads = transfers.filter((x) => x.direction === 'download' && x.status === 'paused');
  const ongoing = [...activeUploads, ...pausedUploads, ...activeDownloads, ...pausedDownloads];
  // Include completed files belonging to the currently unfinished batches so total size & % never shrink as files finish
  const activeBatchIds = new Set(ongoing.map((x) => x.batchId || x.id));
  const batchScope = transfers.filter((x) => activeBatchIds.has(x.batchId || x.id));
  const totalBytes = batchScope.reduce((s, x) => s + x.totalBytes, 0);
  const doneBytes = batchScope.reduce((s, x) => s + (x.status === 'completed' ? x.totalBytes : x.doneBytes), 0);
  const speedBps = ongoing.reduce((s, x) => s + (x.status === 'active' ? x.speedBps : 0), 0);
  const pct = totalBytes > 0 ? Math.min(100, (doneBytes / totalBytes) * 100) : 0;
  const activeBatchNames = Array.from(new Set(ongoing.map((x) => x.batchName || x.fileName).filter(Boolean)));
  const isSyncing = activeUploads.length > 0 || activeDownloads.length > 0;
  const hasPaused = !isSyncing && (pausedUploads.length > 0 || pausedDownloads.length > 0);
  return {
    authenticated: Boolean(gd?.authenticated),
    email: gd?.accountEmail ?? '',
    quotaUsageBytes: gd?.quotaUsageBytes ?? 0,
    quotaLimitBytes: gd?.quotaLimitBytes ?? 0,
    liveRulesCount: (gd?.liveRules ?? []).filter((r) => r.enabled).length,
    activeUploads: activeUploads.length,
    pausedUploads: pausedUploads.length,
    activeDownloads: activeDownloads.length,
    pausedDownloads: pausedDownloads.length,
    ongoingCount: ongoing.length,
    isSyncing,
    hasPaused,
    doneBytes,
    totalBytes,
    speedBps,
    pct,
    eta: fmtEta(totalBytes - doneBytes, speedBps),
    activeBatchNames,
    missingSources: pausedUploads.filter((t) => t.sourceMissing).length,
  };
}
export function fmtEta(remBytes: number, speedBps: number): string {
  if (!speedBps || speedBps <= 0 || remBytes <= 0) return '';
  const sec = Math.ceil(remBytes / speedBps);
  if (sec < 60) return `~${sec}s left`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return `~${min}m ${remSec}s left`;
  const hr = Math.floor(min / 60);
  return `~${hr}h ${min % 60}m left`;
}
