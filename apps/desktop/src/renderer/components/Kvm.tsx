// Shared keyboard and mouse: on the PC, which phone sits past which screen edge and how it is driven;
// on the phone, which PCs may drive it and what Android needs for that.
import { useState } from 'react';
import type { AppState, DeviceView, KvmAccel, KvmSettings, KvmSide, KvmTarget } from '../../shared/api.ts';
import type { Run } from '../App.tsx';
import { Peer } from './Peer.tsx';
import { t } from '../i18n.ts';

const SIDES: KvmSide[] = ['off', 'left', 'right', 'top', 'bottom'];

/** Names of evdev key codes for a recorded shortcut. */
const KEY_NAMES: Record<number, string> = {
  1: 'Esc', 14: 'Backspace', 15: 'Tab', 28: 'Enter', 41: '`', 57: 'Space', 58: 'Caps Lock', 12: '-', 13: '=', 26: '[', 27: ']', 39: ';', 40: "'", 43: '\\', 51: ',', 52: '.', 53: '/',
  102: 'Home', 103: 'Up', 104: 'Page Up', 105: 'Left', 106: 'Right', 107: 'End', 108: 'Down', 109: 'Page Down', 110: 'Insert', 111: 'Delete', 119: 'Pause', 70: 'Scroll Lock', 87: 'F11', 88: 'F12',
};
'QWERTYUIOP'.split('').forEach((c, i) => (KEY_NAMES[16 + i] = c));
'ASDFGHJKL'.split('').forEach((c, i) => (KEY_NAMES[30 + i] = c));
'ZXCVBNM'.split('').forEach((c, i) => (KEY_NAMES[44 + i] = c));
'1234567890'.split('').forEach((c, i) => (KEY_NAMES[2 + i] = c));
for (let i = 0; i < 10; i++) KEY_NAMES[59 + i] = `F${i + 1}`;

/** combo:super+44 -> Super+Z */
function comboLabel(spec: string): string {
  const mods: Record<string, string> = { ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', super: 'Super' };
  return spec
    .replace(/^combo:/, '')
    .split('+')
    .map((p) => mods[p] ?? KEY_NAMES[Number(p)] ?? `#${p}`)
    .join('+');
}

function sideLabel(s: KvmSide): string {
  return { off: t('Off'), left: t('Left of this screen'), right: t('Right of this screen'), top: t('Above this screen'), bottom: t('Below this screen') }[s];
}

/** The PC: Remote page section. */
export function KvmPc({ state, run, phones }: { state: AppState; run: Run; phones: DeviceView[] }) {
  const k = state.settings.kvm;
  const view = state.kvm;
  const [hostPort, setHostPort] = useState('');
  const [code, setCode] = useState('');
  const [recording, setRecording] = useState(false);
  if (!k || !view) return null;
  const save = (patch: Partial<KvmSettings>) => run(() => window.meshdrop.setSettings({ kvm: { ...k, ...patch } }));
  const target = (id: string): KvmTarget => k.targets.find((x) => x.deviceId === id) ?? { deviceId: id, side: 'off', mode: 'a11y' };
  const setTarget = (id: string, patch: Partial<KvmTarget>) => {
    const next = { ...target(id), ...patch };
    // one phone per edge: a phone moved onto a taken edge takes it over
    const others = k.targets.filter((x) => x.deviceId !== id).map((x) => (next.side !== 'off' && x.side === next.side ? { ...x, side: 'off' as const } : x));
    return save({ targets: [...others, next].filter((x) => x.side !== 'off' || x.mode === 'adb') });
  };
  // a newly ticked phone takes the first edge no other phone uses
  const freeSide = (id: string): KvmSide =>
    (['right', 'left', 'top', 'bottom'] as KvmSide[]).find((e) => !k.targets.some((x) => x.deviceId !== id && x.side === e)) ?? 'right';
  const anyAdb = k.targets.some((x) => x.mode === 'adb' && x.side !== 'off');
  const driving = view.driving ? phones.find((d) => d.deviceId === view.driving)?.alias ?? t('a phone') : undefined;
  return (
    <>
      <h2>{t('Keyboard and mouse')}</h2>
      <p className="muted">
        {t("Press the shortcut, then move the pointer toward the side where a phone sits: this PC's mouse, touchpad and keyboard go to that phone. Push the pointer back past the phone's edge to come home; nothing switches until the next shortcut.")}
      </p>
      <div className="kvm-switch">
        <strong>{t('Share my mouse and keyboard with phones')}</strong>
        <button className={k.on ? '' : 'primary'} aria-pressed={k.on} onClick={() => void save({ on: !k.on })}>
          {k.on ? t('Turn off') : t('Turn on')}
        </button>
      </div>
      {!k.on && <p className="muted">{t('Off: your mouse and keyboard stay on this PC.')}</p>}
      {k.on && view.error && (
        <p className="error-text">
          {view.error}{' '}
          {!view.running &&
            (view.direct === false ? (
              <button onClick={() => void run(() => window.meshdrop.kvmDirect(true))}>{t('Set up once')}</button>
            ) : (
              <button onClick={() => void save({})}>{t('Try again')}</button>
            ))}
        </p>
      )}
      {k.on && !view.error && (
        <p className="muted">
          {driving ? t('Now using {name}.', { name: driving }) : view.running ? (view.armed ? t('Now push the pointer toward a phone.') : k.edges ? t('Ready: push the pointer toward a phone.') : t('Ready: press the shortcut, then push the pointer toward a phone.')) : t('Starting…')}
          {driving && (
            <>
              {' '}
              <button onClick={() => void run(() => window.meshdrop.kvmRelease())}>{t('Bring it back')}</button>
            </>
          )}
        </p>
      )}
      {k.on && view.directRule && (
        <p className="muted">
          {t('Set up once is done: MeshDrop and apps you run can read the keyboard.')}{' '}
          <button onClick={() => void run(() => window.meshdrop.kvmDirect(false))}>{t('Undo set up')}</button>
        </p>
      )}
      {(
        <>
          <h3>{t('Which phones')}</h3>
          <p className="muted">{t('Tick each phone to use, and pick where it sits next to this screen.')}</p>
          {phones.length === 0 && <p className="muted">{t('Pair a phone first.')}</p>}
          <ul className="list">
            {phones.map((d) => {
              const tg = target(d.deviceId);
              return (
                <li key={d.deviceId} className="kvm-row">
                  <label className="kvm-use">
                    <input
                      type="checkbox"
                      aria-label={t('Use {name}', { name: d.alias })}
                      checked={tg.side !== 'off'}
                      onChange={(e) => void setTarget(d.deviceId, { side: e.target.checked ? freeSide(d.deviceId) : 'off' })}
                    />
                    <Peer text={d.alias} />
                  </label>
                  <select aria-label={t('Where the phone is')} disabled={tg.side === 'off'} value={tg.side === 'off' ? '' : tg.side} onChange={(e) => void setTarget(d.deviceId, { side: e.target.value as KvmSide })}>
                    {tg.side === 'off' && <option value="">{t('Not used')}</option>}
                    {SIDES.filter((s) => s !== 'off').map((s) => (
                      <option key={s} value={s}>
                        {sideLabel(s)}
                      </option>
                    ))}
                  </select>
                  <select aria-label={t('How the phone is driven')} value={tg.mode} onChange={(e) => void setTarget(d.deviceId, { mode: e.target.value as KvmTarget['mode'] })}>
                    <option value="a11y">{t('Normal (Accessibility)')}</option>
                    <option value="adb">{t('Wireless debugging (real mouse)')}</option>
                  </select>
                </li>
              );
            })}
          </ul>
          <label className="kvm-field">
            {t('Pointer speed on the phone')} ({k.speed.toFixed(2)}×)
            <input type="range" min={0.25} max={8} step={0.25} value={k.speed} onChange={(e) => void save({ speed: Number(e.target.value) })} />
          </label>
          <label className="kvm-field">
            {t('Shortcut')}
            <select value={k.hotkey ?? 'superz'} onChange={(e) => void save({ hotkey: e.target.value as NonNullable<KvmSettings['hotkey']> })}>
              {k.hotkey?.startsWith('combo:') && <option value={k.hotkey}>{comboLabel(k.hotkey)}</option>}
              <option value="superz">{t('Super (Windows key) + Z')}</option>
              <option value="ctrlshift">{t('Ctrl+Shift, pressed and let go together')}</option>
              <option value="shifts">{t('Both Shift keys together')}</option>
              <option value="ctrl2">{t('Ctrl twice quickly')}</option>
            </select>
            <button
              disabled={recording || !view.running}
              onClick={() => {
                setRecording(true);
                void run(() => window.meshdrop.kvmRecordHotkey()).finally(() => setRecording(false));
              }}
            >
              {t('Change')}
            </button>
          </label>
          {recording && <p className="muted">{t('Press your new shortcut now: two or three keys together, then let them go.')}</p>}
          <label className="kvm-use">
            <input type="checkbox" checked={k.edges === true} onChange={(e) => void save({ edges: e.target.checked })} />
            {t('Switch by pushing past the edge without the shortcut')}
          </label>
          <p className="muted">{t('Off by default: Ubuntu does not tell apps where the pointer is, so MeshDrop guesses, and a guess that drifts can switch while you are only clicking.')}</p>
          <label className="kvm-field">
            {t('Pointer acceleration')}
            <select value={k.accel ?? 'medium'} onChange={(e) => void save({ accel: e.target.value as KvmAccel })}>
              <option value="off">{t('Off')}</option>
              <option value="low">{t('Low')}</option>
              <option value="medium">{t('Medium')}</option>
              <option value="high">{t('High')}</option>
            </select>
          </label>
          <p className="muted">{t('Quick moves go further, slow ones stay precise. Changes apply at once, even while you use the phone.')}</p>
          <p className="muted">
            {t('Normal works on every phone: turn on "MeshDrop: PC mouse and keyboard" in its Accessibility settings. Clicks become taps, the wheel scrolls, and typing goes into the field you tap.')}{' '}
            {t('Wireless debugging is a real mouse and keyboard (hover, right click, live drags, every key), but the phone needs Developer options and pairing once; after a phone restart, turn wireless debugging on again.')}
          </p>
          {anyAdb && (
            <>
              <h3>{t('Wireless debugging')}</h3>
              <p className="muted">{t('On the phone: Settings › Developer options › Wireless debugging › Pair device with pairing code. Enter what it shows here.')}</p>
              <div className="row">
                <input placeholder={t('IP address:port')} value={hostPort} onChange={(e) => setHostPort(e.target.value.trim())} />
                <input placeholder={t('6-digit code')} inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
                <button
                  className="primary"
                  disabled={!hostPort || code.length !== 6}
                  onClick={() =>
                    void run(async () => {
                      await window.meshdrop.kvmPair(hostPort, code);
                      setCode('');
                    })
                  }
                >
                  {t('Pair')}
                </button>
              </div>
              <label className="kvm-field">
                {t('Right click')}
                <select value={k.rightClick} onChange={(e) => void save({ rightClick: e.target.value as KvmSettings['rightClick'] })}>
                  <option value="back">{t('Back, like a phone')}</option>
                  <option value="click">{t('Right click, like a PC')}</option>
                </select>
              </label>
              <p className="muted">
                {view.adb.length === 0
                  ? t('No phone with wireless debugging found yet.')
                  : t('Found: {list}', { list: view.adb.map((a) => `${a.model ?? a.serial} (${a.state === 'device' ? t('ready') : a.state})`).join(', ') })}{' '}
                <button onClick={() => void run(() => window.meshdrop.kvmAdbRefresh())}>{t('Look again')}</button>
              </p>
            </>
          )}
        </>
      )}
    </>
  );
}

/** The phone: which PCs may drive it, and the Android switches that needs. */
export function KvmPhone({ state, run, pcs }: { state: AppState; run: Run; pcs: DeviceView[] }) {
  const s = state.settings;
  const p = state.kvmPhone;
  if (!p || pcs.length === 0) return null;
  const allow = (id: string, on: boolean) =>
    run(() => window.meshdrop.setSettings({ remoteFrom: on ? [...s.remoteFrom.filter((x) => x !== id), id] : s.remoteFrom.filter((x) => x !== id) }));
  const some = pcs.some((d) => s.remoteFrom.includes(d.deviceId));
  const by = p.drivenBy ? pcs.find((d) => d.deviceId === p.drivenBy)?.alias : undefined;
  return (
    <>
      <h2>{t("A PC's mouse and keyboard")}</h2>
      <p className="muted">{t("Let a PC use this phone with its mouse, touchpad and keyboard: on the PC, push the pointer past the screen edge you picked for this phone.")}</p>
      {by && <p>{t('{name} is using this phone now.', { name: by })}</p>}
      <ul className="list">
        {pcs.map((d) => (
          <li key={d.deviceId}>
            <label className="toggle">
              <input type="checkbox" checked={s.remoteFrom.includes(d.deviceId)} onChange={(e) => void allow(d.deviceId, e.target.checked)} /> {t('Let {name} control this phone', { name: d.alias })}
            </label>
          </li>
        ))}
      </ul>
      {some && p.a11yStopped && (
        <p className="error-text">
          {t('Android stopped "MeshDrop: PC mouse and keyboard" although it is switched on. Turn it off and on again in Accessibility. On Xiaomi, also allow Autostart for MeshDrop.')}
        </p>
      )}
      {some && (
        <div className="row wrap">
          {!p.a11y && (
            <button className="primary" onClick={() => void run(() => window.meshdrop.keepAliveAction!('kvm-accessibility'))}>
              {p.a11yStopped ? t('Open Accessibility') : t('Turn on in Accessibility')}
            </button>
          )}
          {p.a11y && <span className="muted">{t('Accessibility: on.')}</span>}
          {!p.a11y && !p.overlay && (
            <button onClick={() => void run(() => window.meshdrop.keepAliveAction!('kvm-overlay'))}>{t('Show the pointer over other apps')}</button>
          )}
          <button onClick={() => void run(() => window.meshdrop.keepAliveAction!('kvm-developer'))}>{t('Wireless debugging settings')}</button>
        </div>
      )}
    </>
  );
}
