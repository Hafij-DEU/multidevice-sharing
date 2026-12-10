import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GDriveManager, type GDriveTransfer } from '../src/main/gdrive.ts';

let home: string;
let managers: GDriveManager[];
const contents = 'the original file';

function job(id: string, overrides: Partial<GDriveTransfer> = {}): GDriveTransfer {
  return {
    id, batchId: 'test-batch', batchName: 'Test batch', direction: 'upload',
    localPath: join(home, id), driveId: 'test-folder', fileName: id,
    totalBytes: contents.length, doneBytes: 5, deleteLocalAfter: false,
    status: 'active', speedBps: 0, message: 'Uploading', updatedAt: Date.now(),
    ...overrides,
  };
}

function putQueue(transfers: GDriveTransfer[], wifiOnly = false): void {
  writeFileSync(join(home, 'gdrive-state.json'), JSON.stringify({
    config: { accessToken: 'test-token', expiresAt: Date.now() + 300_000, wifiOnly, smallConcurrency: 1, largeConcurrency: 1 },
    transfers,
    liveRules: [],
  }));
}

async function start(configure?: (manager: GDriveManager) => void): Promise<GDriveManager> {
  const manager = new GDriveManager(home);
  managers.push(manager);
  // The queue still starts through the normal API. No WebDAV socket is needed for these tests.
  vi.spyOn(manager as unknown as { startLocalHttpServer(): void }, 'startLocalHttpServer').mockImplementation(() => {});
  configure?.(manager);
  await manager.start();
  return manager;
}

function savedQueue(): GDriveTransfer[] {
  const db = new DatabaseSync(join(home, 'gdrive-queue.sqlite3'), { readOnly: true });
  try {
    return db.prepare('SELECT data FROM transfers ORDER BY seq DESC').all()
      .map((r) => JSON.parse(String(r.data)) as GDriveTransfer);
  } finally {
    db.close();
  }
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'meshdrop-drive-retry-'));
  managers = [];
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(
    url.includes('/about?') ? {} : { id: 'remote-file', md5Checksum: createHash('md5').update(contents).digest('hex') },
  )));
});

afterEach(() => {
  for (const manager of managers) manager.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

describe('Drive queue recovery', () => {
  it('releases the upload slot when a source is unavailable without immediately retrying it', async () => {
    putQueue([job('missing', { priority: 2 }), job('another-upload')]);
    const manager = new GDriveManager(home);
    managers.push(manager);
    vi.spyOn(manager as unknown as { startLocalHttpServer(): void }, 'startLocalHttpServer').mockImplementation(() => {});
    let attempts = 0;
    const upload = vi.spyOn(
      manager as unknown as { runResumableUpload(t: GDriveTransfer): Promise<void> },
      'runResumableUpload',
    ).mockImplementation(async (t) => {
      if (t.id === 'missing') {
        if (++attempts === 1) throw Object.assign(new Error('Local file missing'), { code: 'ENOENT' });
        // Cap the old bug after one unwanted retry so the test runner can still report a failure.
        return new Promise(() => {});
      }
      t.status = 'completed';
    });
    await manager.start();
    await vi.advanceTimersByTimeAsync(5);
    expect(upload.mock.calls.map(([t]) => t.id)).toEqual(['missing', 'another-upload']);
    expect(savedQueue().find((t) => t.id === 'missing')).toMatchObject({
      status: 'active', doneBytes: 5, message: 'Waiting for source file — retrying automatically',
    });
  });

  it('preserves the stored byte count and waits across restart until the real source returns', async () => {
    const upload = job('restored-file');
    putQueue([upload]);
    const first = await start();
    await vi.waitFor(() => expect(savedQueue()[0]?.message).toContain('Waiting for source file'));
    const waiting = savedQueue()[0]!;
    expect(waiting.doneBytes).toBe(5);
    expect(waiting.retryAt).toBeGreaterThan(Date.now());
    first.stop();

    writeFileSync(upload.localPath, contents);
    await start();
    await vi.advanceTimersByTimeAsync(5);
    expect(savedQueue()[0]?.retryAt).toBe(waiting.retryAt);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('uploadType='))).toBe(false);

    await vi.advanceTimersByTimeAsync(waiting.retryAt! - Date.now() + 5);
    await vi.waitFor(() => expect(savedQueue()[0]).toMatchObject({
      status: 'completed', verified: 'md5', doneBytes: contents.length,
    }));
    expect(savedQueue()[0]?.retryAt).toBeUndefined();
  });

  it('never resumes an upload the user paused or removed while it was waiting', async () => {
    const paused = job('paused-file');
    const removed = job('removed-file');
    putQueue([paused, removed]);
    const manager = await start();
    await vi.waitFor(() => expect(savedQueue().every((t) => t.retryAt)).toBe(true));
    manager.pauseTransfer(paused.id);
    manager.removeTransfer(removed.id);
    writeFileSync(paused.localPath, contents);
    writeFileSync(removed.localPath, contents);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(savedQueue()).toHaveLength(1);
    expect(savedQueue()[0]).toMatchObject({ id: paused.id, status: 'paused', doneBytes: 5 });
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('uploadType='))).toBe(false);
  });

  it('waits for the metered connection to clear without making upload requests', async () => {
    const file = job('metered-file');
    putQueue([file], true);
    writeFileSync(file.localPath, contents);
    let metered = true;
    await start((manager) => {
      vi.spyOn(manager as unknown as { isOnMeteredOrCellular(): Promise<boolean> }, 'isOnMeteredOrCellular')
        .mockImplementation(async () => metered);
    });
    await vi.waitFor(() => expect(savedQueue()[0]?.message).toContain('Waiting for unmetered Wi-Fi'));
    const retryAt = savedQueue()[0]!.retryAt!;
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('uploadType='))).toBe(false);
    metered = false;
    await vi.advanceTimersByTimeAsync(retryAt - Date.now() + 5);
    await vi.waitFor(() => expect(savedQueue()[0]?.status).toBe('completed'));
  });

  it('keeps an existing resumable session when Drive throttles a progress check', async () => {
    const sessionUri = 'https://example.test/resumable';
    const upload = job('large-file', { sessionUri, doneBytes: 500_000 });
    putQueue([upload]);
    writeFileSync(upload.localPath, '');
    truncateSync(upload.localPath, 8 * 1024 * 1024);
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url === sessionUri ? new Response('', { status: 429 }) : Response.json({}),
    ));
    await start();
    await vi.waitFor(() => expect(savedQueue()[0]?.message).toContain('Waiting for network'));
    expect(savedQueue()[0]).toMatchObject({ sessionUri, doneBytes: 500_000 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === sessionUri)).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('uploadType='))).toBe(false);
  });

  it('parks offline downloads without losing their partial file', async () => {
    const download = job('saved-download', { direction: 'download' });
    putQueue([download]);
    writeFileSync(`${download.localPath}.part`, contents.slice(0, 5));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('?alt=media')) throw new TypeError('fetch failed');
      return Response.json({});
    }));
    await start();
    await vi.waitFor(() => expect(savedQueue()[0]?.retryAt).toBeGreaterThan(Date.now()));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(readFileSync(`${download.localPath}.part`, 'utf8')).toBe(contents.slice(0, 5));
    expect(savedQueue()[0]).toMatchObject({ status: 'active', doneBytes: 5 });
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('?alt=media'))).toHaveLength(1);
  });

  it('persists unsent small folder uploads when Wi-Fi becomes metered', async () => {
    putQueue([], true);
    const folder = join(home, 'Batch');
    mkdirSync(folder);
    const path = join(folder, 'small-file');
    writeFileSync(path, contents);
    const manager = await start((drive) => {
      vi.spyOn(drive as unknown as { isOnMeteredOrCellular(): Promise<boolean> }, 'isOnMeteredOrCellular').mockResolvedValue(true);
      vi.spyOn(drive, 'listFiles').mockResolvedValue([]);
      vi.spyOn(drive, 'findOrCreateFolder').mockResolvedValue('test-folder');
    });
    const result = await manager.uploadFolder(folder, 'root', false, 'My Drive', async () => true);
    expect(result.queued).toBe(1);
    await vi.waitFor(() => expect(savedQueue()[0]?.retryAt).toBeGreaterThan(Date.now()));
    expect(savedQueue()[0]).toMatchObject({
      localPath: path, status: 'active', message: 'Waiting for unmetered Wi-Fi — retrying automatically',
    });
  });

  it('pauses a moved folder on startup before any file is retried', async () => {
    const root = join(home, 'moved-folder');
    putQueue(['first', 'second'].map((id) => job(id, { batchRootLocal: root, localPath: join(root, id) })));
    const drive = await start();
    await vi.waitFor(() => expect(drive.getPublicState('summary').summary?.missingSources).toBe(2));
    expect(savedQueue().map((t) => t.status)).toEqual(['paused', 'paused']);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('uploadType='))).toBe(false);
  });
  it('opens extra small-upload slots as soon as the saved worker limit increases', async () => {
    putQueue([job('first', { uploadLane: 'small' }), job('second', { uploadLane: 'small' })]);
    const attempts: string[] = [];
    const manager = await start((drive) => {
      drive.saveConfig({ smallConcurrency: 1 });
      vi.spyOn(drive as unknown as { runResumableUpload(t: GDriveTransfer): Promise<void> }, 'runResumableUpload')
        .mockImplementation((t) => {
          attempts.push(t.id);
          return new Promise(() => {});
        });
    });
    await vi.waitFor(() => expect(attempts).toEqual(['first']));
    manager.saveConfig({ smallConcurrency: 2 });
    await vi.advanceTimersByTimeAsync(50);
    expect(attempts).toEqual(['first', 'second']);
  });

  it('applies the large-stream limit to downloads even below four', async () => {
    putQueue([job('download-1', { direction: 'download' }), job('download-2', { direction: 'download' })]);
    const attempts: string[] = [];
    const manager = await start((drive) => {
      vi.spyOn(drive as unknown as { runResumableDownload(t: GDriveTransfer): Promise<void> }, 'runResumableDownload')
        .mockImplementation((t) => {
          attempts.push(t.id);
          return new Promise(() => {});
        });
    });
    await vi.waitFor(() => expect(attempts.length).toBeGreaterThan(0));
    expect(attempts).toEqual(['download-1']);
    expect(manager.getPublicState().running.downloads).toBe(1);
    manager.saveConfig({ largeConcurrency: 2 });
    await vi.waitFor(() => expect(manager.getPublicState().running.downloads).toBe(2));
    expect(attempts).toEqual(['download-1', 'download-2']);
  });

  it('uses a newly saved chunk size for the next request of a running upload', async () => {
    const size = 17 * 1024 * 1024;
    const upload = job('large', { totalBytes: size, doneBytes: 0 });
    putQueue([upload]);
    writeFileSync(upload.localPath, '');
    truncateSync(upload.localPath, size);
    const ranges: string[] = [];
    const session = 'https://example.test/drive-session';
    const manager = await start((drive) => {
      drive.saveConfig({ chunkSizeMb: 4 });
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        if (url === session) {
          const range = new Headers(init?.headers).get('Content-Range')!;
          ranges.push(range);
          if (ranges.length === 1) drive.saveConfig({ chunkSizeMb: 8 });
          return range.split('/')[0]?.endsWith(String(size - 1)) ? Response.json({}) : new Response(null, { status: 308 });
        }
        if (String(url).includes('uploadType=resumable')) return new Response(null, { headers: { Location: session } });
        return Response.json({});
      }));
    });
    await vi.waitFor(() => expect(savedQueue()[0]?.status).toBe('completed'));
    expect(manager.getPublicState().config.chunkSizeMb).toBe(8);
    expect(ranges).toEqual([
      'bytes 0-4194303/17825792',
      'bytes 4194304-12582911/17825792',
      'bytes 12582912-17825791/17825792',
    ]);
  });

  it('restores an approved remaining-folder upload after an offline restart', async () => {
    const folder = join(home, 'T-A4');
    mkdirSync(folder);
    const done = join(folder, 'verified-before.txt');
    const remaining = join(folder, 'remaining.txt');
    writeFileSync(done, contents);
    writeFileSync(remaining, contents);
    putQueue([job('done', {
      localPath: done, status: 'completed', verified: 'sha256',
      batchRootLocal: folder, batchRootDriveId: 'original-root', batchExpectedFiles: 2,
    })]);
    const first = await start((drive) => {
      vi.spyOn(drive, 'listFiles').mockRejectedValue(new TypeError('fetch failed'));
    });
    const queued = await first.uploadRemaining('test-batch');
    expect(queued.deferred).toBe(true);
    expect(first.getPublicState('summary').folderUploads[0]).toMatchObject({ batchId: 'test-batch' });
    first.stop();

    const recovered = await start((drive) => {
      vi.spyOn(drive, 'listFiles').mockResolvedValue([]);
      vi.spyOn(drive as unknown as { runResumableUpload(t: GDriveTransfer): Promise<void> }, 'runResumableUpload')
        .mockImplementation(() => new Promise(() => {}));
    });
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.waitFor(() => expect(savedQueue()).toHaveLength(2));
    expect(recovered.listFiles).toHaveBeenCalledExactlyOnceWith('original-root');
    expect(savedQueue().find((t) => t.localPath === remaining)).toMatchObject({
      driveId: 'original-root', batchId: 'test-batch', batchExpectedFiles: 2,
    });
    expect(savedQueue().find((t) => t.localPath === done)).toMatchObject({ id: 'done', status: 'completed' });
    expect(recovered.getPublicState('summary').folderUploads).toEqual([]);
  });

  it('keeps completed files when canceling an incomplete folder and persists the canceled status', async () => {
    const folder = join(home, 'T-A4');
    mkdirSync(folder);
    const done = job('done', {
      status: 'completed', verified: 'sha256', localPath: join(folder, 'done'),
      batchRootLocal: folder, batchRootDriveId: 'original-root', batchExpectedFiles: 2,
    });
    writeFileSync(done.localPath, contents);
    writeFileSync(join(folder, 'remaining'), contents);
    putQueue([done]);
    const first = await start();
    expect(first.cancelBatch('test-batch').cancelledFolderBatches).toEqual(['test-batch']);
    first.stop();

    const recovered = await start((drive) => {
      vi.spyOn(drive, 'listFiles').mockRejectedValue(new TypeError('fetch failed'));
    });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(recovered.listFiles).not.toHaveBeenCalled();
    expect(recovered.getPublicState('summary').cancelledFolderBatches).toEqual(['test-batch']);

    expect(await recovered.uploadRemaining('test-batch')).toMatchObject({ deferred: true });
    expect(recovered.getPublicState('summary').cancelledFolderBatches).toEqual([]);
    expect(recovered.getPublicState('summary').folderUploads).toHaveLength(1);
    expect(recovered.cancelBatch('test-batch').folderUploads).toEqual([]);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(recovered.listFiles).toHaveBeenCalledExactlyOnceWith('original-root');
    expect(savedQueue()).toEqual([done]);
  });

  it('does not retry a folder if its current Drive request fails after cancellation', async () => {
    const folder = join(home, 'T-A4');
    mkdirSync(folder);
    writeFileSync(join(folder, 'remaining'), contents);
    putQueue([job('done', {
      status: 'completed', batchRootLocal: folder, batchRootDriveId: 'original-root', batchExpectedFiles: 2,
    })]);
    let rejectList!: (error: TypeError) => void;
    const request = new Promise<never>((_resolve, reject) => { rejectList = reject; });
    const manager = await start((drive) => {
      vi.spyOn(drive, 'listFiles').mockReturnValue(request);
    });
    const preparation = manager.uploadRemaining('test-batch');
    await vi.waitFor(() => expect(manager.listFiles).toHaveBeenCalledOnce());
    manager.cancelBatch('test-batch');
    rejectList(new TypeError('fetch failed'));
    await expect(preparation).resolves.toEqual({ queued: 0, batchId: 'test-batch' });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(manager.listFiles).toHaveBeenCalledOnce();
    expect(manager.getPublicState('summary').folderUploads).toEqual([]);
    expect(savedQueue().map(({ id, status }) => [id, status])).toEqual([['done', 'completed']]);
  });

});
