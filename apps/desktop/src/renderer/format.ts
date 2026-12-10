import type { GDriveUploadSelectionResult } from '../shared/api.ts';

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

/** The last part of a path: /home/me/a.txt and C:\Users\me\a.txt both give a.txt. */
export function baseName(p: string): string {
  const parts = p.split(/[/\\]/);
  return parts[parts.length - 1] || p;
}

export function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString();
}

export const errorText = (x: unknown): string => {
  const m = x instanceof Error ? x.message : String(x);
  // ipcRenderer.invoke wraps main-process errors: "Error invoking remote method 'x': Error: msg"
  return m.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
};

export function formatDriveUploadResult(result: GDriveUploadSelectionResult, paths: readonly string[]): string {
  const { alreadyAvailable, alreadyQueued, queued } = result;
  if (alreadyAvailable === 1 && paths.length === 1) {
    return `Already available on Google Drive: ${baseName(paths[0]!)}`;
  }
  const messages: string[] = [];
  if (alreadyAvailable) {
    messages.push(`Already available on Google Drive: ${alreadyAvailable.toLocaleString()} ${alreadyAvailable === 1 ? 'file' : 'files'}.`);
  }
  if (alreadyQueued) {
    messages.push(`Already queued: ${alreadyQueued.toLocaleString()} ${alreadyQueued === 1 ? 'file' : 'files'}.`);
  }
  if (queued) messages.push(`Queued ${queued.toLocaleString()} ${queued === 1 ? 'file' : 'files'} for upload.`);
  return messages.join(' ');
}
