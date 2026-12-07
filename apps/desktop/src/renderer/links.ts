/**
 * Reads what a scanned MeshDrop QR code holds. A PC's Connection page shows one QR for any device:
 * its guest web page `http://…/g/<token>#app=<pair link>`; the app takes the pair link out of the
 * fragment. Mesh invites (`meshdrop://join?…`) and bare pair links pass through. Anything else: null.
 */
export function meshLink(code: string | null | undefined): string | null {
  const s = (code ?? '').trim();
  if (s.startsWith('meshdrop://join?') || s.startsWith('meshdrop://pair?')) return s;
  const m = /^https?:\/\/[^#]+#(?:.*&)?app=([^&]+)/.exec(s);
  if (!m) return null;
  try {
    const uri = decodeURIComponent(m[1]!);
    return uri.startsWith('meshdrop://pair?') ? uri : null;
  } catch {
    return null;
  }
}

export const isPairLink = (l?: string | null): boolean => !!l && l.startsWith('meshdrop://pair?');

/** The PC's name a pair link carries (`n=`), or '' when it has none. */
export function pairLinkName(l?: string | null): string {
  const m = l ? /[?&]n=([^&]*)/.exec(l) : null;
  try {
    return m ? decodeURIComponent(m[1]!) : '';
  } catch {
    return '';
  }
}
