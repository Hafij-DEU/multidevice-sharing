// Google Drive parallel sync, boot-time auto-resume (100-200 GB files),
// live folder sync (fs.watch), MD5-verified local space offload, and Harbor Files WebDAV/rclone mount.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from 'node:fs';
import { open as fsOpen } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';

const _localCreds = Object.values(
  import.meta.glob<{ LOCAL_GDRIVE_CLIENT_ID?: string; LOCAL_GDRIVE_CLIENT_SECRET?: string }>('./gdrive-defaults.local.ts', { eager: true }),
)[0];
const LOCAL_GDRIVE_CLIENT_ID = _localCreds?.LOCAL_GDRIVE_CLIENT_ID ?? '';
const LOCAL_GDRIVE_CLIENT_SECRET = _localCreds?.LOCAL_GDRIVE_CLIENT_SECRET ?? '';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SMALL_THRESHOLD = 5 * 1024 * 1024; // 5 MB

export interface GDriveFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  md5Checksum?: string;
  sha256Checksum?: string;
  modifiedTime?: string;
  isFolder: boolean;
}

export interface GDriveVerifyIssue {
  localPath: string;
  relPath: string;
  size: number;
  reason?: string;
}

export interface GDriveVerifyReport {
  localDir: string;
  driveFolderId: string;
  driveFolderName: string;
  checkedAt: number;
  totalLocalFiles: number;
  totalLocalBytes: number;
  verifiedFiles: number;
  verifiedBytes: number;
  extraRemoteFiles: number;
  algorithm: 'SHA-256' | 'MD5';
  missing: GDriveVerifyIssue[];
  mismatched: GDriveVerifyIssue[];
  safeToDelete: boolean;
}

export interface GDriveTransfer {
  id: string;
  batchId: string;
  batchName: string;
  priority?: number;
  direction: 'upload' | 'download';
  localPath: string;
  driveId: string;
  driveFolderName?: string;
  batchRootLocal?: string;
  batchRootDriveId?: string;
  batchExpectedFiles?: number;
  fileName: string;
  sessionUri?: string;
  totalBytes: number;
  doneBytes: number;
  deleteLocalAfter: boolean;
  deletedLocal?: boolean;
  verified?: 'sha256' | 'md5' | 'mismatch';
  verifiedHash?: string;
  status: 'active' | 'paused' | 'completed' | 'failed';
  speedBps: number;
  message: string;
  updatedAt: number;
}

export interface GDriveLiveRule {
  id: string;
  localPath: string;
  driveFolderId: string;
  driveFolderName: string;
  deleteLocalAfter: boolean;
  enabled: boolean;
  lastSyncAt?: number;
  lastStatus?: string;
  synced?: Record<string, string>;
}

export interface GDriveConfig {
  clientId: string;
  clientSecret: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  accountEmail?: string;
  quotaUsageBytes?: number;
  quotaLimitBytes?: number;
  smallConcurrency: number;
  largeConcurrency: number;
  chunkSizeMb: number;
  wifiOnly: boolean;
  mountPath: string;
  rcloneRemote: string;
  webdavPort: number;
}

interface PersistedState {
  config: GDriveConfig;
  transfers: GDriveTransfer[];
  liveRules: GDriveLiveRule[];
  totalFreedBytes: number;
}

export interface GDrivePublicState {
  authenticated: boolean;
  accountEmail?: string;
  quotaUsageBytes: number;
  quotaLimitBytes: number;
  totalFreedBytes: number;
  config: {
    clientId: string;
    hasClientSecret: boolean;
    smallConcurrency: number;
    largeConcurrency: number;
    chunkSizeMb: number;
    wifiOnly: boolean;
    mountPath: string;
    rcloneRemote: string;
    webdavUrl: string;
  };
  mount: {
    rcloneInstalled: boolean;
    mounted: boolean;
    mountPath: string;
  };
  transfers: GDriveTransfer[];
  liveRules: Omit<GDriveLiveRule, 'synced'>[];
}

function defaultState(): PersistedState {
  return {
    config: {
      clientId: LOCAL_GDRIVE_CLIENT_ID,
      clientSecret: LOCAL_GDRIVE_CLIENT_SECRET,
      smallConcurrency: 8,
      largeConcurrency: 4,
      chunkSizeMb: 64,
      wifiOnly: true,
      mountPath: join(homedir(), 'GoogleDrive'),
      rcloneRemote: 'gdrive:',
      webdavPort: 47295,
    },
    transfers: [],
    liveRules: [],
    totalFreedBytes: 0,
  };
}

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function computeMd5(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('md5');
    const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function computeSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name.endsWith('.part')) continue;
      const full = join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) out.push(full);
    }
  }
  return out;
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Errors worth retrying later: no network, DNS, resets, timeouts, Google 429/5xx, or a source disk not mounted yet. */
function isTransient(err: unknown): boolean {
  if (err instanceof TypeError) return true; // fetch failed
  const m = err instanceof Error ? `${err.message} ${String((err as { cause?: unknown }).cause ?? '')}` : String(err);
  return /fetch failed|ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|socket|network|Local file missing|Failed to refresh|retries exhausted|\((429|5\d\d)\)/i.test(m);
}

export class GDriveManager {
  private readonly statePath: string;
  private state: PersistedState;
  private server: Server | null = null;
  private pendingPkce: { verifier: string; state: string; redirectUri: string } | null = null;
  private pausedIds = new Set<string>();
  private yieldedIds = new Set<string>();
  private runningIds = new Set<string>();
  private cancelledBatches = new Set<string>();
  private pausedBatches = new Set<string>();
  private smallLaneEpoch = 0;
  private watchers = new Map<string, FSWatcher>();
  private debounceTimers = new Map<string, NodeJS.Timeout>();
  private liveSyncing = new Set<string>();
  private rcloneProc: ChildProcess | null = null;
  private periodicTimer: NodeJS.Timeout | null = null;

  constructor(homeDir: string) {
    this.statePath = join(homeDir, 'gdrive-state.json');
    this.state = this.load();
  }

  private load(): PersistedState {
    const def = defaultState();
    try {
      if (existsSync(this.statePath)) {
        const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<PersistedState>;
        const mergedCfg = { ...def.config, ...(parsed.config ?? {}) };
        if (!mergedCfg.clientId) mergedCfg.clientId = LOCAL_GDRIVE_CLIENT_ID;
        if (!mergedCfg.clientSecret) mergedCfg.clientSecret = LOCAL_GDRIVE_CLIENT_SECRET;
        const liveRules: GDriveLiveRule[] = Array.isArray(parsed.liveRules) ? parsed.liveRules : [];
        const normalizeBatch = (t: GDriveTransfer): GDriveTransfer => {
          // Only re-group legacy or per-file transfers (where batchId was missing or equal to transfer id)
          if (t.batchId && t.batchId !== t.id) return t;
          const lp = t.localPath || '';
          const matchedRule = liveRules.find((r) => lp === r.localPath || lp.startsWith(`${r.localPath}/`) || lp.startsWith(`${r.localPath}\\`));
          if (matchedRule) {
            return {
              ...t,
              batchId: `live:${matchedRule.id}`,
              batchName: `Live Sync: ${basename(matchedRule.localPath) || matchedRule.driveFolderName}`,
            };
          }
          const dfn = (t.driveFolderName || '').trim();
          const segs = dfn.split(/\s*\/\s*/).filter(Boolean);
          if (segs.length >= 3) {
            const rootSegs = segs.slice(0, 3);
            return {
              ...t,
              batchId: `legacy:${rootSegs.join('/')}`,
              batchName: rootSegs[rootSegs.length - 1] ?? 'Previous uploads',
            };
          }
          if (segs.length === 2) {
            return {
              ...t,
              batchId: `legacy:${segs.join('/')}`,
              batchName: segs[1] ?? 'Previous uploads',
            };
          }
          const parent = dirname(lp);
          if (parent && parent !== '.' && parent !== '/') {
            return {
              ...t,
              batchId: `legacy-dir:${parent}`,
              batchName: basename(parent) || 'Previous uploads',
            };
          }
          return {
            ...t,
            batchId: 'legacy:default',
            batchName: 'Previous uploads',
          };
        };
        return {
          config: mergedCfg,
          transfers: Array.isArray(parsed.transfers) ? parsed.transfers.map(normalizeBatch) : [],
          liveRules,
          totalFreedBytes: typeof parsed.totalFreedBytes === 'number' ? parsed.totalFreedBytes : 0,
        };
      }
    } catch {
      // fall through
    }
    return def;
  }

  private save(): void {
    mkdirSync(dirname(this.statePath), { recursive: true });
    writeFileSync(this.statePath, JSON.stringify(this.state, null, 2), { mode: 0o600 });
  }

  private isAuthenticated(): boolean {
    return Boolean(this.state.config.accessToken || this.state.config.refreshToken);
  }

  private hasRclone(): boolean {
    const res = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['rclone'], { stdio: 'ignore' });
    return res.status === 0;
  }

  public getPublicState(): GDrivePublicState {
    const c = this.state.config;
    return {
      authenticated: this.isAuthenticated(),
      accountEmail: c.accountEmail,
      quotaUsageBytes: c.quotaUsageBytes ?? 0,
      quotaLimitBytes: c.quotaLimitBytes ?? 0,
      totalFreedBytes: this.state.totalFreedBytes,
      config: {
        clientId: c.clientId,
        hasClientSecret: Boolean(c.clientSecret),
        smallConcurrency: c.smallConcurrency,
        largeConcurrency: c.largeConcurrency,
        chunkSizeMb: c.chunkSizeMb,
        wifiOnly: c.wifiOnly !== false,
        mountPath: c.mountPath,
        rcloneRemote: c.rcloneRemote,
        webdavUrl: `dav://127.0.0.1:${c.webdavPort}/webdav/`,
      },
      mount: {
        rcloneInstalled: this.hasRclone(),
        mounted: Boolean(this.rcloneProc && this.rcloneProc.exitCode === null),
        mountPath: c.mountPath,
      },
      transfers: [
        ...this.state.transfers.filter((t) => t.status !== 'completed'),
        ...this.state.transfers.filter((t) => t.status === 'completed'),
      ],
      liveRules: this.state.liveRules.map(({ synced: _s, ...rest }) => rest),
    };
  }

  public async start(): Promise<void> {
    this.startLocalHttpServer();
    try {
      writeFileSync(join(dirname(this.statePath), 'gdrive-dav-url'), `dav://127.0.0.1:${this.state.config.webdavPort}/webdav/\n`, { mode: 0o600 });
    } catch {
      /* ignore */
    }

    if (this.isAuthenticated()) {
      void this.refreshAbout().catch(() => {});
      // Uploads that failed only because the network or disk was not ready (older versions) get another go.
      for (const t of this.state.transfers) {
        if (t.status === 'failed' && isTransient(new Error(t.message ?? ''))) {
          t.status = 'active';
          t.message = 'Queued to resume from last saved byte...';
        }
      }
      // Resume within the large-file limit (kicking every queued file at once stalled them all).
      this.pumpQueue();
      for (const rule of this.state.liveRules) {
        if (rule.enabled) {
          this.attachWatcher(rule);
          void this.runLiveSync(rule.id).catch(() => {});
        }
      }
    }

    this.periodicTimer = setInterval(() => {
      if (!this.isAuthenticated()) return;
      this.pumpQueue(); // picks up uploads that waited for the network or the disk after a reboot
      for (const rule of this.state.liveRules) {
        if (rule.enabled) void this.runLiveSync(rule.id).catch(() => {});
      }
    }, 120_000);
  }

  public stop(): void {
    if (this.periodicTimer) clearInterval(this.periodicTimer);
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
    for (const t of this.debounceTimers.values()) clearTimeout(t);
    this.debounceTimers.clear();
    if (this.server) {
      this.server.close();
      this.server = null;
    }
    try {
      unlinkSync(join(dirname(this.statePath), 'gdrive-dav-url'));
    } catch {
      /* ignore */
    }
    this.stopMount();
  }

  public saveConfig(patch: {
    clientId?: string;
    clientSecret?: string;
    smallConcurrency?: number;
    largeConcurrency?: number;
    chunkSizeMb?: number;
    wifiOnly?: boolean;
    mountPath?: string;
    rcloneRemote?: string;
  }): GDrivePublicState {
    const c = this.state.config;
    if (patch.clientId !== undefined) c.clientId = patch.clientId.trim();
    if (patch.clientSecret !== undefined && patch.clientSecret.trim() !== '') {
      c.clientSecret = patch.clientSecret.trim();
    }
    if (patch.smallConcurrency !== undefined) c.smallConcurrency = Math.max(1, Math.min(16, Math.round(patch.smallConcurrency)));
    if (patch.largeConcurrency !== undefined) c.largeConcurrency = Math.max(1, Math.min(8, Math.round(patch.largeConcurrency)));
    if (patch.chunkSizeMb !== undefined) c.chunkSizeMb = Math.max(4, Math.min(64, Math.round(patch.chunkSizeMb)));
    if (patch.wifiOnly !== undefined) c.wifiOnly = patch.wifiOnly;
    if (patch.mountPath !== undefined && patch.mountPath.trim()) c.mountPath = patch.mountPath.trim();
    if (patch.rcloneRemote !== undefined && patch.rcloneRemote.trim()) c.rcloneRemote = patch.rcloneRemote.trim();
    this.save();
    return this.getPublicState();
  }

  public startAuthUrl(): string {
    const c = this.state.config;
    if (!c.clientId.trim()) {
      throw new Error('Google OAuth Client ID is not configured.');
    }
    const verifier = b64url(randomBytes(32));
    const state = b64url(randomBytes(16));
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    const redirectUri = `http://127.0.0.1:${c.webdavPort}/oauth/callback`;
    this.pendingPkce = { verifier, state, redirectUri };

    const u = new URL(OAUTH_AUTH_URL);
    u.searchParams.set('client_id', c.clientId.trim());
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'https://www.googleapis.com/auth/drive');
    u.searchParams.set('access_type', 'offline');
    u.searchParams.set('prompt', 'consent');
    u.searchParams.set('state', state);
    u.searchParams.set('code_challenge', challenge);
    u.searchParams.set('code_challenge_method', 'S256');
    return u.toString();
  }

  public logout(): GDrivePublicState {
    this.state.config.accessToken = undefined;
    this.state.config.refreshToken = undefined;
    this.state.config.expiresAt = undefined;
    this.state.config.accountEmail = undefined;
    this.save();
    return this.getPublicState();
  }

  private async exchangeCode(code: string, state: string): Promise<string> {
    if (!this.pendingPkce || this.pendingPkce.state !== state) {
      throw new Error('OAuth state mismatch or expired');
    }
    const pkce = this.pendingPkce;
    this.pendingPkce = null;
    const c = this.state.config;
    const body = new URLSearchParams({
      client_id: c.clientId.trim(),
      code,
      code_verifier: pkce.verifier,
      grant_type: 'authorization_code',
      redirect_uri: pkce.redirectUri,
    });
    if (c.clientSecret.trim()) body.set('client_secret', c.clientSecret.trim());

    const resp = await fetch(OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const tok = (await resp.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error_description?: string;
    };
    if (!resp.ok || !tok.access_token) {
      throw new Error(tok.error_description || `Token exchange failed (${resp.status})`);
    }
    c.accessToken = tok.access_token;
    if (tok.refresh_token) c.refreshToken = tok.refresh_token;
    c.expiresAt = Date.now() + ((tok.expires_in ?? 3500) - 60) * 1000;
    this.save();
    await this.refreshAbout();
    for (const rule of this.state.liveRules) {
      if (rule.enabled) {
        this.attachWatcher(rule);
        void this.runLiveSync(rule.id).catch(() => {});
      }
    }
    return c.accountEmail ?? 'Google Drive';
  }

  private async getAccessToken(): Promise<string> {
    const c = this.state.config;
    if (c.accessToken && c.expiresAt && c.expiresAt > Date.now()) return c.accessToken;
    if (!c.refreshToken) throw new Error('Not connected to Google Drive');
    const body = new URLSearchParams({
      client_id: c.clientId.trim(),
      refresh_token: c.refreshToken,
      grant_type: 'refresh_token',
    });
    if (c.clientSecret.trim()) body.set('client_secret', c.clientSecret.trim());
    const resp = await fetch(OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const tok = (await resp.json()) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!resp.ok || !tok.access_token) {
      throw new Error(tok.error_description || 'Failed to refresh Google token');
    }
    c.accessToken = tok.access_token;
    c.expiresAt = Date.now() + ((tok.expires_in ?? 3500) - 60) * 1000;
    this.save();
    return tok.access_token;
  }

  public async refreshAbout(): Promise<GDrivePublicState> {
    const token = await this.getAccessToken();
    const r = await fetch(`${DRIVE_API}/about?fields=user(emailAddress),storageQuota`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) throw new Error(`Drive about failed (${r.status})`);
    const j = (await r.json()) as {
      user?: { emailAddress?: string };
      storageQuota?: { usage?: string; limit?: string };
    };
    this.state.config.accountEmail = j.user?.emailAddress;
    this.state.config.quotaUsageBytes = Number(j.storageQuota?.usage ?? 0);
    this.state.config.quotaLimitBytes = Number(j.storageQuota?.limit ?? 0);
    this.save();
    return this.getPublicState();
  }

  public async listFiles(parentId = 'root', search?: string): Promise<GDriveFile[]> {
    const token = await this.getAccessToken();
    const q = search?.trim()
      ? `trashed = false and name contains '${search.trim().replace(/'/g, "\\'")}'`
      : `'${parentId}' in parents and trashed = false`;

    const out: GDriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const u = new URL(`${DRIVE_API}/files`);
      u.searchParams.set('q', q);
      u.searchParams.set('pageSize', '200');
      u.searchParams.set('orderBy', 'folder,name_natural');
      u.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,size,md5Checksum,sha256Checksum,modifiedTime)');
      if (pageToken) u.searchParams.set('pageToken', pageToken);

      const r = await fetch(u, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) {
        const errJ = (await r.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(errJ.error?.message || `Drive list failed (${r.status})`);
      }
      const j = (await r.json()) as { nextPageToken?: string; files?: Array<Record<string, string>> };
      for (const f of j.files ?? []) {
        out.push({
          id: f.id ?? '',
          name: f.name ?? '',
          mimeType: f.mimeType ?? '',
          size: Number(f.size ?? 0),
          md5Checksum: f.md5Checksum,
          sha256Checksum: f.sha256Checksum,
          modifiedTime: f.modifiedTime,
          isFolder: f.mimeType === FOLDER_MIME,
        });
      }
      pageToken = j.nextPageToken;
    } while (pageToken);

    return out;
  }

  public async findOrCreateFolder(name: string, parentId = 'root'): Promise<string> {
    const token = await this.getAccessToken();
    const escaped = name.replace(/'/g, "\\'");
    const u = new URL(`${DRIVE_API}/files`);
    u.searchParams.set(
      'q',
      `mimeType = '${FOLDER_MIME}' and name = '${escaped}' and '${parentId}' in parents and trashed = false`,
    );
    u.searchParams.set('fields', 'files(id)');
    u.searchParams.set('pageSize', '1');
    const existing = await fetch(u, { headers: { Authorization: `Bearer ${token}` } });
    if (existing.ok) {
      const ej = (await existing.json()) as { files?: Array<{ id: string }> };
      if (ej.files?.[0]?.id) return ej.files[0].id;
    }

    const created = await fetch(`${DRIVE_API}/files?fields=id`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
    });
    if (!created.ok) {
      const errJ = (await created.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new Error(errJ.error?.message || `Create folder failed (${created.status})`);
    }
    const cj = (await created.json()) as { id: string };
    return cj.id;
  }

  public async trashFile(fileId: string): Promise<void> {
    const token = await this.getAccessToken();
    const r = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
    if (!r.ok) throw new Error(`Trash failed (${r.status})`);
  }

  public queueFileUpload(
    localPath: string,
    driveParentId: string,
    deleteLocalAfter: boolean,
    driveFolderName = 'My Drive',
    batchId?: string,
    batchName?: string,
    batchRootLocal?: string,
    batchRootDriveId?: string,
    batchExpectedFiles?: number,
  ): GDriveTransfer {
    const st = statSync(localPath);
    const id = randomUUID();
    const t: GDriveTransfer = {
      id,
      batchId: batchId || id,
      batchName: batchName || basename(localPath),
      direction: 'upload',
      localPath,
      driveId: driveParentId,
      driveFolderName,
      batchRootLocal,
      batchRootDriveId,
      batchExpectedFiles,
      fileName: basename(localPath),
      totalBytes: st.size,
      doneBytes: 0,
      deleteLocalAfter,
      status: 'active',
      speedBps: 0,
      message: 'Queued for persistent upload (survives PC reboots)',
      updatedAt: Date.now(),
    };
    this.state.transfers.unshift(t);
    this.save();
    this.pumpQueue();
    return t;
  }

  public queueFileDownload(
    driveFileId: string,
    fileName: string,
    totalBytes: number,
    destDir: string,
    driveFolderName = 'My Drive',
    batchId?: string,
    batchName?: string,
  ): GDriveTransfer {
    mkdirSync(destDir, { recursive: true });
    const id = randomUUID();
    const t: GDriveTransfer = {
      id,
      batchId: batchId || id,
      batchName: batchName || fileName,
      direction: 'download',
      localPath: join(destDir, fileName),
      driveId: driveFileId,
      driveFolderName,
      fileName,
      totalBytes,
      doneBytes: 0,
      deleteLocalAfter: false,
      status: 'active',
      speedBps: 0,
      message: 'Queued for fast resumable download (survives PC reboots)',
      updatedAt: Date.now(),
    };
    this.state.transfers.unshift(t);
    this.save();
    this.pumpQueue();
    return t;
  }

  /**
   * Fast parallel folder download (reboot-safe via .part + HTTP Range):
   * recursively walks the Drive folder, recreates subfolder hierarchy locally,
   * and queues every file under one dedicated download batch tab.
   */
  public async downloadFolder(
    driveFolderId: string,
    driveFolderName: string,
    destParentDir: string,
  ): Promise<{ queued: number; batchId: string }> {
    const batchId = randomUUID();
    const batchName = driveFolderName || 'Google Drive Folder';
    const rootLocal = join(destParentDir, batchName);
    mkdirSync(rootLocal, { recursive: true });

    let queued = 0;
    const walkRemote = async (folderId: string, localDir: string, remoteLabel: string) => {
      const children = await this.listFiles(folderId);
      for (const item of children) {
        if (item.isFolder) {
          const subLocal = join(localDir, item.name);
          mkdirSync(subLocal, { recursive: true });
          await walkRemote(item.id, subLocal, `${remoteLabel} / ${item.name}`);
        } else {
          this.queueFileDownload(item.id, item.name, item.size, localDir, remoteLabel, batchId, batchName);
          queued += 1;
        }
      }
    };

    await walkRemote(driveFolderId, rootLocal, batchName);
    if (queued === 0) throw new Error(`Folder "${batchName}" has no files to download`);
    return { queued, batchId };
  }

  public async uploadFolder(
    localDir: string,
    driveParentId: string,
    deleteLocalAfter: boolean,
    driveFolderName = 'My Drive',
  ): Promise<{ queued: number; batchId: string }> {
    const files = walkFiles(localDir);
    if (files.length === 0) throw new Error('Folder has no files to upload');

    const batchId = randomUUID();
    const baseName = basename(localDir);
    const rootFolderId = await this.findOrCreateFolder(baseName, driveParentId);
    const dirCache = new Map<string, string>([['', rootFolderId]]);

    const ensureDir = async (relDir: string): Promise<string> => {
      if (dirCache.has(relDir)) return dirCache.get(relDir)!;
      const parts = relDir.split(/[\\/]/).filter(Boolean);
      let curPath = '';
      let curId = rootFolderId;
      for (const p of parts) {
        curPath = curPath ? `${curPath}/${p}` : p;
        if (dirCache.has(curPath)) curId = dirCache.get(curPath)!;
        else {
          curId = await this.findOrCreateFolder(p, curId);
          dirCache.set(curPath, curId);
        }
      }
      return curId;
    };

    const smallFiles: Array<{ path: string; parentId: string; size: number; destLabel: string }> = [];
    const expectedFiles = files.length;
    for (const f of files) {
      const relDir = relative(localDir, dirname(f));
      const parentId = await ensureDir(relDir);
      const size = statSync(f).size;
      const destLabel = relDir ? `${driveFolderName} / ${baseName} / ${relDir}` : `${driveFolderName} / ${baseName}`;
      if (size < SMALL_THRESHOLD) smallFiles.push({ path: f, parentId, size, destLabel });
      else this.queueFileUpload(f, parentId, deleteLocalAfter, destLabel, batchId, baseName, localDir, rootFolderId, expectedFiles);
    }

    if (smallFiles.length > 0) void this.runSmallLane(smallFiles, deleteLocalAfter, localDir, batchId, baseName, rootFolderId, expectedFiles);
    return { queued: files.length, batchId };
  }

  private async runSmallLane(
    items: Array<{ path: string; parentId: string; size: number; destLabel?: string }>,
    deleteLocalAfter: boolean,
    cleanupRoot: string,
    batchId?: string,
    batchName?: string,
    batchRootDriveId?: string,
    batchExpectedFiles?: number,
  ): Promise<void> {
    const epoch = this.smallLaneEpoch;
    const conc = this.state.config.smallConcurrency;
    const queue = [...items];
    const worker = async () => {
      while (queue.length > 0) {
        if (this.smallLaneEpoch !== epoch || (batchId && this.cancelledBatches.has(batchId)) || this.isOnMeteredOrCellular()) break;
        while (batchId && this.pausedBatches.has(batchId) && !this.cancelledBatches.has(batchId) && this.smallLaneEpoch === epoch) {
          await new Promise((r) => setTimeout(r, 500));
        }
        if (this.smallLaneEpoch !== epoch || (batchId && this.cancelledBatches.has(batchId))) break;
        const item = queue.shift();
        if (!item) break;
        try {
          const uploaded = await this.uploadSmallMultipart(item.path, item.parentId);
          // Always verify SHA-256 (or MD5 fallback) before recording receipt or deleting local copy
          let ok = true;
          let verifiedAlgo: 'sha256' | 'md5' | undefined;
          let verifiedHash: string | undefined;
          if (uploaded.sha256Checksum) {
            const localHash = await computeSha256(item.path);
            ok = localHash.toLowerCase() === uploaded.sha256Checksum.toLowerCase();
            if (ok) {
              verifiedAlgo = 'sha256';
              verifiedHash = uploaded.sha256Checksum.toLowerCase();
            }
          } else if (uploaded.md5Checksum) {
            const localHash = await computeMd5(item.path);
            ok = localHash.toLowerCase() === uploaded.md5Checksum.toLowerCase();
            if (ok) {
              verifiedAlgo = 'md5';
              verifiedHash = uploaded.md5Checksum.toLowerCase();
            }
          }
          if (!ok) throw new Error('Checksum mismatch on small upload');
          let deletedLocal = false;
          if (deleteLocalAfter && ok && verifiedAlgo) {
            unlinkSync(item.path);
            this.state.totalFreedBytes += item.size;
            deletedLocal = true;
          }
          // Persist verified receipt so every file (including small <8 MiB files) appears in the batch proof
          const id = randomUUID();
          const label = verifiedAlgo === 'sha256' ? 'SHA-256' : verifiedAlgo === 'md5' ? 'MD5' : '';
          this.state.transfers.unshift({
            id,
            batchId: batchId || id,
            batchName: batchName || basename(item.path),
            direction: 'upload',
            localPath: item.path,
            driveId: item.parentId,
            driveFolderName: item.destLabel || 'My Drive',
            batchRootLocal: cleanupRoot,
            batchRootDriveId,
            batchExpectedFiles,
            fileName: basename(item.path),
            totalBytes: item.size,
            doneBytes: item.size,
            deleteLocalAfter,
            deletedLocal,
            verified: verifiedAlgo,
            verifiedHash,
            status: 'completed',
            speedBps: 0,
            message: deletedLocal
              ? `✓ ${label} verified & deleted offline copy`
              : verifiedAlgo
                ? `Upload completed · ✓ ${label} verified (exact match)`
                : 'Upload completed',
            updatedAt: Date.now(),
          });
          this.save();
        } catch {
          if (this.smallLaneEpoch === epoch && (!batchId || !this.cancelledBatches.has(batchId))) {
            this.queueFileUpload(item.path, item.parentId, deleteLocalAfter, item.destLabel, batchId, batchName, cleanupRoot, batchRootDriveId, batchExpectedFiles);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(conc, items.length) }, () => worker()));
    if (deleteLocalAfter && this.smallLaneEpoch === epoch && (!batchId || !this.cancelledBatches.has(batchId))) {
      this.pruneEmptyDirs(cleanupRoot);
    }
  }

  private pruneEmptyDirs(root: string): void {
    try {
      for (const e of readdirSync(root, { withFileTypes: true })) {
        if (e.isDirectory()) this.pruneEmptyDirs(join(root, e.name));
      }
      if (readdirSync(root).length === 0) rmSync(root, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  private async uploadSmallMultipart(localPath: string, parentId: string): Promise<{ id: string; md5Checksum?: string; sha256Checksum?: string }> {
    const data = readFileSync(localPath);
    const boundary = `meshdrop_${randomUUID().replace(/-/g, '')}`;
    const meta = JSON.stringify({ name: basename(localPath), parents: [parentId] });
    const head = Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--`);
    const body = Buffer.concat([head, data, tail]);

    for (let attempt = 1; attempt <= 5; attempt++) {
      const token = await this.getAccessToken();
      const r = await fetch(`${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,md5Checksum,sha256Checksum`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      });
      if (r.ok) return (await r.json()) as { id: string; md5Checksum?: string; sha256Checksum?: string };
      if ((r.status === 429 || r.status === 403 || r.status >= 500) && attempt < 5) {
        await new Promise((res) => setTimeout(res, 400 * (1 << attempt)));
        continue;
      }
      throw new Error(`Multipart upload failed (${r.status})`);
    }
    throw new Error('Multipart upload exhausted retries');
  }

  public pauseTransfer(id: string): GDrivePublicState {
    this.pausedIds.add(id);
    const t = this.state.transfers.find((x) => x.id === id);
    if (t && t.status === 'active') {
      t.status = 'paused';
      t.speedBps = 0;
      t.message = 'Paused — will resume from exact byte';
      t.updatedAt = Date.now();
      this.save();
    }
    return this.getPublicState();
  }

  public resumeTransfer(id: string): GDrivePublicState {
    this.pausedIds.delete(id);
    const t = this.state.transfers.find((x) => x.id === id);
    if (t) {
      t.status = 'active';
      t.message = 'Resuming from last saved byte...';
      t.updatedAt = Date.now();
      this.save();
      this.kickTransfer(id);
    }
    return this.getPublicState();
  }

  public removeTransfer(id: string): GDrivePublicState {
    this.pausedIds.add(id);
    this.state.transfers = this.state.transfers.filter((x) => x.id !== id);
    this.save();
    return this.getPublicState();
  }

  public cancelAllTransfers(): GDrivePublicState {
    this.smallLaneEpoch += 1;
    for (const t of this.state.transfers) {
      if (t.status === 'active' || t.status === 'paused') {
        this.pausedIds.add(t.id);
      }
    }
    this.state.transfers = this.state.transfers.filter((t) => t.status === 'completed');
    this.save();
    return this.getPublicState();
  }

  /** Remove completed transfer history entries (never touches files on disk or Drive). */
  public clearCompleted(direction?: 'upload' | 'download', batchId?: string): GDrivePublicState {
    this.state.transfers = this.state.transfers.filter((t) => {
      if (t.status !== 'completed') return true;
      if (direction && t.direction !== direction) return true;
      if (batchId && t.batchId !== batchId) return true;
      return false;
    });
    this.save();
    return this.getPublicState();
  }

  public pauseBatch(batchId: string): GDrivePublicState {
    this.pausedBatches.add(batchId);
    for (const t of this.state.transfers) {
      if (t.batchId === batchId && t.status === 'active') {
        this.pausedIds.add(t.id);
        t.status = 'paused';
        t.speedBps = 0;
        t.message = 'Batch paused — click Resume to continue from exact byte';
        t.updatedAt = Date.now();
      }
    }
    this.save();
    return this.getPublicState();
  }

  public resumeBatch(batchId: string): GDrivePublicState {
    this.pausedBatches.delete(batchId);
    this.cancelledBatches.delete(batchId);
    for (const t of this.state.transfers) {
      if (t.batchId === batchId && (t.status === 'paused' || t.status === 'failed')) {
        this.pausedIds.delete(t.id);
        t.status = 'active';
        t.message = 'Resuming batch from last saved byte...';
        t.updatedAt = Date.now();
      }
    }
    this.save();
    this.pumpQueue();
    return this.getPublicState();
  }

  public cancelBatch(batchId: string): GDrivePublicState {
    this.cancelledBatches.add(batchId);
    this.pausedBatches.delete(batchId);
    for (const t of this.state.transfers) {
      if (t.batchId === batchId) this.pausedIds.add(t.id);
    }
    this.state.transfers = this.state.transfers.filter((t) => t.batchId !== batchId || t.status === 'completed');
    this.save();
    return this.getPublicState();
  }

  /**
   * Set batch priority: 2 = High (upload/download first, preempts lower-priority batches after their current chunk),
   * 0 = Normal, -1 = Low (runs in background after normal/high batches).
   */
  public setBatchPriority(batchId: string, priority: number): GDrivePublicState {
    const prio = priority > 0 ? 2 : priority < 0 ? -1 : 0;
    const inBatch: GDriveTransfer[] = [];
    const others: GDriveTransfer[] = [];
    for (const t of this.state.transfers) {
      if (t.batchId === batchId) {
        t.priority = prio;
        if (prio > 0) this.yieldedIds.delete(t.id);
        if (t.status === 'active' && prio > 0 && !this.runningIds.has(t.id)) {
          t.message = 'High priority — taking next available upload slot...';
        }
        inBatch.push(t);
      } else {
        others.push(t);
      }
    }
    // Move high-priority batch to the front so tie-breaking favors the most recently boosted batch
    if (prio > 0 && inBatch.length > 0) {
      this.state.transfers = [...inBatch, ...others];
    }
    // Preempt any currently-running lower-priority transfers of the same direction cleanly after their current chunk
    const batchDir = inBatch[0]?.direction;
    const hasPendingInBatch = inBatch.some((t) => t.status === 'active' && !this.runningIds.has(t.id) && !this.pausedIds.has(t.id));
    if (hasPendingInBatch && batchDir) {
      for (const runId of this.runningIds) {
        const running = this.state.transfers.find((x) => x.id === runId);
        if (running && running.direction === batchDir && running.batchId !== batchId && (running.priority ?? 0) < prio) {
          this.yieldedIds.add(runId);
        }
      }
    }
    this.save();
    this.pumpQueue();
    return this.getPublicState();
  }

  public pauseAllTransfers(): GDrivePublicState {
    this.smallLaneEpoch += 1;
    for (const t of this.state.transfers) {
      if (t.status === 'active') {
        this.pausedIds.add(t.id);
        t.status = 'paused';
        t.speedBps = 0;
        t.message = 'Paused — click Resume All to continue from exact byte';
        t.updatedAt = Date.now();
      }
    }
    this.save();
    return this.getPublicState();
  }

  public resumeAllTransfers(): GDrivePublicState {
    for (const t of this.state.transfers) {
      if (t.status === 'paused' || t.status === 'failed') {
        this.pausedIds.delete(t.id);
        t.status = 'active';
        t.message = 'Queued to resume from last saved byte...';
        t.updatedAt = Date.now();
      }
    }
    this.save();
    this.pumpQueue();
    return this.getPublicState();
  }

  private pumpQueue(): void {
    // Independent concurrency pools for uploads vs downloads so active uploads never starve downloads (full-duplex).
    const upLimit = Math.max(1, this.state.config.largeConcurrency || 4);
    const downLimit = Math.max(4, upLimit);

    let runningUp = 0;
    let runningDown = 0;
    for (const id of this.runningIds) {
      const tr = this.state.transfers.find((x) => x.id === id);
      if (tr?.direction === 'download') runningDown += 1;
      else runningUp += 1;
    }

    const pumpDir = (dir: 'upload' | 'download', current: number, max: number) => {
      let count = current;
      if (count >= max) return;
      const candidates = this.state.transfers
        .filter((t) => t.direction === dir && t.status === 'active' && !this.runningIds.has(t.id) && !this.pausedIds.has(t.id))
        .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
      for (const t of candidates) {
        if (count >= max) break;
        this.yieldedIds.delete(t.id);
        this.kickTransfer(t.id);
        count += 1;
      }
    };

    pumpDir('download', runningDown, downLimit);
    pumpDir('upload', runningUp, upLimit);
  }

  private kickTransfer(id: string): void {
    if (this.runningIds.has(id)) return;
    const t = this.state.transfers.find((x) => x.id === id);
    if (!t || t.status !== 'active') return;
    this.runningIds.add(id);

    const run = t.direction === 'upload' ? this.runResumableUpload(t) : this.runResumableDownload(t);
    void run
      .catch((err: unknown) => {
        if (t.status === 'active' && isTransient(err)) {
          // No network yet (just after boot), Wi-Fi drop or disk not mounted: wait and resume from the saved byte.
          t.speedBps = 0;
          t.message = 'Waiting for network or disk — resumes by itself';
          t.updatedAt = Date.now();
          this.save();
          setTimeout(() => this.pumpQueue(), 30_000);
          return;
        }
        if (t.status !== 'paused') {
          t.status = 'failed';
          t.speedBps = 0;
          t.message = err instanceof Error ? err.message : String(err);
          t.updatedAt = Date.now();
          this.save();
        }
      })
      .finally(() => {
        this.runningIds.delete(id);
        this.pumpQueue();
      });
  }

  private isOnMeteredOrCellular(): boolean {
    if (this.state.config.wifiOnly === false) return false;
    if (process.platform !== 'linux') return false;
    try {
      const r = spawnSync('nmcli', ['-t', '-f', 'TYPE,STATE,METERED', 'device', 'status'], { encoding: 'utf8', timeout: 1500 });
      if (r.status !== 0 || !r.stdout) return false;
      const lines = r.stdout.split('\n').filter(Boolean);
      const connected = lines.filter((l) => l.includes(':connected:'));
      if (connected.length === 0) return false;
      const hasUnmetered = connected.some((l) => {
        const [type, , metered] = l.split(':');
        return (type === 'wifi' || type === 'ethernet') && metered !== 'yes';
      });
      return !hasUnmetered;
    } catch {
      return false;
    }
  }

  private async runResumableUpload(t: GDriveTransfer): Promise<void> {
    if (this.isOnMeteredOrCellular()) {
      t.message = 'Waiting for unmetered Wi-Fi (cellular/metered connection detected)';
      t.speedBps = 0;
      t.updatedAt = Date.now();
      this.save();
      return;
    }
    if (!existsSync(t.localPath)) throw new Error(`Local file missing: ${t.localPath}`);
    const totalSize = statSync(t.localPath).size;
    t.totalBytes = totalSize;

    if (totalSize < SMALL_THRESHOLD) {
      const up = await this.uploadSmallMultipart(t.localPath, t.driveId);
      t.doneBytes = totalSize;
      await this.finalizeUpload(t, up.md5Checksum);
      return;
    }

    let offset = 0;
    if (t.sessionUri) {
      try {
        const probe = await fetch(t.sessionUri, {
          method: 'PUT',
          headers: { 'Content-Length': '0', 'Content-Range': `bytes */${totalSize}` },
        });
        if (probe.status === 308) {
          await probe.body?.cancel().catch(() => {});
          const range = probe.headers.get('Range');
          if (range) {
            const end = Number(range.split('-')[1]);
            if (Number.isFinite(end)) offset = end + 1;
          }
        } else if (probe.ok) {
          const j = (await probe.json()) as { md5Checksum?: string; sha256Checksum?: string };
          t.doneBytes = totalSize;
          await this.finalizeUpload(t, j.sha256Checksum, j.md5Checksum);
          return;
        } else {
          t.sessionUri = undefined;
          offset = 0;
        }
      } catch (err) {
        // Keep the session: a network error (e.g. right after boot) must not restart the file from byte 0.
        throw err;
      }
    }

    if (!t.sessionUri) {
      const token = await this.getAccessToken();
      const init = await fetch(`${DRIVE_UPLOAD_API}/files?uploadType=resumable&fields=id,md5Checksum,sha256Checksum`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': 'application/octet-stream',
          'X-Upload-Content-Length': String(totalSize),
        },
        body: JSON.stringify({ name: t.fileName, parents: [t.driveId] }),
      });
      const loc = init.headers.get('Location');
      if (!init.ok || !loc) throw new Error(`Failed to start resumable session (${init.status})`);
      t.sessionUri = loc;
      t.doneBytes = 0;
      t.message = `Uploading in ${this.state.config.chunkSizeMb} MB chunks (safe to reboot PC)`;
      t.updatedAt = Date.now();
      this.save();
    }

    const chunkSize = this.state.config.chunkSizeMb * 1024 * 1024;
    t.message = offset > 0 ? 'Uploading (resumed from last saved byte)' : 'Uploading';
    t.updatedAt = Date.now();
    this.save();
    const fh = await fsOpen(t.localPath, 'r');
    const buf = Buffer.allocUnsafe(chunkSize);
    const startTs = Date.now();
    const startOffset = offset;

    try {
      while (offset < totalSize) {
        if (this.pausedIds.has(t.id)) return;
        if (this.yieldedIds.has(t.id)) {
          this.yieldedIds.delete(t.id);
          t.speedBps = 0;
          t.message = 'Waiting for higher-priority batch — auto-resumes next';
          t.updatedAt = Date.now();
          this.save();
          return;
        }
        const toRead = Math.min(chunkSize, totalSize - offset);
        const { bytesRead } = await fh.read(buf, 0, toRead, offset);
        if (bytesRead <= 0) break;

        const slice = buf.subarray(0, bytesRead);
        const rangeHeader = `bytes ${offset}-${offset + bytesRead - 1}/${totalSize}`;

        let doneChunk = false;
        for (let attempt = 1; attempt <= 6; attempt++) {
          if (this.pausedIds.has(t.id)) return;
          if (this.isOnMeteredOrCellular()) {
            t.message = 'Waiting for unmetered Wi-Fi (hotspot/cellular detected)';
            t.speedBps = 0;
            this.save();
            return;
          }
          try {
            const r = await fetch(t.sessionUri!, {
              method: 'PUT',
              headers: { 'Content-Length': String(bytesRead), 'Content-Range': rangeHeader },
              body: slice,
            });
            if (r.status === 308) {
              // Drain the empty 308 body, or undici keeps each response alive (MeshDrop grew to ~6 GB).
              await r.body?.cancel().catch(() => {});
              offset += bytesRead;
              t.doneBytes = offset;
              const elapsed = Math.max(0.2, (Date.now() - startTs) / 1000);
              t.speedBps = Math.round((offset - startOffset) / elapsed);
              t.updatedAt = Date.now();
              this.save();
              doneChunk = true;
              break;
            }
            if (r.ok) {
              const j = (await r.json()) as { md5Checksum?: string; sha256Checksum?: string };
              t.doneBytes = totalSize;
              await this.finalizeUpload(t, j.sha256Checksum, j.md5Checksum);
              return;
            }
            if ((r.status === 429 || r.status >= 500) && attempt < 6) {
              await new Promise((res) => setTimeout(res, 600 * (1 << attempt)));
              continue;
            }
            throw new Error(`Upload chunk failed (${r.status})`);
          } catch (err) {
            if (attempt < 6) {
              await new Promise((res) => setTimeout(res, 800 * attempt));
              continue;
            }
            throw err;
          }
        }
        if (!doneChunk) throw new Error('Chunk upload retries exhausted');
      }
    } finally {
      await fh.close();
    }
  }

  private async finalizeUpload(t: GDriveTransfer, remoteSha256?: string, remoteMd5?: string): Promise<void> {
    // Always verify uploaded file integrity with SHA-256 (or MD5 fallback), even when keeping local files.
    let verified = false;
    if (remoteSha256) {
      t.message = 'Verifying SHA-256 checksum...';
      this.save();
      const localHash = await computeSha256(t.localPath);
      if (localHash.toLowerCase() === remoteSha256.toLowerCase()) {
        t.verified = 'sha256';
        t.verifiedHash = remoteSha256.toLowerCase();
        verified = true;
      } else {
        t.verified = 'mismatch';
        t.status = 'failed';
        t.speedBps = 0;
        t.message = 'SHA-256 mismatch — upload did not match local file; kept local copy safe';
        t.updatedAt = Date.now();
        this.save();
        return;
      }
    } else if (remoteMd5) {
      t.message = 'Verifying MD5 checksum...';
      this.save();
      const localHash = await computeMd5(t.localPath);
      if (localHash.toLowerCase() === remoteMd5.toLowerCase()) {
        t.verified = 'md5';
        t.verifiedHash = remoteMd5.toLowerCase();
        verified = true;
      } else {
        t.verified = 'mismatch';
        t.status = 'failed';
        t.speedBps = 0;
        t.message = 'MD5 mismatch — upload did not match local file; kept local copy safe';
        t.updatedAt = Date.now();
        this.save();
        return;
      }
    }

    const label = t.verified === 'sha256' ? 'SHA-256' : t.verified === 'md5' ? 'MD5' : '';
    if (t.deleteLocalAfter && verified) {
      unlinkSync(t.localPath);
      this.state.totalFreedBytes += t.totalBytes;
      t.deletedLocal = true;
      t.message = `✓ ${label} verified & deleted offline copy`;
    } else if (verified) {
      t.message = `Upload completed · ✓ ${label} verified (exact match)`;
    } else {
      t.message = 'Upload completed';
    }
    t.status = 'completed';
    t.speedBps = 0;
    t.updatedAt = Date.now();
    this.save();
  }

  /**
   * Full zero-data-loss recursive integrity audit: compares every file in `localDir`
   * against `driveFolderId` by relative path, exact byte size, and SHA-256 (or MD5 fallback).
   */
  public async verifyFolder(localDir: string, driveFolderId: string, driveFolderName = 'Google Drive'): Promise<GDriveVerifyReport> {
    if (!existsSync(localDir)) throw new Error(`Local folder not found: ${localDir}`);
    const localFiles = walkFiles(localDir);

    // Walk remote folder recursively and index by normalized relative path
    const remoteMap = new Map<string, GDriveFile>();
    const walkRemote = async (folderId: string, prefix: string) => {
      const children = await this.listFiles(folderId);
      for (const item of children) {
        const rel = prefix ? `${prefix}/${item.name}` : item.name;
        if (item.isFolder) {
          await walkRemote(item.id, rel);
        } else {
          // If duplicate file names exist on Drive, prefer the newest or matching-size one
          const prev = remoteMap.get(rel);
          if (!prev || (item.modifiedTime && (!prev.modifiedTime || item.modifiedTime > prev.modifiedTime))) {
            remoteMap.set(rel, item);
          }
        }
      }
    };
    await walkRemote(driveFolderId, '');

    const missing: GDriveVerifyIssue[] = [];
    const mismatched: GDriveVerifyIssue[] = [];
    let totalLocalBytes = 0;
    let verifiedFiles = 0;
    let verifiedBytes = 0;
    let usedSha256 = false;
    const matchedRemoteKeys = new Set<string>();

    for (const fullPath of localFiles) {
      const relPath = relative(localDir, fullPath).split('\\').join('/');
      const size = statSync(fullPath).size;
      totalLocalBytes += size;
      const remote = remoteMap.get(relPath);
      if (!remote) {
        missing.push({ localPath: fullPath, relPath, size });
        continue;
      }
      matchedRemoteKeys.add(relPath);
      if (remote.size !== size) {
        mismatched.push({
          localPath: fullPath,
          relPath,
          size,
          reason: `Size mismatch (local ${size} B vs Drive ${remote.size} B)`,
        });
        continue;
      }
      if (remote.sha256Checksum) {
        usedSha256 = true;
        const localSha = await computeSha256(fullPath);
        if (localSha.toLowerCase() !== remote.sha256Checksum.toLowerCase()) {
          mismatched.push({ localPath: fullPath, relPath, size, reason: 'SHA-256 checksum mismatch' });
          continue;
        }
      } else if (remote.md5Checksum) {
        const localMd5 = await computeMd5(fullPath);
        if (localMd5.toLowerCase() !== remote.md5Checksum.toLowerCase()) {
          mismatched.push({ localPath: fullPath, relPath, size, reason: 'MD5 checksum mismatch' });
          continue;
        }
      }
      verifiedFiles += 1;
      verifiedBytes += size;
    }

    const extraRemoteFiles = Math.max(0, remoteMap.size - matchedRemoteKeys.size);
    const safeToDelete =
      localFiles.length > 0 && missing.length === 0 && mismatched.length === 0 && verifiedFiles === localFiles.length;

    return {
      localDir,
      driveFolderId,
      driveFolderName,
      checkedAt: Date.now(),
      totalLocalFiles: localFiles.length,
      totalLocalBytes,
      verifiedFiles,
      verifiedBytes,
      extraRemoteFiles,
      algorithm: usedSha256 ? 'SHA-256' : 'MD5',
      missing,
      mismatched,
      safeToDelete,
    };
  }

  /** Re-upload only missing or mismatched files from a verification report under a high-priority batch. */
  public async uploadMissingFiles(
    localDir: string,
    driveFolderId: string,
    driveFolderName: string,
    relPaths: string[],
  ): Promise<{ queued: number; batchId: string }> {
    if (!relPaths.length) return { queued: 0, batchId: '' };
    const batchId = randomUUID();
    const batchName = `Fix missing: ${basename(localDir) || driveFolderName}`;
    const dirCache = new Map<string, string>([['', driveFolderId]]);

    const ensureDir = async (relDir: string): Promise<string> => {
      if (dirCache.has(relDir)) return dirCache.get(relDir)!;
      const parts = relDir.split(/[\\/]/).filter(Boolean);
      let curPath = '';
      let curId = driveFolderId;
      for (const p of parts) {
        curPath = curPath ? `${curPath}/${p}` : p;
        if (dirCache.has(curPath)) curId = dirCache.get(curPath)!;
        else {
          curId = await this.findOrCreateFolder(p, curId);
          dirCache.set(curPath, curId);
        }
      }
      return curId;
    };

    let queued = 0;
    for (const rel of relPaths) {
      const fullPath = join(localDir, rel);
      if (!existsSync(fullPath)) continue;
      const relDir = dirname(rel) === '.' ? '' : dirname(rel);
      const parentId = await ensureDir(relDir);
      const destLabel = relDir ? `${driveFolderName} / ${relDir}` : driveFolderName;
      const t = this.queueFileUpload(fullPath, parentId, false, destLabel, batchId, batchName, localDir, driveFolderId);
      t.priority = 2;
      queued += 1;
    }
    this.save();
    this.pumpQueue();
    return { queued, batchId };
  }

  private async runResumableDownload(t: GDriveTransfer): Promise<void> {
    const partPath = `${t.localPath}.part`;
    let downloaded = existsSync(partPath) ? statSync(partPath).size : 0;
    const token = await this.getAccessToken();
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (downloaded > 0) headers.Range = `bytes=${downloaded}-`;

    const r = await fetch(`${DRIVE_API}/files/${encodeURIComponent(t.driveId)}?alt=media`, { headers });
    if (!r.ok || !r.body) throw new Error(`Download failed (${r.status})`);

    if (!t.totalBytes) {
      const cl = Number(r.headers.get('content-length') ?? 0);
      if (cl > 0) t.totalBytes = downloaded + cl;
    }

    const ws = createWriteStream(partPath, { flags: 'a' });
    const reader = r.body.getReader();
    const startTs = Date.now();
    const startBytes = downloaded;
    let sinceSave = 0;

    try {
      while (true) {
        if (this.pausedIds.has(t.id)) {
          await reader.cancel();
          return;
        }
        if (this.yieldedIds.has(t.id)) {
          this.yieldedIds.delete(t.id);
          await reader.cancel();
          t.speedBps = 0;
          t.message = 'Waiting for higher-priority batch — auto-resumes next';
          t.updatedAt = Date.now();
          this.save();
          return;
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          ws.write(value);
          downloaded += value.byteLength;
          sinceSave += value.byteLength;
          if (sinceSave >= 4 * 1024 * 1024) {
            sinceSave = 0;
            t.doneBytes = downloaded;
            const elapsed = Math.max(0.2, (Date.now() - startTs) / 1000);
            t.speedBps = Math.round((downloaded - startBytes) / elapsed);
            t.message = 'Downloading (safe to pause or reboot PC)';
            t.updatedAt = Date.now();
            this.save();
          }
        }
      }
    } finally {
      await new Promise<void>((res) => ws.end(res));
    }

    // Verify downloaded file with SHA-256 (or MD5 fallback) before renaming .part -> final file
    try {
      const verifyTok = await this.getAccessToken();
      const metaRes = await fetch(
        `${DRIVE_API}/files/${encodeURIComponent(t.driveId)}?fields=sha256Checksum,md5Checksum`,
        { headers: { Authorization: `Bearer ${verifyTok}` } },
      );
      if (metaRes.ok) {
        const meta = (await metaRes.json()) as { sha256Checksum?: string; md5Checksum?: string };
        if (meta.sha256Checksum) {
          t.message = 'Verifying SHA-256 checksum...';
          this.save();
          const localSha = await computeSha256(partPath);
          if (localSha.toLowerCase() !== meta.sha256Checksum.toLowerCase()) {
            try { unlinkSync(partPath); } catch { /* ignore */ }
            t.verified = 'mismatch';
            t.doneBytes = 0;
            throw new Error('Download SHA-256 mismatch — corrupted partial file discarded; click Resume to retry');
          }
          t.verified = 'sha256';
          t.verifiedHash = meta.sha256Checksum.toLowerCase();
        } else if (meta.md5Checksum) {
          t.message = 'Verifying MD5 checksum...';
          this.save();
          const localMd5 = await computeMd5(partPath);
          if (localMd5.toLowerCase() !== meta.md5Checksum.toLowerCase()) {
            try { unlinkSync(partPath); } catch { /* ignore */ }
            t.verified = 'mismatch';
            t.doneBytes = 0;
            throw new Error('Download MD5 mismatch — corrupted partial file discarded; click Resume to retry');
          }
          t.verified = 'md5';
          t.verifiedHash = meta.md5Checksum.toLowerCase();
        }
      }
    } catch (err) {
      if (t.verified === 'mismatch') throw err;
      // Non-fatal metadata fetch hiccup: still allow saving downloaded file
    }

    renameSync(partPath, t.localPath);
    t.doneBytes = downloaded;
    if (t.totalBytes < downloaded) t.totalBytes = downloaded;
    t.status = 'completed';
    t.speedBps = 0;
    const vLabel = t.verified === 'sha256' ? ' · ✓ SHA-256 verified' : t.verified === 'md5' ? ' · ✓ MD5 verified' : '';
    t.message = `Saved to ${t.localPath}${vLabel}`;
    t.updatedAt = Date.now();
    this.save();
  }

  public addLiveRule(localPath: string, driveFolderId: string, driveFolderName: string, deleteLocalAfter: boolean): GDrivePublicState {
    const rule: GDriveLiveRule = {
      id: randomUUID(),
      localPath,
      driveFolderId,
      driveFolderName,
      deleteLocalAfter,
      enabled: true,
      lastStatus: 'Watching for live changes...',
      synced: {},
    };
    this.state.liveRules.unshift(rule);
    this.save();
    this.attachWatcher(rule);
    void this.runLiveSync(rule.id).catch(() => {});
    return this.getPublicState();
  }

  public removeLiveRule(id: string): GDrivePublicState {
    this.watchers.get(id)?.close();
    this.watchers.delete(id);
    const timer = this.debounceTimers.get(id);
    if (timer) clearTimeout(timer);
    this.debounceTimers.delete(id);
    this.state.liveRules = this.state.liveRules.filter((r) => r.id !== id);
    this.save();
    return this.getPublicState();
  }

  private attachWatcher(rule: GDriveLiveRule): void {
    if (this.watchers.has(rule.id) || !existsSync(rule.localPath)) return;
    try {
      const w = watch(rule.localPath, { recursive: true }, () => {
        const existing = this.debounceTimers.get(rule.id);
        if (existing) clearTimeout(existing);
        this.debounceTimers.set(
          rule.id,
          setTimeout(() => {
            void this.runLiveSync(rule.id).catch(() => {});
          }, 2000),
        );
      });
      this.watchers.set(rule.id, w);
    } catch {
      // Periodic 2-min sync still covers filesystems without recursive fs.watch
    }
  }

  public async runLiveSync(ruleId: string): Promise<GDrivePublicState> {
    if (this.liveSyncing.has(ruleId)) return this.getPublicState();
    const rule = this.state.liveRules.find((r) => r.id === ruleId);
    if (!rule || !existsSync(rule.localPath)) return this.getPublicState();

    this.liveSyncing.add(ruleId);
    rule.synced ??= {};
    let uploadedCount = 0;

    try {
      const files = walkFiles(rule.localPath);
      const dirCache = new Map<string, string>([['', rule.driveFolderId]]);

      const ensureDir = async (relDir: string): Promise<string> => {
        if (dirCache.has(relDir)) return dirCache.get(relDir)!;
        const parts = relDir.split(/[\\/]/).filter(Boolean);
        let curPath = '';
        let curId = rule.driveFolderId;
        for (const p of parts) {
          curPath = curPath ? `${curPath}/${p}` : p;
          if (dirCache.has(curPath)) curId = dirCache.get(curPath)!;
          else {
            curId = await this.findOrCreateFolder(p, curId);
            dirCache.set(curPath, curId);
          }
        }
        return curId;
      };

      for (const f of files) {
        const st = statSync(f);
        const rel = relative(rule.localPath, f);
        const sig = `${st.size}:${Math.floor(st.mtimeMs)}`;
        if (rule.synced[rel] === sig) continue;

        const parentId = await ensureDir(relative(rule.localPath, dirname(f)));
        if (st.size < SMALL_THRESHOLD) {
          const up = await this.uploadSmallMultipart(f, parentId);
          if (rule.deleteLocalAfter && up.md5Checksum) {
            const localMd5 = await computeMd5(f);
            if (localMd5.toLowerCase() === up.md5Checksum.toLowerCase()) {
              unlinkSync(f);
              this.state.totalFreedBytes += st.size;
            }
          }
        } else {
          this.queueFileUpload(
            f,
            parentId,
            rule.deleteLocalAfter,
            rule.driveFolderName || 'My Drive',
            `live:${rule.id}`,
            `Live Sync: ${basename(rule.localPath) || rule.driveFolderName}`,
          );
        }
        rule.synced[rel] = sig;
        uploadedCount++;
      }

      rule.lastSyncAt = Date.now();
      rule.lastStatus = uploadedCount > 0 ? `Synced ${uploadedCount} changed file(s)` : 'Up to date (watching live)';
      this.save();
    } catch (err) {
      rule.lastStatus = err instanceof Error ? err.message : String(err);
      this.save();
    } finally {
      this.liveSyncing.delete(ruleId);
    }
    return this.getPublicState();
  }

  public startMount(): GDrivePublicState {
    if (!this.hasRclone()) {
      throw new Error('rclone is not installed. Use the built-in WebDAV URL in Harbor Files, or install rclone first.');
    }
    if (this.rcloneProc && this.rcloneProc.exitCode === null) return this.getPublicState();
    const { rcloneRemote, mountPath } = this.state.config;
    mkdirSync(mountPath, { recursive: true });
    this.rcloneProc = spawn(
      'rclone',
      ['mount', rcloneRemote, mountPath, '--vfs-cache-mode', 'full', '--vfs-cache-max-size', '10G', '--dir-cache-time', '5m'],
      { stdio: 'ignore' },
    );
    return this.getPublicState();
  }

  public stopMount(): GDrivePublicState {
    if (process.platform === 'linux') {
      spawnSync('gio', ['mount', '-u', `dav://127.0.0.1:${this.state.config.webdavPort}/webdav/`], { stdio: 'ignore' });
      spawnSync('fusermount3', ['-uz', this.state.config.mountPath], { stdio: 'ignore' });
    }
    if (this.rcloneProc) {
      this.rcloneProc.kill();
      this.rcloneProc = null;
    }
    return this.getPublicState();
  }

  private startLocalHttpServer(): void {
    if (this.server) return;
    const srv = createServer((req, res) => {
      void this.handleHttp(req, res).catch((err) => {
        res.statusCode = 500;
        res.end(err instanceof Error ? err.message : String(err));
      });
    });
    srv.on('error', () => {
      /* ignore if port busy */
    });
    srv.listen(this.state.config.webdavPort, '127.0.0.1');
    this.server = srv;
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.state.config.webdavPort}`);

    if (url.pathname === '/oauth/callback') {
      const err = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      if (err || !code || !state) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(`<h2>Sign-in cancelled</h2><p>${xmlEscape(err ?? 'Missing OAuth parameters')}</p>`);
        return;
      }
      const email = await this.exchangeCode(code, state);
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        `<html><body style="font-family:sans-serif;background:#0b0f19;color:#f1f5f9;padding:40px"><h2>Google Drive Connected!</h2><p>Signed in as <b>${xmlEscape(email)}</b>. You can close this tab and return to MeshDrop.</p></body></html>`,
      );
      return;
    }

    if (url.pathname === '/webdav' || url.pathname.startsWith('/webdav/')) {
      await this.handleWebdav(req, res, url.pathname.replace(/^\/webdav\/?/, ''));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, webdav: '/webdav/' }));
  }

  private async handleWebdav(req: IncomingMessage, res: ServerResponse, relRaw: string): Promise<void> {
    const method = req.method ?? 'GET';
    if (method === 'OPTIONS') {
      res.writeHead(200, { DAV: '1', Allow: 'OPTIONS, GET, HEAD, PROPFIND, MKCOL' });
      res.end();
      return;
    }

    const segments = relRaw.split('/').filter(Boolean).map((s) => decodeURIComponent(s));

    if (method === 'MKCOL') {
      if (segments.length === 0) {
        res.writeHead(405);
        res.end();
        return;
      }
      const newName = segments[segments.length - 1]!;
      const parentSegs = segments.slice(0, -1);
      let parentId = 'root';
      for (const seg of parentSegs) {
        const children = await this.listFiles(parentId);
        const found = children.find((c) => c.name === seg && c.isFolder);
        if (!found) {
          res.writeHead(409);
          res.end('Parent folder not found');
          return;
        }
        parentId = found.id;
      }
      await this.findOrCreateFolder(newName, parentId);
      res.writeHead(201);
      res.end();
      return;
    }
    let cur: GDriveFile = { id: 'root', name: 'My Drive', mimeType: FOLDER_MIME, size: 0, isFolder: true };
    for (const seg of segments) {
      const children = await this.listFiles(cur.id);
      const found = children.find((c) => c.name === seg);
      if (!found) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      cur = found;
    }

    if (method === 'PROPFIND') {
      const depth = req.headers.depth ?? '1';
      const baseHref =
        segments.length === 0
          ? '/webdav/'
          : `/webdav/${segments.map((s) => encodeURIComponent(s)).join('/')}${cur.isFolder ? '/' : ''}`;

      const entryXml = (href: string, f: GDriveFile) =>
        `<D:response><D:href>${xmlEscape(href)}</D:href><D:propstat><D:prop><D:displayname>${xmlEscape(f.name)}</D:displayname>${
          f.isFolder
            ? '<D:resourcetype><D:collection/></D:resourcetype>'
            : `<D:resourcetype/><D:getcontentlength>${f.size}</D:getcontentlength><D:getcontenttype>${xmlEscape(f.mimeType)}</D:getcontenttype>`
        }</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;

      let body = entryXml(baseHref, cur);
      if (cur.isFolder && depth !== '0') {
        const children = await this.listFiles(cur.id);
        for (const ch of children) {
          body += entryXml(`${baseHref}${encodeURIComponent(ch.name)}${ch.isFolder ? '/' : ''}`, ch);
        }
      }
      res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${body}</D:multistatus>`);
      return;
    }

    if (method === 'HEAD' || method === 'GET') {
      if (cur.isFolder) {
        res.writeHead(200);
        res.end('MeshDrop Google Drive WebDAV');
        return;
      }
      if (method === 'HEAD') {
        res.writeHead(200, {
          'Content-Type': cur.mimeType || 'application/octet-stream',
          'Content-Length': String(cur.size),
          'Accept-Ranges': 'bytes',
        });
        res.end();
        return;
      }
      const token = await this.getAccessToken();
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      if (typeof req.headers.range === 'string') headers.Range = req.headers.range;
      const upstream = await fetch(`${DRIVE_API}/files/${encodeURIComponent(cur.id)}?alt=media`, { headers });
      const outHeaders: Record<string, string> = {
        'Content-Type': cur.mimeType || 'application/octet-stream',
        'Accept-Ranges': 'bytes',
      };
      const cl = upstream.headers.get('content-length');
      const cr = upstream.headers.get('content-range');
      if (cl) outHeaders['Content-Length'] = cl;
      if (cr) outHeaders['Content-Range'] = cr;
      res.writeHead(upstream.status, outHeaders);
      if (!upstream.body) {
        res.end();
        return;
      }
      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) res.write(value);
      }
      res.end();
      return;
    }

    res.writeHead(405);
    res.end('Method Not Allowed');
  }
}
