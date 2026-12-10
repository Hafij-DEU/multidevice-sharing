# MeshDrop 0.12.23 native preview

This prerelease collects the native preview changes since v0.12.22. The Linux x86_64 installer is **0.12.23-native-test.15**. The signed Android companion APK is **0.12.23-native-test.10** and uses the same signing certificate as v0.12.22.

## Android Desk and debugging

- Launch apps in **App Group** for one shared window, or use **Standalone** for separate windows. The app picker shows installed app icons and names. Open apps use an icon-only sidebar with Back, Home and Recents.
- The title bar identifies the connected device, offers the other orientation, closes the current app, and can open that app as a standalone window.
- Android Desk uses MeshDrop’s light or dark PC theme and Inter typography. The Android companion can match its theme to the PC during a session.
- Fixed icon loading for large app lists and carried Android Desk navigation into its app window.
- The desktop reuses authorized USB or Wi-Fi debugging connections and rediscovers paired Wi-Fi debugging endpoints after port changes and restarts.
- MeshDrop can remind a paired device to enable Wireless debugging when it finds the device on Wi-Fi, and again when a feature requires it. Initial Android authorization and pairing still take place on the phone.

## Integrated Second screen

- Run the second-screen host inside MeshDrop on Linux and open the built-in receiver in MeshDrop on Android. This includes the Rust host, tablet input, clipboard and file transfer.
- First-time Wi-Fi pairing shows a code on both devices. The PC can reject it, allow it once or allow the device for future sessions.
- Updated the receiver’s overlay and save location. Files sent to the tablet are placed under `Download/MeshDrop/Second screen`.

## Google Drive uploads and Live Sync

- Moved desktop transfer persistence into SQLite and reduced the amount of queue state loaded by the UI. Large queues can resume from saved progress after a restart.
- Folder uploads show scanning, comparison, review and queuing progress. Matching files are skipped and reported as **Already available**.
- Transfer settings apply as they change. The UI shows running workers and large uploads use the new chunk size on the next request.
- Incomplete folder uploads stay in **Uploads**, with **Upload remaining**, **Cancel remaining**, and a permanent **Remove** action. Approved preparation retries on temporary Drive or network failures.
- **Remove** asks for confirmation and clears the transfer records while preserving files already on disk or Google Drive. Missing source folders show a warning.
- Live Sync has separate local and Drive folder pickers, inline creation of a new Drive folder, manual progress and background notifications.

## Harbor Files integration

- Pasting local files or folders into the MeshDrop-backed Google Drive mount makes a one-time entry in MeshDrop’s upload queue. Copy keeps the source. Cut removes successfully verified source files.
- In the mount, compatible Harbor Files builds can create folders, copy and move Drive items, and move items to Google Drive Trash. Copying from the mount to a local folder remains available.
- A folder name conflict offers **Merge**, **Keep Numbered** or **Cancel**. Merge preserves differing files with conflicting names by numbering the incoming files.

## Interface and packaging

- The Android Home page keeps **Send file** as the top sharing action, with device actions in the device list.
- **What’s new** shows the current release and the previous four entries. Updated features have more visible **New** badges.
- The Linux package bundles the native Android Desk toolbar, the Second screen host and the Wi-Fi debugging discovery helper.

## Preview downloads and compatibility

- The Linux installer was verified on Ubuntu 26.04.1 LTS. Its Android Desk binary needs FFmpeg libraries `libavformat.so.62`, `libavcodec.so.62`, `libavutil.so.60`, `libavdevice.so.62` and `libswresample.so.6`, along with SDL2 and libusb. The native Second screen host uses PipeWire and GNOME/Mutter.
- The Android APK supports Android 10 and later. Some phones can lock the Android Desk virtual display when the physical phone locks.
- Harbor’s mounted Drive controls require a compatible Harbor Files build. Harbor Files is distributed separately.
- Windows and other Linux package formats are outside this preview’s attached builds. Verify these downloads against `SHA256SUMS`.
