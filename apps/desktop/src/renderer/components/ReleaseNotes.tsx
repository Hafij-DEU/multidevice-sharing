import { useEffect, useRef } from 'react';

const releases = [
  {
    version: '0.13.0',
    items: [
      ['Android Desk', 'Use App Group or Standalone windows, reconnect authorized Android devices, and match the PC theme.'],
      ['Second screen', 'Pair a tablet using a matching code with the built-in MeshDrop host and receiver.'],
      ['Google Drive', 'Resume incomplete uploads, remove old upload records and manage separate Live Sync destinations.'],
      ['Harbor Files', 'Queue uploads from the mounted Drive and choose Merge or Keep Numbered for folder conflicts.'],
      ['Android', 'Google Drive responses and checksum verification work with the APIs available on older supported Android versions.'],
    ],
  },
  {
    version: '0.12.23-native-test.15',
    items: [['Harbor Files', 'Choose Merge or Keep Numbered when pasting a folder whose name already exists on the mounted Drive.']],
  },
  {
    version: '0.12.23-native-test.14',
    items: [
      ['Google Drive', 'Remove an upload permanently from the queue and see a warning when its source folder is missing.'],
      ['Harbor Files', 'Create folders, copy and move Drive items, or send them to Google Drive Trash from the mounted Drive.'],
    ],
  },
  {
    version: '0.12.23-native-test.13',
    items: [['Google Drive', 'Pasting into the mounted Drive in Harbor Files queues a one-time MeshDrop upload. Cut removes the source after checksum verification.']],
  },
  {
    version: '0.12.23-native-test.12',
    items: [['Desktop', 'Android Desk uses Inter to match MeshDrop’s desktop interface.']],
  },
  {
    version: '0.12.23-native-test.11',
    items: [['Desktop', 'Android Desk loads icons for the whole app grid and keeps the left rail clear of close buttons.']],
  },
  {
    version: '0.12.23-native-test.10',
    items: [
      ['Desktop', 'Android Desk shows the phone name in the title bar and has an icon grid with individual close buttons in the open-app rail.'],
      ['Desktop and Android', 'Android Desk follows the PC theme and can match Android’s system theme on a connected device.'],
    ],
  },
  {
    version: '0.12.23-native-test.9',
    items: [
      ['Desktop', 'Android Desk groups apps in a bottom taskbar and keeps orientation and separate-window controls at the top.'],
      ['Desktop', 'MeshDrop sends a Wireless debugging reminder when a paired phone is detected on Wi-Fi, then a second reminder when a feature needs it.'],
      ['Desktop', 'Cancel the remaining files of an incomplete Drive upload and keep its completed files.'],
      ['Desktop', 'High-contrast New badges highlight updated features.'],
    ],
  },
  {
    version: '0.12.23-native-test.8',
    items: [
      ['Desktop', 'Android Desk puts navigation, App Group, portrait, landscape, and standalone controls in a floating toolbar.'],
      ['Desktop', 'Incomplete Drive folder uploads stay in Uploads. Use Upload remaining to continue in the original destination. Approved preparation retries automatically after an interruption.'],
      ['Desktop and Android', 'Android Desk detects authorized debugging connections and can ask a paired phone to enable or pair debugging.'],
      ['Desktop and Android', 'What’s new shows an update’s changes and the four previous release notes.'],
    ],
  },
  {
    version: '0.12.23-native-test.7',
    items: [['Desktop', 'Create a new Google Drive folder from the Live Sync destination picker.']],
  },
  {
    version: '0.12.23-native-test.6',
    items: [
      ['Desktop', 'Live Sync separately picks the local source and the Google Drive destination.'],
      ['Desktop', 'File uploads, folder uploads, and Live Sync skip checksum matches and report them as already available.'],
      ['Desktop', 'Live Sync shows manual progress and can notify about background activity.'],
    ],
  },
  {
    version: '0.12.23-native-test.5',
    items: [['Desktop', 'Drive transfer settings apply as soon as they change. The settings show running workers, and large uploads use the new chunk size on the next request.']],
  },
  {
    version: '0.12.23-native-test.4',
    items: [['Desktop', 'Folder uploads show the folder name and progress while MeshDrop compares local files with Drive.']],
  },
] as const;

const CURRENT_UPDATE = releases[0].version;
const SEEN_RELEASE = 'md.seenRelease';

export function NewStamp() {
  return __APP_VERSION__.replace('~', '-') === CURRENT_UPDATE ? <span className="release-new">New</span> : null;
}

export function ReleaseNotesList() {
  const version = __APP_VERSION__.replace('~', '-');
  const index = releases.findIndex((release) => release.version === version);
  const entries = releases.slice(Math.max(0, index), Math.max(0, index) + 5);
  return (
    <div className="release-notes">
      {entries.map((release) => (
        <section key={release.version}>
          <h3>{release.version}</h3>
          <ul>
            {release.items.map(([platform, description]) => (
              <li key={description}><span className="muted">{platform} · </span>{description}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function ReleaseNotesAfterUpdate({ ready }: { ready: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!ready || !dialog.current || dialog.current.open) return;
    if (localStorage.getItem(SEEN_RELEASE) === __APP_VERSION__) return;
    dialog.current.showModal();
  }, [ready]);

  return (
    <dialog
      ref={dialog}
      className="modal release-dialog"
      aria-labelledby="release-dialog-title"
      onClose={() => localStorage.setItem(SEEN_RELEASE, __APP_VERSION__)}
    >
      <h2 id="release-dialog-title">What’s new</h2>
      <ReleaseNotesList />
      <form method="dialog" className="row">
        <button className="primary" autoFocus>Done</button>
      </form>
    </dialog>
  );
}
