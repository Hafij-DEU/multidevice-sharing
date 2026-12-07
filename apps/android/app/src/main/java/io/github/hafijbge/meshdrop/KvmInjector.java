package io.github.hafijbge.meshdrop;

import android.os.SystemClock;
import android.view.InputDevice;
import android.view.InputEvent;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.MotionEvent;
import io.github.hafijbge.meshdrop.engine.kvm.KvmKeys;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.lang.reflect.Method;

/**
 * "Wireless debugging" mode: the PC starts this class as the shell user over adb
 *   adb shell CLASSPATH=<this APK> app_process / io.github.hafijbge.meshdrop.KvmInjector
 * and writes one command per line on its stdin. The shell user may inject input, so this is a real
 * mouse and keyboard to Android: hover, right click, live drags, the wheel and every key, in every
 * app (the same way scrcpy works; this is our own small version).
 *   m X Y            pointer at X, Y (pixels of the screen as turned now)
 *   b B D X Y        button B (1 left, 2 middle, 3 right) down (D=1) or up (D=0) at X, Y
 *   w DX DY X Y      wheel steps (DY > 0: content moves up, as on the PC)
 *   k CODE D MODS    evdev key CODE down or up with the lane's modifier bits
 *   q                quit
 * Prints "ready" once it can inject, then nothing unless something fails.
 */
public final class KvmInjector {
    private static final int INJECT_ASYNC = 0;

    private final Object im;
    private final Method inject;
    private int buttons;
    private long downTime;
    private float x, y;

    private KvmInjector() throws ReflectiveOperationException {
        Object m;
        Class<?> cls;
        try {
            cls = Class.forName("android.hardware.input.InputManagerGlobal"); // Android 14+
            m = cls.getMethod("getInstance").invoke(null);
        } catch (ReflectiveOperationException e) {
            cls = Class.forName("android.hardware.input.InputManager");
            m = cls.getMethod("getInstance").invoke(null);
        }
        im = m;
        inject = cls.getMethod("injectInputEvent", InputEvent.class, int.class);
    }

    public static void main(String[] args) throws Exception {
        KvmInjector k = new KvmInjector();
        System.out.println("ready");
        System.out.flush();
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
        String line;
        while ((line = in.readLine()) != null) {
            if (line.equals("q")) break;
            try {
                k.command(line.trim().split(" "));
            } catch (RuntimeException e) {
                System.out.println("error " + e);
                System.out.flush();
            }
        }
    }

    private void command(String[] a) {
        switch (a[0]) {
            case "m":
                x = Float.parseFloat(a[1]);
                y = Float.parseFloat(a[2]);
                motion(buttons != 0 ? MotionEvent.ACTION_MOVE : MotionEvent.ACTION_HOVER_MOVE, 0, 0, 0);
                break;
            case "b": {
                x = Float.parseFloat(a[3]);
                y = Float.parseFloat(a[4]);
                int b = Integer.parseInt(a[1]);
                int bit = b == 1 ? MotionEvent.BUTTON_PRIMARY : b == 3 ? MotionEvent.BUTTON_SECONDARY : MotionEvent.BUTTON_TERTIARY;
                if ("1".equals(a[2])) {
                    if ((buttons & bit) != 0) break;
                    boolean first = buttons == 0;
                    buttons |= bit;
                    if (first) {
                        downTime = SystemClock.uptimeMillis();
                        motion(MotionEvent.ACTION_DOWN, 0, 0, 0);
                    }
                    motion(MotionEvent.ACTION_BUTTON_PRESS, bit, 0, 0);
                } else {
                    if ((buttons & bit) == 0) break;
                    buttons &= ~bit;
                    motion(MotionEvent.ACTION_BUTTON_RELEASE, bit, 0, 0);
                    if (buttons == 0) motion(MotionEvent.ACTION_UP, 0, 0, 0);
                }
                break;
            }
            case "w":
                x = Float.parseFloat(a[3]);
                y = Float.parseFloat(a[4]);
                motion(MotionEvent.ACTION_SCROLL, 0, Float.parseFloat(a[1]), -Float.parseFloat(a[2]));
                break;
            case "k": {
                int code = KvmKeys.android(Integer.parseInt(a[1]));
                if (code == 0) break;
                long now = SystemClock.uptimeMillis();
                int meta = KvmKeys.meta(Integer.parseInt(a[3]));
                send(new KeyEvent(now, now, "1".equals(a[2]) ? KeyEvent.ACTION_DOWN : KeyEvent.ACTION_UP, code, 0, meta, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, 0, InputDevice.SOURCE_KEYBOARD));
                break;
            }
            default:
                break;
        }
    }

    private void motion(int action, int actionButton, float h, float v) {
        long now = SystemClock.uptimeMillis();
        MotionEvent.PointerProperties[] pp = {new MotionEvent.PointerProperties()};
        pp[0].id = 0;
        pp[0].toolType = MotionEvent.TOOL_TYPE_MOUSE;
        MotionEvent.PointerCoords[] pc = {new MotionEvent.PointerCoords()};
        pc[0].x = x;
        pc[0].y = y;
        pc[0].pressure = buttons != 0 ? 1f : 0f;
        pc[0].size = 1f;
        if (action == MotionEvent.ACTION_SCROLL) {
            pc[0].setAxisValue(MotionEvent.AXIS_HSCROLL, h);
            pc[0].setAxisValue(MotionEvent.AXIS_VSCROLL, v);
        }
        boolean hover = action == MotionEvent.ACTION_HOVER_MOVE || action == MotionEvent.ACTION_SCROLL;
        MotionEvent e = MotionEvent.obtain(hover ? now : downTime, now, action, 1, pp, pc, 0, buttons, 1f, 1f, 0, 0, InputDevice.SOURCE_MOUSE, 0);
        if (actionButton != 0) setActionButton(e, actionButton);
        send(e);
        e.recycle();
    }

    private static void setActionButton(MotionEvent e, int b) {
        try {
            MotionEvent.class.getMethod("setActionButton", int.class).invoke(e, b);
        } catch (ReflectiveOperationException ignored) {
            // older releases infer it
        }
    }

    private void send(InputEvent e) {
        try {
            inject.invoke(im, e, INJECT_ASYNC);
        } catch (ReflectiveOperationException x) {
            throw new RuntimeException(x.getCause() != null ? x.getCause() : x);
        }
    }
}
