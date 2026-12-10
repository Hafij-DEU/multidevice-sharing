import { useEffect, useState } from 'react';
import type { DesktopApi, GDriveFileView } from '../../shared/api.ts';
import { errorText } from '../format.ts';

interface Destination {
  id: string;
  name: string;
}

export function DriveDestinationPicker({
  localPath, listFiles, createFolder, onChoose, onCancel,
}: {
  localPath: string;
  listFiles: NonNullable<DesktopApi['gdriveList']>;
  createFolder?: DesktopApi['gdriveCreateFolder'];
  onChoose: (destination: Destination) => void;
  onCancel: () => void;
}) {
  const [path, setPath] = useState<Destination[]>([{ id: 'root', name: 'My Drive' }]);
  const [listing, setListing] = useState<{ id: string; folders: GDriveFileView[]; error?: string }>();
  const [newFolderName, setNewFolderName] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const destination = path[path.length - 1]!;
  const loaded = listing?.id === destination.id ? listing : undefined;

  useEffect(() => {
    let canceled = false;
    void listFiles(destination.id, undefined, true).then(
      (files) => {
        if (!canceled) setListing({ id: destination.id, folders: files.filter((file) => file.isFolder) });
      },
      (error: unknown) => {
        if (!canceled) setListing({ id: destination.id, folders: [], error: errorText(error) });
      },
    );
    return () => { canceled = true; };
  }, [destination.id, listFiles]);

  const closeNewFolder = () => {
    setNewFolderName(null);
    setCreateError('');
  };

  const goTo = (next: Destination[]) => {
    closeNewFolder();
    setPath(next);
  };

  const submitNewFolder = async () => {
    const name = newFolderName?.trim();
    if (!name || creating || !createFolder) return;
    setCreating(true);
    setCreateError('');
    try {
      const id = await createFolder(name, destination.id);
      goTo([...path, { id, name }]);
    } catch (error) {
      setCreateError(errorText(error));
    } finally {
      setCreating(false);
    }
  };

  return (
    <section className="card" aria-label="Choose a Google Drive folder">
      <h3>Choose a Google Drive folder</h3>
      <p className="muted" style={{ overflowWrap: 'anywhere' }}>Local folder · {localPath}</p>
      <nav className="row" aria-label="Live Sync Drive path" style={{ gap: 6, flexWrap: 'wrap' }}>
        {path.map((folder, index) => (
          <button key={folder.id} disabled={creating || folder.id === destination.id} onClick={() => goTo(path.slice(0, index + 1))}>
            {folder.name}
          </button>
        ))}
      </nav>
      {!loaded ? <p role="status">Loading Drive folders…</p> : loaded.error ? (
        <p role="alert">{loaded.error}</p>
      ) : loaded.folders.length ? (
        <ul className="list" style={{ maxHeight: '34vh', overflow: 'auto' }}>
          {loaded.folders.map((folder) => (
            <li key={folder.id}>
              <button type="button" disabled={creating} onClick={() => goTo([...path, { id: folder.id, name: folder.name }])}>{folder.name}</button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No subfolders here.</p>
      )}
      {newFolderName !== null && (
        <form onSubmit={(event) => {
          event.preventDefault();
          void submitNewFolder();
        }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBlock: 8 }}>
            <label className="row" style={{ gap: 6 }}>
              Folder name
              <input
                autoFocus
                maxLength={256}
                required
                value={newFolderName}
                disabled={creating}
                onChange={(event) => setNewFolderName(event.target.value)}
              />
            </label>
            <button type="submit" disabled={creating || !newFolderName.trim()}>
              {creating ? 'Creating folder…' : 'Create folder'}
            </button>
            <button type="button" disabled={creating} onClick={closeNewFolder}>Cancel creation</button>
          </div>
          {createError && <p role="alert">{createError}</p>}
        </form>
      )}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="primary" disabled={newFolderName !== null} onClick={() => onChoose(destination)}>Use this Drive folder</button>
        {createFolder && newFolderName === null && (
          <button type="button" onClick={() => setNewFolderName('')}>New folder</button>
        )}
        <button type="button" disabled={creating} onClick={onCancel}>Cancel</button>
      </div>
    </section>
  );
}
