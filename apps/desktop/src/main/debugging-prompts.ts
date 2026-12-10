import { readFileSync } from 'node:fs';
import { writeFileAtomic } from '@meshdrop/core/src/trust.ts';
import type { AppState, DeviceView } from '../shared/api.ts';

export type DebuggingFeature = 'desk' | 'mirror' | 'keyboard';
type Reason = 'detected' | 'feature';
const DETECTED = 1;
const FEATURE = 2;

function matchesDevice(state: AppState, device: DeviceView, serial: string, model?: string): boolean {
  const target = state.settings.kvm?.targets.find((item) => item.deviceId === device.deviceId);
  const host = device.host?.replace(/^::ffff:/, '');
  const endpoint = /^(?:\[(.+)\]|([^:]+)):\d+$/.exec(serial);
  return Boolean((target?.serial && target.serial === serial)
    || (host && host === (endpoint?.[1] ?? endpoint?.[2]))
    || (model && model.replace(/_/g, ' ').toLowerCase() === device.alias.toLowerCase()));
}

export class DebuggingPrompts {
  private readonly sent = new Map<string, number>();
  private state?: AppState;
  private ready = false;
  private timer?: NodeJS.Timeout;

  private readonly file: string;
  private readonly send: (id: string, reason: Reason) => Promise<unknown>;

  constructor(file: string, send: (id: string, reason: Reason) => Promise<unknown>) {
    this.file = file;
    this.send = send;
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8')) as Record<string, number>;
      for (const [id, flags] of Object.entries(stored)) {
        if (Number.isInteger(flags) && flags > 0 && flags <= 3) this.sent.set(id, flags);
      }
    } catch {
      // No previous prompts on this desktop.
    }
  }

  start(state: AppState): void {
    this.ready = true;
    this.observe(state);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.ready = false;
    this.state = undefined;
  }

  observe(state: AppState): void {
    this.state = state;
    if (!this.ready) return;
    let changed = false;
    for (const phone of state.devices) {
      if ((!phone.trusted || state.kvm?.adb.some((d) => d.state === 'device' && matchesDevice(state, phone, d.serial, d.model)))
          && this.sent.delete(phone.deviceId)) changed = true;
    }
    if (changed) this.save();
    if (!this.timer && this.missing().some((phone) => !this.sent.has(phone.deviceId))) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        for (const phone of this.missing()) {
          if (!this.sent.has(phone.deviceId)) this.prompt(phone.deviceId, 'detected', DETECTED);
        }
      }, 3500).unref();
    }
  }

  request(feature: DebuggingFeature): void {
    if (!this.ready) return;
    for (const phone of this.missing()) {
      if (feature === 'keyboard' && !this.state?.settings.kvm?.targets.some((target) =>
        target.deviceId === phone.deviceId && target.mode === 'adb' && target.side !== 'off')) continue;
      const flags = this.sent.get(phone.deviceId) ?? 0;
      if (flags & FEATURE) continue;
      // When discovery and the first feature open coincide, combine them into one prompt.
      this.prompt(phone.deviceId, flags ? 'feature' : 'detected', flags ? DETECTED | FEATURE : DETECTED);
    }
  }

  private missing(): DeviceView[] {
    const state = this.state;
    if (!state?.kvm) return [];
    return state.devices.filter((phone) => phone.trusted && phone.reach === 'lan'
      && (phone.deviceType === 'mobile' || phone.deviceType === 'tablet')
      && !state.kvm!.adb.some((d) => ['device', 'unauthorized'].includes(d.state) && matchesDevice(state, phone, d.serial, d.model)));
  }

  private prompt(id: string, reason: Reason, flags: number): void {
    this.sent.set(id, flags);
    this.save();
    void this.send(id, reason).catch(() => undefined);
  }

  private save(): void {
    try {
      writeFileAtomic(this.file, JSON.stringify(Object.fromEntries(this.sent)));
    } catch (error) {
      console.warn('Could not save debugging reminder state:', error);
    }
  }
}
