import { useEffect, useState } from 'react';
import type { GDriveUploadEvent } from '../../shared/api.ts';
import { t } from '../i18n.ts';

export interface ToastItem {
  id: number;
  text: string;
  kind: 'error' | 'info';
}

function DriveUploadStatus() {
  const [uploads, setUploads] = useState<GDriveUploadEvent[]>([]);
  useEffect(() => window.meshdrop.onGDriveUpload?.((event) => {
    setUploads((current) => {
      if (event.progress === null) return current.filter(({ id }) => id !== event.id);
      if (current.some(({ id }) => id === event.id)) {
        return current.map((item) => item.id === event.id ? event : item);
      }
      return [...current, event];
    });
  }), []);

  return uploads.map(({ id, label: selection, progress }) => {
    if (!progress) return null;
    const label = {
      scanning: 'Scanning local files…',
      comparing: 'Checking files against Google Drive…',
      review: 'Waiting for upload confirmation',
      queuing: 'Adding files to the upload queue…',
    }[progress.phase];

    return (
      <div key={id} className="toast drive-folder-upload-status">
        <div role="status">{label}</div>
        <strong>{selection}</strong>
        {progress.phase === 'comparing' ? (
          <>
            <progress aria-label={label} value={progress.checked} max={progress.total} />
            <small>{progress.checked.toLocaleString()} / {progress.total.toLocaleString()} files checked</small>
          </>
        ) : progress.phase !== 'review' && (
          <progress aria-label={label} />
        )}
      </div>
    );
  });
}

export function Toasts({ items, onClose }: { items: ToastItem[]; onClose: (id: number) => void }) {
  return (
    <div className="toasts">
      <DriveUploadStatus />
      {items.map((i) => (
        <div key={i.id} className={`toast ${i.kind}`}>
          <span role="status">{i.text}</span>
          <button className="link" onClick={() => onClose(i.id)} aria-label={t('Dismiss')}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
