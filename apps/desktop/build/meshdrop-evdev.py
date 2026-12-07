#!/usr/bin/env python3
# MeshDrop shared keyboard and mouse (KVM) without the GNOME dialog: reads the mice, touchpads and
# keyboards from /dev/input and places the pointer through /dev/uinput, like a KVM switch under the
# compositor. Speaks the same lines as meshdrop-capture.py (see the top of that file):
#   out: r, z, a ID X Y, x, m, b, s, d, k, e, h, w 0|1
#   in:  barriers SIDES, edges always|armed, hotkey superz|ctrlshift|shifts|ctrl2|combo:K+K[+K],
#        record, release X Y, go SIDE, q
#   record: the next keys pressed together, once all are let go, come out as c K+K (c - for fewer
#   than two); K is ctrl, shift, alt, super or an evdev key code.
#   The switch shortcut (Super+Z, Ctrl+Shift or both Shift keys, pressed and let go alone; or Ctrl twice) on
#   this PC arms the edges: the next
#   push past a phone's edge goes there (w 1 armed, w 0 not). Coming home disarms them. Pressed while
#   a phone has the pointer, it says h (the app brings the pointer home).
#
# Access comes either from this user (the `input` group) or from meshdrop-input-open (setgid input,
# set up once with a password), which opened the devices, gave the group up and handed the
# descriptors over in MESHDROP_EVDEV_FDS / MESHDROP_UINPUT_FD. This script never asks for more.
#
# Wayland never says where the pointer is, so we follow it: the user's moves are dead-reckoned
# with an approximation of GNOME's pointer acceleration and clamped to the monitors, and our own
# moves (an absolute virtual pointer) are exact. Pinned against a screen edge both agree, and the
# push past that edge is what hands the pointer to a phone. While a phone has it, the devices are
# grabbed (EVIOCGRAB), so this PC sees nothing until the pointer comes home.
import errno
import fcntl
import glob
import math
import os
import select
import struct
import sys
import time

# ---- kernel interfaces ----

EV_SYN, EV_KEY, EV_REL, EV_ABS = 0, 1, 2, 3
SYN_REPORT, SYN_DROPPED = 0, 3
REL_X, REL_Y, REL_HWHEEL, REL_WHEEL, REL_WHEEL_HI_RES, REL_HWHEEL_HI_RES = 0, 1, 6, 8, 11, 12
ABS_X, ABS_Y = 0, 1
BTN_LEFT, BTN_RIGHT, BTN_MIDDLE = 0x110, 0x111, 0x112
BTN_TOOL_FINGER, BTN_TOUCH = 0x145, 0x14A
BTN_TOOL_DOUBLETAP, BTN_TOOL_TRIPLETAP, BTN_TOOL_QUADTAP = 0x14D, 0x14E, 0x14F
KEY_ESC, KEY_A, KEY_Z = 1, 30, 44
KEY_LCTRL, KEY_RCTRL, KEY_LALT, KEY_RALT = 29, 97, 56, 100
KEY_LCTRL_TAP = KEY_LCTRL  # a lone Ctrl tap: GNOME's "Locate pointer" ripple
INPUT_PROP_DIRECT = 1
FMT = "llHHi"
EVSZ = struct.calcsize(FMT)


def _ioc(d, t, nr, size):
    return (d << 30) | (size << 16) | (t << 8) | nr


def EVIOCGBIT(ev, n):
    return _ioc(2, 0x45, 0x20 + ev, n)


def EVIOCGABS(a):
    return _ioc(2, 0x45, 0x40 + a, 24)


EVIOCGNAME = _ioc(2, 0x45, 0x06, 256)
EVIOCGPROP = _ioc(2, 0x45, 0x09, 8)
EVIOCGKEY = _ioc(2, 0x45, 0x18, 96)
EVIOCGRAB = _ioc(1, 0x45, 0x90, 4)
UI_SET_EVBIT, UI_SET_KEYBIT, UI_SET_ABSBIT = _ioc(1, 0x55, 100, 4), _ioc(1, 0x55, 101, 4), _ioc(1, 0x55, 103, 4)
UI_DEV_SETUP, UI_ABS_SETUP = _ioc(1, 0x55, 3, 92), _ioc(1, 0x55, 4, 28)
UI_DEV_CREATE, UI_DEV_DESTROY = _ioc(0, 0x55, 1, 0), _ioc(0, 0x55, 2, 0)
VIRTUAL_NAME = b"MeshDrop virtual pointer"
ABS_MAXV = 65535

SIDES = {"left": 1, "right": 2, "top": 3, "bottom": 4}
PUSH_PX = 28        # how far past the edge the pointer must be pushed to go to the phone
PUSH_IDLE_S = 0.5   # a push pauses longer than this starts again
TP_PX_PER_MM = 8.0  # touchpad millimetres to pointer pixels before acceleration
TAP_S, TAP_MM = 0.22, 1.5
CTRL_TAP_S = 0.35   # a Ctrl press shorter than this, with no other key, is a tap
CTRL_TWICE_S = 0.45  # two taps within this make the shortcut
ARM_S = 15.0  # the shortcut arms the edges for this long
ARM_PUSH_PX = 200  # after the shortcut, this much motion one way picks the phone on that side
KEY_LSHIFT, KEY_RSHIFT = 42, 54
mode = {"hotkey": "superz", "always": False, "armed_until": 0.0, "dx": 0.0, "dy": 0.0}


def bits(fd, req, nbytes):
    buf = bytearray(nbytes)
    try:
        fcntl.ioctl(fd, req, buf)
    except OSError:
        return set()
    return {i for i in range(nbytes * 8) if buf[i >> 3] >> (i & 7) & 1}


motion = [0.0, 0.0]  # pointer motion for the phone, sent once per batch of device events


def out(line):
    if motion[0] or motion[1]:
        m = "m %.2f %.2f\n" % (motion[0], motion[1])
        motion[0] = motion[1] = 0.0
        line = m + line
    try:
        os.write(1, (line + "\n").encode())
    except OSError:
        os._exit(0)


def flush_motion():
    if motion[0] or motion[1]:
        dx, dy = motion
        motion[0] = motion[1] = 0.0
        try:
            os.write(1, ("m %.2f %.2f\n" % (dx, dy)).encode())
        except OSError:
            os._exit(0)


def fail(msg):
    out("e " + msg.replace("\n", " "))
    cleanup()
    os._exit(1)


# ---- GNOME settings (pointer speed, natural scrolling) and the monitors ----

try:
    import gi

    gi.require_version("Gio", "2.0")
    from gi.repository import Gio, GLib
except Exception:  # noqa: BLE001 - runs without GI too, with defaults
    Gio = GLib = None

prefs = {"mouse_speed": 0.0, "mouse_flat": False, "mouse_natural": False, "tp_speed": 0.0, "tp_natural": True}


_settings = {}


def gsettings(schema):
    """One Gio.Settings per schema (absent: None), kept so its change signals arrive."""
    if schema not in _settings:
        src = Gio.SettingsSchemaSource.get_default() if Gio else None
        _settings[schema] = Gio.Settings.new(schema) if src and src.lookup(schema, True) else None
    return _settings[schema]


def read_prefs(*_args):
    if not Gio:
        return
    for schema, keys in (
        ("org.gnome.desktop.peripherals.mouse", (("speed", "mouse_speed"), ("natural-scroll", "mouse_natural"), ("accel-profile", "mouse_flat"))),
        ("org.gnome.desktop.peripherals.touchpad", (("speed", "tp_speed"), ("natural-scroll", "tp_natural"))),
    ):
        s = gsettings(schema)
        if s is None:
            continue
        for key, name in keys:
            try:
                v = s.get_value(key).unpack()
            except Exception:  # noqa: BLE001
                continue
            prefs[name] = (v == "flat") if key == "accel-profile" else v


_bus = None
zones_dirty = True


def session_bus():
    global _bus
    if _bus is None and Gio:
        try:
            _bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        except Exception:  # noqa: BLE001
            _bus = None
    return _bus


def watch_changes():
    """Monitors and pointer settings are read again only when GNOME says they changed."""
    global zones_dirty
    bus = session_bus()
    if bus:

        def changed(*_a):
            global zones_dirty
            zones_dirty = True

        bus.signal_subscribe("org.gnome.Mutter.DisplayConfig", "org.gnome.Mutter.DisplayConfig", "MonitorsChanged", "/org/gnome/Mutter/DisplayConfig", None, Gio.DBusSignalFlags.NONE, changed)
    for schema in ("org.gnome.desktop.peripherals.mouse", "org.gnome.desktop.peripherals.touchpad"):
        st = gsettings(schema)
        if st is not None:
            st.connect("changed", read_prefs)


def pump_glib():
    """Delivers the GLib signals (monitor and settings changes) without a GLib main loop."""
    if GLib:
        ctx = GLib.MainContext.default()
        while ctx.pending():
            ctx.iteration(False)


def read_zones():
    """Logical monitors as (w, h, x, y), from Mutter's DisplayConfig."""
    bus = session_bus()
    if not bus:
        return []
    try:
        v = bus.call_sync("org.gnome.Mutter.DisplayConfig", "/org/gnome/Mutter/DisplayConfig", "org.gnome.Mutter.DisplayConfig", "GetCurrentState", None, None, Gio.DBusCallFlags.NONE, 3000, None)
    except Exception:  # noqa: BLE001
        return []
    _serial, monitors, logical, props = v.unpack()
    logical_px = props.get("layout-mode", 1) == 1
    size = {}
    for spec, modes, _mprops in monitors:
        for mode in modes:
            if mode[6].get("is-current"):
                size[tuple(spec)] = (mode[1], mode[2])
    zones = []
    for x, y, scale, transform, _primary, specs, _lprops in logical:
        if not specs:
            continue
        w, h = size.get(tuple(specs[0]), (0, 0))
        if transform % 2 == 1:
            w, h = h, w
        if logical_px and scale:
            w, h = round(w / scale), round(h / scale)
        if w and h:
            zones.append((w, h, x, y))
    return zones


# ---- devices ----


class Dev:
    def __init__(self, fd, path):
        self.fd, self.path = fd, path
        try:
            self.name = bytes(fcntl.ioctl(fd, EVIOCGNAME, bytes(256))).split(b"\0")[0]
        except OSError:
            self.name = b""
        types = bits(fd, EVIOCGBIT(0, 4), 4)
        keys = bits(fd, EVIOCGBIT(EV_KEY, 96), 96) if EV_KEY in types else set()
        rels = bits(fd, EVIOCGBIT(EV_REL, 4), 4) if EV_REL in types else set()
        abss = bits(fd, EVIOCGBIT(EV_ABS, 8), 8) if EV_ABS in types else set()
        direct = INPUT_PROP_DIRECT in bits(fd, EVIOCGPROP, 8)
        self.mouse = REL_X in rels and BTN_LEFT in keys
        self.pad = ABS_X in abss and BTN_TOOL_FINGER in keys and not direct
        self.kbd = KEY_A in keys and KEY_Z in keys
        self.hires_v, self.hires_h = REL_WHEEL_HI_RES in rels, REL_HWHEEL_HI_RES in rels
        self.grabbed = False
        self.rx = self.ry = 0  # relative motion in this frame
        self.wheel = [0, 0]
        if self.pad:
            ax = struct.unpack("6i", fcntl.ioctl(fd, EVIOCGABS(ABS_X), bytes(24)))
            ay = struct.unpack("6i", fcntl.ioctl(fd, EVIOCGABS(ABS_Y), bytes(24)))
            # units per millimetre (resolution), else guess a 100 mm wide pad
            self.ux = ax[5] or max(1, (ax[2] - ax[1]) / 100.0)
            self.uy = ay[5] or self.ux
            self.x = self.y = None
            self.lx = self.ly = None
            self.fingers = 0
            self.tools = {}
            self.touch_at = 0.0
            self.moved = 0.0
            self.maxf = 0
            self.clicked = False
            self.click_code = {}

    @property
    def wanted(self):
        return (self.mouse or self.pad or self.kbd) and not self.name.startswith(VIRTUAL_NAME)

    def grab(self, on):
        if self.grabbed == on:
            return True
        try:
            fcntl.ioctl(self.fd, EVIOCGRAB, 1 if on else 0)
        except OSError:
            return False
        self.grabbed = on
        return True

    def keys_down(self):
        return bool(bits(self.fd, EVIOCGKEY, 96))


devs = {}  # fd -> Dev
opener = os.environ.get("MESHDROP_EVDEV_OPENER")
uinput = None
last_abs = [None, None]


def add_device(fd, path):
    try:
        d = Dev(fd, path)
    except OSError:
        os.close(fd)
        return
    if d.wanted:
        devs[fd] = d
    else:
        os.close(fd)


def open_devices():
    given = os.environ.get("MESHDROP_EVDEV_FDS")
    if given is not None:
        for s in given.split(","):
            if s.strip().isdigit():
                add_device(int(s), "fd" + s)
        return
    for p in sorted(glob.glob("/dev/input/event*")):
        try:
            add_device(os.open(p, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC), p)
        except OSError:
            pass


def open_uinput():
    global uinput
    fd = None
    given = os.environ.get("MESHDROP_UINPUT_FD", "")
    if given.lstrip("-").isdigit() and int(given) >= 0:
        fd = int(given)
    else:
        try:
            fd = os.open("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK | os.O_CLOEXEC)
        except OSError:
            return
    try:
        fcntl.ioctl(fd, UI_SET_EVBIT, EV_KEY)
        for b in (BTN_LEFT, BTN_RIGHT, BTN_MIDDLE, KEY_LCTRL_TAP):
            fcntl.ioctl(fd, UI_SET_KEYBIT, b)
        fcntl.ioctl(fd, UI_SET_EVBIT, EV_ABS)
        for a in (ABS_X, ABS_Y):
            fcntl.ioctl(fd, UI_SET_ABSBIT, a)
            fcntl.ioctl(fd, UI_ABS_SETUP, struct.pack("H2x6i", a, 0, 0, ABS_MAXV, 0, 0, 0))
        fcntl.ioctl(fd, UI_DEV_SETUP, struct.pack("HHHH80sI", 0x06, 0x1209, 0x4D44, 1, VIRTUAL_NAME, 0))
        fcntl.ioctl(fd, UI_DEV_CREATE)
        uinput = fd
    except OSError:
        os.close(fd)


# ---- "you are back": GNOME's Locate pointer ripple ----

LOCATE = ("org.gnome.desktop.interface", "locate-pointer")
locate = {"was": None, "until": 0.0, "tap_at": 0.0}


def arm_locate():
    """Going to a phone: switch GNOME's Locate pointer on (it is put back after the return)."""
    st = gsettings(LOCATE[0]) if Gio else None
    if st is None or locate["was"] is not None:
        return
    try:
        if not st.get_boolean(LOCATE[1]):
            st.set_boolean(LOCATE[1], True)
            locate["was"] = False
            Gio.Settings.sync()
    except Exception:  # noqa: BLE001
        pass


def show_return():
    """A ripple around the pointer soon (GNOME needs a moment to see Locate pointer switched on)."""
    arm_locate()
    locate["tap_at"] = time.monotonic() + 0.15


def tap_ctrl():
    """A lone Ctrl tap on the virtual device: GNOME draws the ripple around the pointer."""
    if uinput is None or not Gio or gsettings(LOCATE[0]) is None:
        return
    try:
        os.write(uinput, b"".join(struct.pack(FMT, 0, 0, t, c, v) for t, c, v in ((EV_KEY, KEY_LCTRL_TAP, 1), (EV_SYN, SYN_REPORT, 0), (EV_KEY, KEY_LCTRL_TAP, 0), (EV_SYN, SYN_REPORT, 0))))
    except OSError:
        pass
    locate["until"] = time.monotonic() + 1.5


def restore_locate():
    if locate["was"] is None:
        return
    try:
        gsettings(LOCATE[0]).set_boolean(LOCATE[1], locate["was"])
        Gio.Settings.sync()
    except Exception:  # noqa: BLE001
        pass
    locate["was"] = None


def cleanup():
    restore_locate()
    for d in devs.values():
        d.grab(False)
    if uinput is not None:
        try:
            fcntl.ioctl(uinput, UI_DEV_DESTROY)
        except OSError:
            pass


# ---- where the pointer is ----

zones = []
desk = [0, 0, 1, 1]  # left top right bottom
pos = [0.0, 0.0]
sides = set()
push = {"side": None, "px": 0.0, "at": 0.0}
grabbed = False
buttons = set()  # buttons this PC holds (no crossing while dragging)


def set_zones(z):
    global zones
    zones = z or [(1920, 1080, 0, 0)]
    desk[:] = [min(a[2] for a in zones), min(a[3] for a in zones), max(a[2] + a[0] for a in zones), max(a[3] + a[1] for a in zones)]
    out("z " + ";".join("%d %d %d %d" % a for a in zones))


def zone_at(x, y):
    for z in zones:
        if z[2] <= x < z[2] + z[0] and z[3] <= y < z[3] + z[1]:
            return z
    return None


def warp(x, y):
    """Puts the real pointer at x y (logical pixels) through the absolute virtual pointer."""
    pos[0], pos[1] = x, y
    if uinput is None:
        return
    w, h = max(1, desk[2] - desk[0] - 1), max(1, desk[3] - desk[1] - 1)
    ax = max(0, min(ABS_MAXV, round((x - desk[0]) / w * ABS_MAXV)))
    ay = max(0, min(ABS_MAXV, round((y - desk[1]) / h * ABS_MAXV)))
    evs = []
    # the kernel drops a value equal to the last one: nudge it so the move always arrives
    if ax == last_abs[0] and ay == last_abs[1]:
        evs += [(EV_ABS, ABS_X, ax + (1 if ax < ABS_MAXV else -1)), (EV_SYN, SYN_REPORT, 0)]
    evs += [(EV_ABS, ABS_X, ax), (EV_ABS, ABS_Y, ay), (EV_SYN, SYN_REPORT, 0)]
    try:
        os.write(uinput, b"".join(struct.pack(FMT, 0, 0, t, c, v) for t, c, v in evs))
        last_abs[0], last_abs[1] = ax, ay
    except OSError:
        pass


def accel(v, speed, flat, lo, k, hi):
    if flat:
        return max(0.1, 1.0 + speed)
    return (1.0 + 0.6 * speed) * max(lo, min(hi, lo + k * v))


def armed_motion(dx, dy, now):
    """After the shortcut the way the pointer moves picks the phone, wherever it is: the followed
    position can drift, the direction cannot."""
    if not (now < mode["armed_until"]) or buttons:
        return False
    mode["dx"] += dx
    mode["dy"] += dy
    ax, ay = abs(mode["dx"]), abs(mode["dy"])
    if max(ax, ay) < ARM_PUSH_PX:
        return False
    if ax >= ay * 2:
        side = "right" if mode["dx"] > 0 else "left"
    elif ay >= ax * 2:
        side = "bottom" if mode["dy"] > 0 else "top"
    else:
        side = None
    if side not in sides:
        mode["dx"] = mode["dy"] = 0.0  # no phone that way (or a diagonal): start counting again
        return False
    activate(side)
    return True


def home_motion(dx, dy, now):
    """The user moved this PC's pointer by dx dy pixels: follow it and watch the edges."""
    if armed_motion(dx, dy, now):
        return
    old = zone_at(pos[0], pos[1]) or zones[0]
    nx, ny = pos[0] + dx, pos[1] + dy
    if zone_at(nx, ny):
        pos[0], pos[1] = nx, ny
        push["side"] = None
        return
    cx = max(old[2], min(old[2] + old[0] - 1, nx))
    cy = max(old[3], min(old[3] + old[1] - 1, ny))
    ox, oy = nx - cx, ny - cy
    pos[0], pos[1] = cx, cy
    side = None
    if ox < 0 and old[2] == desk[0]:
        side, over = "left", -ox
    elif ox > 0 and old[2] + old[0] == desk[2]:
        side, over = "right", ox
    if oy < 0 and old[3] == desk[1] and (side is None or -oy > over):
        side, over = "top", -oy
    elif oy > 0 and old[3] + old[1] == desk[3] and (side is None or oy > over):
        side, over = "bottom", oy
    if side not in sides or buttons or not mode["always"]:
        push["side"] = None
        return
    if push["side"] != side or now - push["at"] > PUSH_IDLE_S:
        push["side"], push["px"] = side, 0.0
    push["px"] += over
    push["at"] = now
    if push["px"] >= PUSH_PX:
        push["side"] = None
        activate(side)


def activate(side):
    global grabbed
    grabbed = True
    for d in devs.values():
        # a keyboard with a key still down waits, or this PC would keep that key pressed
        if d.mouse or d.pad or not d.keys_down():
            d.grab(True)
    held.clear()
    arm_locate()
    set_armed(False)
    out("a %d %.1f %.1f" % (SIDES[side], pos[0], pos[1]))


def release(x, y):
    global grabbed
    if not grabbed:
        return
    motion[0] = motion[1] = 0.0
    grabbed = False
    for d in devs.values():
        d.grab(False)
        if d.pad:
            d.lx = d.ly = None
    if x is None:
        x, y = pos
    z = zone_at(x, y) or zones[0]
    warp(max(z[2], min(z[2] + z[0] - 1, x)), max(z[3], min(z[3] + z[1] - 1, y)))
    show_return()
    out("x")


# ---- events ----

held = set()
ctrl = {"down": 0.0, "clean": False, "last": 0.0}


def set_armed(on, now=0.0):
    was = mode["armed_until"] > 0
    mode["armed_until"] = now + ARM_S if on else 0.0
    mode["dx"] = mode["dy"] = 0.0
    if on != was:
        out("w %d" % (1 if on else 0))


def shortcut(now):
    """The switch shortcut: home from a phone; on this PC, arm (or disarm) the edges."""
    if grabbed:
        out("h")
    elif mode["armed_until"] > now:
        set_armed(False)
    else:
        set_armed(True, now)
        push["side"] = None
        show_return()


MODS = {"ctrl": {KEY_LCTRL, KEY_RCTRL}, "shift": {KEY_LSHIFT, KEY_RSHIFT}, "alt": {KEY_LALT, KEY_RALT}, "super": {125, 126}}
PRESETS = {"superz": "super+%d" % KEY_Z, "ctrlshift": "ctrl+shift", "shifts": "%d+%d" % (KEY_LSHIFT, KEY_RSHIFT)}


def parse_combo(spec):
    """ctrl+44 -> [{29, 97}, {44}] (each group: one of its keys must be down); None if not valid."""
    groups = []
    for part in spec.split("+"):
        if part in MODS:
            groups.append(MODS[part])
        elif part.isdigit() and 0 < int(part) < 0x100:
            groups.append({int(part)})
        else:
            return None
    return groups if 1 < len(groups) <= 3 else None


def combo_name(keys):
    out_, seen = [], set()
    for name in ("ctrl", "shift", "alt", "super"):
        if keys & MODS[name]:
            out_.append(name)
            seen |= MODS[name]
    out_ += [str(k) for k in sorted(keys - seen)]
    return "+".join(out_)


chords = parse_combo(PRESETS["superz"])
record = {"on": False, "keys": set(), "down": set()}


chord = {"ok": False, "at": 0.0}


def watch_record(code, value):
    """Recording a new shortcut: True while it takes the keys."""
    if not record["on"] or value == 2:
        return record["on"]
    if value == 1:
        record["keys"].add(code)
        record["down"].add(code)
    else:
        record["down"].discard(code)
        if not record["down"] and record["keys"]:
            name = combo_name(record["keys"])
            record["on"] = False
            out("c " + (name if parse_combo(name) else "-"))
    return True


def watch_chord(code, value, now):
    """The two keys of the shortcut down together, nothing else, then both let go: the shortcut.
    On release, so Ctrl+Shift+T and the like stay what they are."""
    if not chords or value == 2:
        return
    after = (held | {code}) if value else (held - {code})
    keys = set().union(*chords)
    if value == 1:
        if code in keys and all(after & g for g in chords) and not (after - keys):
            chord["ok"], chord["at"] = True, now
        elif code not in keys:
            chord["ok"] = False
    elif chord["ok"] and not (after & keys):
        chord["ok"] = False
        if now - chord["at"] < 0.8:
            shortcut(now)


def watch_ctrl(code, value, now):
    """Ctrl pressed twice quickly, alone (the switch shortcut): says h."""
    if code in (KEY_LCTRL, KEY_RCTRL):
        if value == 1:
            ctrl["down"], ctrl["clean"] = now, not (held - {KEY_LCTRL, KEY_RCTRL})
        elif value == 0 and ctrl["clean"] and now - ctrl["down"] < CTRL_TAP_S:
            ctrl["clean"] = False
            if now - ctrl["last"] < CTRL_TWICE_S:
                ctrl["last"] = 0.0
                if mode["hotkey"] == "ctrl2":
                    shortcut(now)
            else:
                ctrl["last"] = now
        return
    if value == 1:
        ctrl["clean"] = False
        ctrl["last"] = 0.0


def on_key(d, code, value, now):
    if value == 2:
        return  # autorepeat: the phone repeats on its own
    if d.kbd and code < 0x100 and not watch_record(code, value):
        watch_ctrl(code, value, now)
        watch_chord(code, value, now)
    if code in (BTN_LEFT, BTN_RIGHT, BTN_MIDDLE) or 0x113 <= code <= 0x117:
        if d.pad and code == BTN_LEFT:
            # a clickpad press with two fingers down is a right click, with three a middle one
            if value:
                d.click_code[code] = BTN_RIGHT if d.fingers == 2 else BTN_MIDDLE if d.fingers >= 3 else BTN_LEFT
                d.clicked = True
            code = d.click_code.pop(code, BTN_LEFT) if not value else d.click_code[code]
        if grabbed:
            out("b %d %d" % (code, value))
        elif value:
            buttons.add((d.fd, code))
        else:
            buttons.discard((d.fd, code))
        return
    if d.pad and code in (BTN_TOOL_FINGER, BTN_TOOL_DOUBLETAP, BTN_TOOL_TRIPLETAP, BTN_TOOL_QUADTAP):
        d.tools[code] = value
        return
    if d.pad and code == BTN_TOUCH:
        return
    if not d.kbd:
        return
    if value:
        held.add(code)
    else:
        held.discard(code)
    if not grabbed:
        return
    if not d.grabbed:
        if not d.keys_down():
            d.grab(True)
        return
    if value and code == KEY_ESC and held & {KEY_LCTRL, KEY_RCTRL} and held & {KEY_LALT, KEY_RALT}:
        held.clear()
        release(None, None)
        return
    out("k %d %d" % (code, value))


def pad_frame(d, now):
    n = 4 if d.tools.get(BTN_TOOL_QUADTAP) else 3 if d.tools.get(BTN_TOOL_TRIPLETAP) else 2 if d.tools.get(BTN_TOOL_DOUBLETAP) else 1 if d.tools.get(BTN_TOOL_FINGER) else 0
    if n != d.fingers:
        if d.fingers == 0 and n:
            d.touch_at, d.moved, d.maxf, d.clicked = now, 0.0, n, False
        if n == 0 and grabbed and not d.clicked and now - d.touch_at < TAP_S and d.moved < TAP_MM:
            code = BTN_RIGHT if d.maxf == 2 else BTN_MIDDLE if d.maxf >= 3 else BTN_LEFT
            out("b %d 1" % code)
            out("b %d 0" % code)
        d.maxf = max(d.maxf, n)
        d.fingers = n
        d.lx = d.ly = None  # a finger more or less: no jump
    if not n or d.x is None:
        return
    if d.lx is None:
        d.lx, d.ly = d.x, d.y
        return
    mx, my = (d.x - d.lx) / d.ux, (d.y - d.ly) / d.uy
    d.lx, d.ly = d.x, d.y
    if not mx and not my:
        return
    d.moved += math.hypot(mx, my)
    dt = max(4.0, (now - getattr(d, "last_t", now - 0.01)) * 1000)
    d.last_t = now
    if n == 1:
        if grabbed:
            motion[0] += mx * TP_PX_PER_MM
            motion[1] += my * TP_PX_PER_MM
        else:
            f = accel(math.hypot(mx, my) / dt, prefs["tp_speed"], False, 0.8, 2.5, 4.0)
            home_motion(mx * TP_PX_PER_MM * f, my * TP_PX_PER_MM * f, now)
    elif n == 2 and grabbed:
        sign = -1 if prefs["tp_natural"] else 1
        out("s %.2f %.2f" % (sign * mx * TP_PX_PER_MM, sign * my * TP_PX_PER_MM))


def mouse_frame(d, now):
    if d.rx or d.ry:
        dx, dy = d.rx, d.ry
        d.rx = d.ry = 0
        if grabbed:
            motion[0] += dx
            motion[1] += dy
        else:
            dt = max(4.0, (now - getattr(d, "last_t", now - 0.01)) * 1000)
            d.last_t = now
            f = accel(math.hypot(dx, dy) / dt, prefs["mouse_speed"], prefs["mouse_flat"], 0.6, 1.2, 3.5)
            home_motion(dx * f, dy * f, now)
    if d.wheel != [0, 0]:
        wx, wy = d.wheel
        d.wheel = [0, 0]
        if grabbed:
            sign = -1 if prefs["mouse_natural"] else 1
            out("d %d %d" % (sign * wx, sign * -wy))


def read_dev(d, now):
    try:
        data = os.read(d.fd, EVSZ * 64)
    except BlockingIOError:
        return
    except OSError as e:
        if e.errno in (errno.ENODEV, errno.EIO):
            drop_dev(d)
        return
    for i in range(0, len(data) - EVSZ + 1, EVSZ):
        _s, _u, t, c, v = struct.unpack_from(FMT, data, i)
        if t == EV_SYN:
            if c == SYN_DROPPED:
                d.rx = d.ry = 0
                if d.pad:
                    d.lx = d.ly = None
            elif c == SYN_REPORT:
                if d.pad:
                    pad_frame(d, now)
                if d.mouse:
                    mouse_frame(d, now)
        elif t == EV_KEY:
            on_key(d, c, v, now)
        elif t == EV_REL and d.mouse:
            if c == REL_X:
                d.rx += v
            elif c == REL_Y:
                d.ry += v
            elif c == REL_WHEEL_HI_RES:
                d.wheel[1] += v
            elif c == REL_WHEEL and not d.hires_v:
                d.wheel[1] += v * 120
            elif c == REL_HWHEEL_HI_RES:
                d.wheel[0] += v
            elif c == REL_HWHEEL and not d.hires_h:
                d.wheel[0] += v * 120
        elif t == EV_ABS and d.pad:
            if c == ABS_X:
                d.x = v
            elif c == ABS_Y:
                d.y = v


def drop_dev(d):
    devs.pop(d.fd, None)
    try:
        os.close(d.fd)
    except OSError:
        pass


def rescan(known):
    """New input devices (a Bluetooth mouse woke up): take them in."""
    now_nodes = set(glob.glob("/dev/input/event*"))
    if now_nodes <= known:
        return now_nodes
    if opener:
        # only the opener may open devices: start over through it, keeping the pointer where it is
        cleanup()
        env = dict(os.environ, MESHDROP_EVDEV_POS="%.1f,%.1f" % (pos[0], pos[1]))
        os.execve(opener, [opener, os.path.abspath(sys.argv[0])], env)
    for p in sorted(now_nodes - known):
        try:
            add_device(os.open(p, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC), p)
        except OSError:
            pass
    return now_nodes


# ---- stdin and the loop ----

inbuf = b""


def on_stdin():
    global inbuf
    try:
        chunk = os.read(0, 4096)
    except OSError:
        chunk = b""
    if not chunk:
        cleanup()
        os._exit(0)
    inbuf += chunk
    while b"\n" in inbuf:
        line, inbuf = inbuf.split(b"\n", 1)
        a = line.decode(errors="replace").split()
        if not a:
            continue
        if a[0] == "q":
            cleanup()
            os._exit(0)
        if a[0] == "go":
            if len(a) > 1 and a[1] in SIDES and not grabbed:
                activate(a[1])
        elif a[0] == "edges":
            mode["always"] = len(a) > 1 and a[1] == "always"
        elif a[0] == "hotkey":
            global chords
            spec = a[1] if len(a) > 1 else ""
            if spec == "ctrl2":
                mode["hotkey"], chords = "ctrl2", None
            else:
                spec = PRESETS.get(spec, spec[6:] if spec.startswith("combo:") else "")
                if parse_combo(spec):
                    mode["hotkey"], chords = "chord", parse_combo(spec)
        elif a[0] == "record":
            if not grabbed:
                record.update(on=True, keys=set(), down=set())
        elif a[0] == "barriers":
            sides.clear()
            sides.update(s for s in (a[1].split(",") if len(a) > 1 else []) if s in SIDES)
        elif a[0] == "release":
            if len(a) >= 3:
                release(float(a[1]), float(a[2]))
            else:
                release(None, None)


def main():
    open_devices()
    if not any(d.mouse or d.pad for d in devs.values()):
        fail("no mouse or touchpad can be read (input access is not set up)")
    open_uinput()
    read_prefs()
    watch_changes()
    set_zones(read_zones())
    start = os.environ.get("MESHDROP_EVDEV_POS", "")
    try:
        x, y = (float(v) for v in start.split(","))
    except ValueError:
        z = zones[0]
        x, y = z[2] + z[0] / 2, z[3] + z[1] / 2
    warp(x, y)
    out("r")
    global zones_dirty
    zones_dirty = False
    known = set(glob.glob("/dev/input/event*"))
    checked = time.monotonic()
    while True:
        r, _, _ = select.select([0] + list(devs), [], [], 0.1 if locate["tap_at"] else 0.5)
        now = time.monotonic()
        for fd in r:
            if fd == 0:
                on_stdin()
            elif fd in devs:
                read_dev(devs[fd], now)
        flush_motion()
        if locate["tap_at"] and now >= locate["tap_at"]:
            locate["tap_at"] = 0.0
            tap_ctrl()
        if 0 < mode["armed_until"] <= now:
            set_armed(False)
        if grabbed:
            continue
        if locate["until"] and now > locate["until"]:
            locate["until"] = 0.0
            restore_locate()
        if now - checked > 2.0:
            checked = now
            pump_glib()
            known = rescan(known)
            if zones_dirty:
                zones_dirty = False
                z = read_zones()
                if z and z != zones:
                    set_zones(z)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        cleanup()
