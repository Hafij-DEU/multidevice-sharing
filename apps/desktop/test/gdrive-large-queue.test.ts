import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { GDriveManager, type GDriveTransfer } from '../src/main/gdrive.ts';

it('updates one transfer in a 61,493-file legacy queue without rewriting the legacy file or losing history', () => {
  const home = mkdtempSync(join(tmpdir(), 'meshdrop-large-drive-'));
  try {
    const legacy = join(home, 'gdrive-state.json');
    const records: GDriveTransfer[] = Array.from({ length: 61_493 }, (_, i) => ({
      id: String(i), batchId: 'folder', batchName: 'Folder', direction: 'upload',
      localPath: join(home, `${i}.bin`), driveId: 'destination', fileName: `${i}.bin`,
      status: i === 0 ? 'active' : 'completed', totalBytes: 100, doneBytes: i === 0 ? 50 : 100,
      deleteLocalAfter: false, speedBps: 0, message: '', updatedAt: 1,
      ...(i === 1 ? { verified: 'sha256' as const, verifiedHash: 'receipt' } : {}),
    }));
    const original = JSON.stringify({ transfers: records, totalFreedBytes: 100 });
    writeFileSync(legacy, original, { mode: 0o600 });
    const drive = new GDriveManager(home);
    const before = drive.getPublicState('summary');
    expect(before.transfers).toEqual([]);
    expect(before.summary?.totalBytes).toBe(6_149_300);
    drive.pauseTransfer('0');
    const delta = drive.getPublicState(before.revision);
    expect(delta.delta).toEqual({ removed: [] });
    expect(delta.transfers.map((t) => t.id)).toEqual(['0']);
    expect(readFileSync(legacy, 'utf8') === original).toBe(true);
    const reopened = new GDriveManager(home).getPublicState();
    expect(reopened.transfers).toHaveLength(61_493);
    expect(reopened.transfers[0]).toMatchObject({ id: '0', status: 'paused', doneBytes: 50 });
    expect(reopened.transfers[1]).toMatchObject({ id: '1', verifiedHash: 'receipt' });
    expect(reopened.totalFreedBytes).toBe(100);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it('checks the existing Drive folder and requests confirmation without queuing matching or conflicting files', async () => {
  const home = mkdtempSync(join(tmpdir(), 'meshdrop-drive-preview-'));
  try {
    const folder = join(home, 'T-A4');
    mkdirSync(folder);
    writeFileSync(join(folder, 'same.txt'), 'abc');
    writeFileSync(join(folder, 'changed.txt'), 'new');
    writeFileSync(join(folder, 'new.txt'), 'filename only on this PC');
    const drive = new GDriveManager(home);
    const file = { id: 'some-id', mimeType: 'text/plain', size: 3, isFolder: false };
    vi.spyOn(drive, 'listFiles').mockImplementation(async (parent) => parent === 'root'
      ? [{ ...file, id: 'existing', name: 'T-A4', isFolder: true }]
      : [
          { ...file, name: 'same.txt', md5Checksum: '900150983cd24fb0d6963f7d28e17f72' },
          { ...file, name: 'changed.txt', md5Checksum: '149603e6c03516362a8da23f624db945' },
        ]);
    const progress = vi.fn();
    const confirm = vi.fn(async () => {
      const events = progress.mock.calls.map(([phase]) => phase);
      expect(events.slice(0, 2)).toEqual([
        { phase: 'scanning' },
        { phase: 'comparing', checked: 0, total: 3 },
      ]);
      expect(events.slice(-2)).toEqual([
        { phase: 'comparing', checked: 3, total: 3 },
        { phase: 'review' },
      ]);
      return false;
    });
    const result = await drive.uploadFolder(folder, 'root', false, 'My Drive', confirm, progress);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ files: 3, queued: 1, alreadyOnDrive: 1, conflicts: 1 }));
    expect(result.queued).toBe(0);
    expect(drive.getPublicState().transfers).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it('skips a selected file already available in Drive and queues same-name files with different content', async () => {
  const home = mkdtempSync(join(tmpdir(), 'meshdrop-drive-selected-'));
  try {
    const same = join(home, 'same.txt');
    const changed = join(home, 'changed.txt');
    writeFileSync(same, 'abc');
    writeFileSync(changed, 'new');
    const drive = new GDriveManager(home);
    drive.stop();
    const remote = { id: 'remote', mimeType: 'text/plain', size: 3, isFolder: false };
    const list = vi.spyOn(drive, 'listFiles').mockResolvedValue([
      { ...remote, name: 'same.txt', sha256Checksum: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
      { ...remote, name: 'changed.txt', md5Checksum: '900150983cd24fb0d6963f7d28e17f72' },
    ]);
    const result = await drive.uploadSelectedFiles([same, changed], 'destination', true, 'Folder');
    expect(list).toHaveBeenCalledExactlyOnceWith('destination');
    expect(result).toMatchObject({ queued: 1, alreadyAvailable: 1 });
    expect(drive.getPublicState().transfers.map((t) => t.fileName)).toEqual(['changed.txt']);
    expect(readFileSync(same, 'utf8')).toBe('abc');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it('reports an existing Live Sync file as already available and keeps its local copy', async () => {
  const home = mkdtempSync(join(tmpdir(), 'meshdrop-drive-live-'));
  const notice = vi.fn();
  const drive = new GDriveManager(home, notice);
  try {
    const folder = join(home, 'Local folder');
    mkdirSync(folder);
    const file = join(folder, 'synced.txt');
    writeFileSync(file, 'abc');
    vi.spyOn(drive, 'listFiles').mockResolvedValue(['synced.txt', 'added-later.txt'].map((name) => ({
      id: name, name, mimeType: 'text/plain', size: 3, isFolder: false,
      md5Checksum: '900150983cd24fb0d6963f7d28e17f72',
    })));
    const progress = vi.fn();
    const result = await drive.addLiveRule(folder, 'chosen-drive-folder', 'Chosen folder', true, progress);
    expect(progress).toHaveBeenCalledWith({ phase: 'scanning' });
    expect(result.liveRules[0]).toMatchObject({
      driveFolderId: 'chosen-drive-folder', lastStatus: expect.stringContaining('Already available on Google Drive: 1 file'),
    });
    expect(result.transfers).toEqual([]);
    expect(readFileSync(file, 'utf8')).toBe('abc');
    expect(notice).not.toHaveBeenCalled();

    const addedLater = join(folder, 'added-later.txt');
    writeFileSync(addedLater, 'abc');
    await drive.runLiveSync(result.liveRules[0]!.id);
    expect(notice).toHaveBeenCalledExactlyOnceWith('Local folder', 'Already available on Google Drive: 1 file.');
    expect(readFileSync(addedLater, 'utf8')).toBe('abc');
    expect(drive.getPublicState().transfers).toEqual([]);
  } finally {
    drive.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
