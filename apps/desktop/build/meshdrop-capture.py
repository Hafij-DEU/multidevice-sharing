#!/usr/bin/env python3
# MeshDrop shared keyboard and mouse (KVM) on GNOME Wayland: captures this PC's mouse, touchpad and
# keyboard through the XDG InputCapture portal and libei (receiver), so the pointer can leave the
# screen edge onto a phone. No `input` group and no root: GNOME asks once per start.
#
# The portal puts pointer barriers on the edges we name; pushing the pointer through one "activates"
# the capture: from then on GNOME hides its pointer and sends every input event to us (libei) until
# we release it. Lines on stdout (small and plain, there may be a thousand a second):
#   r                         ready (session enabled)
#   z W H X Y;W H X Y...      the screen zones (logical pixels)
#   a ID X Y                  captured at barrier ID, pointer at X Y
#   x                         capture ended (released by us or by GNOME)
#   m DX DY                   pointer motion (accelerated, logical pixels; one line per frame)
#   b CODE 1|0                button (evdev: 272 left, 273 right, 274 middle...)
#   s DX DY                   smooth scroll (touchpad, logical pixels)
#   d DX DY                   wheel detents (120 per notch)
#   k CODE 1|0                key (evdev code)
#   e MESSAGE                 error (the helper then exits)
# Lines on stdin:
#   barriers SIDE[,SIDE...]   left / right / top / bottom of the whole desktop (ids 1 2 3 4)
#   release X Y               give the pointer back at X Y
#   q                         quit
# Emergency: Ctrl+Alt+Esc while captured releases at once, whatever the app does.
import ctypes
import os
import sys
import threading

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib  # noqa: E402

BUS = "org.freedesktop.portal.Desktop"
PATH = "/org/freedesktop/portal/desktop"
IFACE = "org.freedesktop.portal.InputCapture"
CAP_KEYBOARD, CAP_POINTER = 1, 2
SIDES = {"left": 1, "right": 2, "top": 3, "bottom": 4}

bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
loop = GLib.MainLoop()
state = {"session": None, "zones": [], "zone_set": 0, "activation": None, "active": False, "sides": []}
counter = [0]
wlock = threading.Lock()


def out(line):
    with wlock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def fail(msg):
    out("e " + msg.replace("\n", " "))
    os._exit(1)


def request(method, sig, args, on_done):
    """Calls a portal method that answers with a Request; on_done(results) on success."""
    counter[0] += 1
    token = "meshdropkvm%d_%d" % (os.getpid(), counter[0])
    sender = bus.get_unique_name()[1:].replace(".", "_")
    req_path = "/org/freedesktop/portal/desktop/request/%s/%s" % (sender, token)

    def on_response(_c, _s, _p, _i, _sig, params):
        bus.signal_unsubscribe(sub[0])
        code, results = params.unpack()
        if code != 0:
            fail("input capture was declined" if code == 1 else "the portal refused (%d)" % code)
        on_done(results)

    sub = [bus.signal_subscribe(BUS, "org.freedesktop.portal.Request", "Response", req_path, None, Gio.DBusSignalFlags.NO_MATCH_RULE, on_response)]
    # the options dict is the first argument written as a{sv} in sig: our handle_token goes in it
    params = list(args)
    pos = _dict_pos(sig)
    opts = dict(params[pos])
    opts["handle_token"] = GLib.Variant("s", token)
    if method == "CreateSession":
        opts["session_handle_token"] = GLib.Variant("s", token + "s")
    params[pos] = opts
    try:
        bus.call_sync(BUS, PATH, IFACE, method, GLib.Variant(sig, tuple(params)), None, Gio.DBusCallFlags.NONE, -1, None)
    except GLib.Error as e:
        fail("portal: %s" % e.message)


def _dict_pos(sig):
    """The index of the first a{sv} argument in a D-Bus tuple signature like (oa{sv}aa{sv}u)."""
    s = sig[1:-1]
    n = 0
    i = 0
    while i < len(s):
        if s.startswith("a{sv}", i):
            return n
        if s.startswith("aa{sv}", i):
            i += 6
        elif s[i] == "(":
            depth = 1
            i += 1
            while depth:
                depth += {"(": 1, ")": -1}.get(s[i], 0)
                i += 1
        elif s[i] == "a":
            i += 1
            continue
        else:
            i += 1
        n += 1
    raise ValueError(sig)


def call(method, sig, args, fds=False):
    v = GLib.Variant(sig, tuple(args))
    if fds:
        res, fdl = bus.call_with_unix_fd_list_sync(BUS, PATH, IFACE, method, v, None, Gio.DBusCallFlags.NONE, -1, None, None)
        return res, fdl
    return bus.call_sync(BUS, PATH, IFACE, method, v, None, Gio.DBusCallFlags.NONE, -1, None)


# ---- libei (receiver) through ctypes ----

ei_lib = ctypes.CDLL("libei.so.1")
P = ctypes.c_void_p


def fn(name, res, *args):
    f = getattr(ei_lib, name)
    f.restype = res
    f.argtypes = list(args)
    return f


ei_new_receiver = fn("ei_new_receiver", P, P)
ei_configure_name = fn("ei_configure_name", None, P, ctypes.c_char_p)
ei_setup_backend_fd = fn("ei_setup_backend_fd", ctypes.c_int, P, ctypes.c_int)
ei_get_fd = fn("ei_get_fd", ctypes.c_int, P)
ei_dispatch = fn("ei_dispatch", None, P)
ei_get_event = fn("ei_get_event", P, P)
ei_event_unref = fn("ei_event_unref", P, P)
ei_event_get_type = fn("ei_event_get_type", ctypes.c_int, P)
ei_event_get_seat = fn("ei_event_get_seat", P, P)
ei_seat_bind_capabilities = ei_lib.ei_seat_bind_capabilities  # variadic, 0-terminated
ei_seat_bind_capabilities.restype = None
ei_event_pointer_get_dx = fn("ei_event_pointer_get_dx", ctypes.c_double, P)
ei_event_pointer_get_dy = fn("ei_event_pointer_get_dy", ctypes.c_double, P)
ei_event_button_get_button = fn("ei_event_button_get_button", ctypes.c_uint32, P)
ei_event_button_get_is_press = fn("ei_event_button_get_is_press", ctypes.c_bool, P)
ei_event_scroll_get_dx = fn("ei_event_scroll_get_dx", ctypes.c_double, P)
ei_event_scroll_get_dy = fn("ei_event_scroll_get_dy", ctypes.c_double, P)
ei_event_scroll_get_discrete_dx = fn("ei_event_scroll_get_discrete_dx", ctypes.c_int32, P)
ei_event_scroll_get_discrete_dy = fn("ei_event_scroll_get_discrete_dy", ctypes.c_int32, P)
ei_event_keyboard_get_key = fn("ei_event_keyboard_get_key", ctypes.c_uint32, P)
ei_event_keyboard_get_key_is_press = fn("ei_event_keyboard_get_key_is_press", ctypes.c_bool, P)

EV_CONNECT, EV_DISCONNECT, EV_SEAT_ADDED = 1, 2, 3
EV_FRAME, EV_MOTION, EV_BUTTON = 100, 300, 500
EV_SCROLL, EV_DISCRETE, EV_KEY = 600, 603, 700
DEV_CAP_POINTER, DEV_CAP_KEYBOARD, DEV_CAP_SCROLL, DEV_CAP_BUTTON = 1 << 0, 1 << 2, 1 << 4, 1 << 5

KEY_ESC, KEY_LCTRL, KEY_RCTRL, KEY_LALT, KEY_RALT = 1, 29, 97, 56, 100
held = set()
acc = [0.0, 0.0]
ei = None


def on_ei(_fd, _cond):
    ei_dispatch(ei)
    while True:
        ev = ei_get_event(ei)
        if not ev:
            break
        t = ei_event_get_type(ev)
        if t == EV_MOTION:
            acc[0] += ei_event_pointer_get_dx(ev)
            acc[1] += ei_event_pointer_get_dy(ev)
        elif t == EV_FRAME:
            if acc[0] or acc[1]:
                out("m %.2f %.2f" % (acc[0], acc[1]))
                acc[0] = acc[1] = 0.0
        elif t == EV_BUTTON:
            out("b %d %d" % (ei_event_button_get_button(ev), 1 if ei_event_button_get_is_press(ev) else 0))
        elif t == EV_SCROLL:
            out("s %.2f %.2f" % (ei_event_scroll_get_dx(ev), ei_event_scroll_get_dy(ev)))
        elif t == EV_DISCRETE:
            out("d %d %d" % (ei_event_scroll_get_discrete_dx(ev), ei_event_scroll_get_discrete_dy(ev)))
        elif t == EV_KEY:
            code = ei_event_keyboard_get_key(ev)
            press = ei_event_keyboard_get_key_is_press(ev)
            if press:
                held.add(code)
            else:
                held.discard(code)
            if press and code == KEY_ESC and held & {KEY_LCTRL, KEY_RCTRL} and held & {KEY_LALT, KEY_RALT}:
                held.clear()
                release(None, None)
            else:
                out("k %d %d" % (code, 1 if press else 0))
        elif t == EV_SEAT_ADDED:
            ei_seat_bind_capabilities(P(ei_event_get_seat(ev)), ctypes.c_int(DEV_CAP_POINTER), ctypes.c_int(DEV_CAP_KEYBOARD), ctypes.c_int(DEV_CAP_SCROLL), ctypes.c_int(DEV_CAP_BUTTON), ctypes.c_int(0))
        elif t == EV_DISCONNECT:
            fail("input capture ended (libei disconnected)")
        ei_event_unref(ev)
    return True


# ---- portal flow ----


def release(x, y):
    s = state["session"]
    if not s or not state["active"]:
        return
    opts = {}
    if state["activation"] is not None:
        opts["activation_id"] = GLib.Variant("u", state["activation"])
    if x is not None:
        opts["cursor_position"] = GLib.Variant("(dd)", (float(x), float(y)))
    state["active"] = False
    try:
        call("Release", "(oa{sv})", [s, opts])
    except GLib.Error as e:
        out("e release: %s" % e.message)
    out("x")


def barriers():
    """Barriers on the outer edges of the whole desktop for the sides asked for."""
    zones = state["zones"]
    if not zones or not state["session"]:
        return
    left = min(z[2] for z in zones)
    top = min(z[3] for z in zones)
    right = max(z[2] + z[0] for z in zones)
    bottom = max(z[3] + z[1] for z in zones)
    bs = []
    for side in state["sides"]:
        bid = SIDES[side]
        if side in ("left", "right"):
            edge = left if side == "left" else right
            # a vertical barrier only along zones that touch that edge
            ys = [(z[3], z[3] + z[1]) for z in zones if (z[2] if side == "left" else z[2] + z[0]) == edge]
            y1, y2 = min(a for a, _ in ys), max(b for _, b in ys)
            pos = (edge, y1, edge, y2 - 1)
        else:
            edge = top if side == "top" else bottom
            xs = [(z[2], z[2] + z[0]) for z in zones if (z[3] if side == "top" else z[3] + z[1]) == edge]
            x1, x2 = min(a for a, _ in xs), max(b for _, b in xs)
            pos = (x1, edge, x2 - 1, edge)
        bs.append({"barrier_id": GLib.Variant("u", bid), "position": GLib.Variant("(iiii)", pos)})

    def done(results):
        failed = list(results.get("failed_barriers", []))
        if failed:
            out("e some screen edges cannot hold a barrier: %s" % failed)

    request("SetPointerBarriers", "(oa{sv}aa{sv}u)", [state["session"], {}, bs, state["zone_set"]], done)


def get_zones(then):
    def done(results):
        state["zones"] = [tuple(z) for z in results.get("zones", [])]
        state["zone_set"] = results.get("zone_set", 0)
        out("z " + ";".join("%d %d %d %d" % z for z in state["zones"]))
        then()

    request("GetZones", "(oa{sv})", [state["session"], {}], done)


def on_signal(_c, _s, _p, _i, name, params):
    args = params.unpack()
    if args[0] != state["session"]:
        return
    opts = args[1]
    if name == "Activated":
        state["active"] = True
        state["activation"] = opts.get("activation_id")
        held.clear()
        x, y = opts.get("cursor_position", (0.0, 0.0))
        out("a %d %.1f %.1f" % (opts.get("barrier_id", 0), x, y))
    elif name == "Deactivated":
        if state["active"]:
            state["active"] = False
            out("x")
    elif name == "ZonesChanged":
        get_zones(barriers)
    elif name == "Disabled":
        fail("input capture was turned off")


def started(results):
    global ei
    state["session"] = results.get("session_handle")
    if not state["session"]:
        fail("no input capture session")
    for sig in ("Activated", "Deactivated", "ZonesChanged", "Disabled"):
        bus.signal_subscribe(BUS, IFACE, sig, PATH, None, Gio.DBusSignalFlags.NONE, on_signal)

    def after_zones():
        res, fdl = call("ConnectToEIS", "(oa{sv})", [state["session"], {}], fds=True)
        fd = fdl.get(res.unpack()[0])
        ei = ei_new_receiver(None)
        ei_configure_name(ei, b"MeshDrop")
        if ei_setup_backend_fd(ei, fd) != 0:
            fail("libei could not connect")
        GLib.io_add_watch(GLib.IOChannel.unix_new(ei_get_fd(ei)), GLib.PRIORITY_HIGH, GLib.IO_IN, on_ei)
        barriers()
        call("Enable", "(oa{sv})", [state["session"], {}])
        out("r")

    get_zones(after_zones)


def stdin_thread():
    for line in sys.stdin:
        a = line.split()
        if not a:
            continue
        if a[0] == "q":
            break
        if a[0] == "barriers":
            sides = [s for s in (a[1].split(",") if len(a) > 1 else []) if s in SIDES]
            GLib.idle_add(lambda s=sides: (state.__setitem__("sides", s), barriers()) and False)
        elif a[0] == "release":
            x, y = (float(a[1]), float(a[2])) if len(a) >= 3 else (None, None)
            GLib.idle_add(lambda: release(x, y) and False)
    GLib.idle_add(loop.quit)


def main():
    try:
        v = bus.call_sync(BUS, PATH, "org.freedesktop.DBus.Properties", "Get", GLib.Variant("(ss)", (IFACE, "SupportedCapabilities")), None, Gio.DBusCallFlags.NONE, -1, None)
        if not (v.unpack()[0] & CAP_POINTER):
            fail("this desktop cannot share its pointer (InputCapture)")
    except GLib.Error:
        fail("this desktop has no InputCapture portal (GNOME 45 or newer needed)")
    request("CreateSession", "(sa{sv})", ["", {"capabilities": GLib.Variant("u", CAP_KEYBOARD | CAP_POINTER)}], started)
    threading.Thread(target=stdin_thread, daemon=True).start()
    loop.run()
    if state["active"]:
        release(None, None)
    os._exit(0)


if __name__ == "__main__":
    main()
