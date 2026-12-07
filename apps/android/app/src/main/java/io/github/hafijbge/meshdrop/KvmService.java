package io.github.hafijbge.meshdrop;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Context;
import android.graphics.Path;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import io.github.hafijbge.meshdrop.engine.kvm.KvmKeys;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * A PC's mouse and keyboard on this phone without wireless debugging ("Normal" mode): the PC sends
 * the pointer and numbered events over the input lane and this Accessibility service applies them.
 * After TwinDesk's InputService (GPL-3.0, github.com/inukaasith/twindesk), in Java:
 *   a click is a tap, a long press a long press, a drag a swipe along its path (replayed when the
 *   button comes up: Accessibility cannot hold a touch open across messages); the wheel is a short
 *   swipe; right click is Back, middle click Home; typing goes into the focused text field, through
 *   the service's own input method on Android 13+ (commitText / sendKeyEvent), else by editing the
 *   field's text. The pointer arrow is drawn by {@link KvmPointer} in this service's overlay.
 */
public final class KvmService extends AccessibilityService {
    static volatile KvmService running;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final KeyCharacterMap chars = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD);

    // the left button's drag, recorded from the pointer moves while it is down
    private boolean leftDown;
    private long downAt;
    private final List<float[]> path = new ArrayList<>();
    // wheel steps added up for a moment, then one swipe
    private float wheelX, wheelY, wheelDy, wheelDx;
    private boolean wheelPending;

    private static final float TAP_SLOP_PX = 16;
    private static final long LONG_PRESS_MS = 450;
    private static final long WHEEL_GATHER_MS = 50;
    private static final float WHEEL_PX_PER_STEP = 120;

    @Override
    protected void onServiceConnected() {
        running = this;
        KvmPointer.get(this).serviceChanged();
        screenChanged();
    }

    @Override
    public boolean onUnbind(android.content.Intent intent) {
        if (running == this) running = null;
        KvmPointer.get(this).serviceChanged();
        screenChanged();
        return super.onUnbind(intent);
    }

    @Override
    public void onDestroy() {
        if (running == this) running = null;
        super.onDestroy();
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {}

    @Override
    public void onInterrupt() {}

    private void screenChanged() {
        try {
            io.github.hafijbge.meshdrop.engine.app.AppController c = ((MeshApp) getApplication()).core().controller;
            c.kvmScreenChanged();
            c.refresh();
        } catch (RuntimeException ignored) {
            // the core is not up yet
        }
    }

    /** The pointer moved (pixels): adds to a drag in progress. */
    void moved(float x, float y) {
        if (leftDown && path.size() < 400) path.add(new float[] {x, y});
    }

    /** One event from the PC (lane.ts KvmEvent), on the main thread. */
    void apply(Map<String, Object> e) {
        String t = String.valueOf(e.get("t"));
        switch (t) {
            case "btn":
                button(num(e.get("b")), Boolean.TRUE.equals(e.get("d")), fnum(e.get("x")), fnum(e.get("y")));
                break;
            case "wheel":
                wheel(fnum(e.get("dx")), fnum(e.get("dy")), fnum(e.get("x")), fnum(e.get("y")));
                break;
            case "key":
                key(num(e.get("k")), Boolean.TRUE.equals(e.get("d")), num(e.get("m")));
                break;
            default:
                break;
        }
    }

    private void button(int b, boolean down, float x, float y) {
        if (b == 3) {
            if (down) performGlobalAction(GLOBAL_ACTION_BACK);
            return;
        }
        if (b == 2) {
            if (down) performGlobalAction(GLOBAL_ACTION_HOME);
            return;
        }
        if (b != 1) return;
        if (down) {
            leftDown = true;
            downAt = SystemClock.uptimeMillis();
            path.clear();
            path.add(new float[] {x, y});
            return;
        }
        if (!leftDown) return;
        leftDown = false;
        path.add(new float[] {x, y});
        long held = SystemClock.uptimeMillis() - downAt;
        float[] first = path.get(0);
        float far = 0;
        for (float[] p : path) far = Math.max(far, (float) Math.hypot(p[0] - first[0], p[1] - first[1]));
        Path g = new Path();
        g.moveTo(Math.max(0, first[0]), Math.max(0, first[1]));
        long dur;
        if (far < TAP_SLOP_PX) {
            dur = held >= LONG_PRESS_MS ? Math.min(held, 3000) : 40;
        } else {
            for (int i = 1; i < path.size(); i++) g.lineTo(Math.max(0, path.get(i)[0]), Math.max(0, path.get(i)[1]));
            dur = Math.max(80, Math.min(held, 2500));
        }
        dispatch(g, dur);
    }

    private void wheel(float dx, float dy, float x, float y) {
        wheelX = x;
        wheelY = y;
        wheelDx += dx;
        wheelDy += dy;
        if (wheelPending) return;
        wheelPending = true;
        main.postDelayed(() -> {
            wheelPending = false;
            float sx = -wheelDx * WHEEL_PX_PER_STEP, sy = -wheelDy * WHEEL_PX_PER_STEP;
            wheelDx = 0;
            wheelDy = 0;
            if (sx == 0 && sy == 0) return;
            Path g = new Path();
            g.moveTo(Math.max(0, wheelX), Math.max(0, wheelY));
            g.lineTo(Math.max(0, wheelX + sx), Math.max(0, wheelY + sy));
            dispatch(g, 120);
        }, WHEEL_GATHER_MS);
    }

    private void dispatch(Path g, long ms) {
        try {
            dispatchGesture(new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(g, 0, Math.max(1, ms))).build(), null, null);
        } catch (RuntimeException ignored) {
            // off screen or the service went away
        }
    }

    private void key(int evdev, boolean down, int mods) {
        int code = KvmKeys.android(evdev);
        if (code == 0 || KvmKeys.isModifier(evdev)) return;
        // system keys act on press only
        if (code == KvmKeys.KEYCODE_ESCAPE || code == KvmKeys.KEYCODE_BACK) {
            if (down) performGlobalAction(GLOBAL_ACTION_BACK);
            return;
        }
        if (code == KvmKeys.KEYCODE_HOME || evdev == 125 || evdev == 126) {
            if (down) performGlobalAction(GLOBAL_ACTION_HOME);
            return;
        }
        if (code == KvmKeys.KEYCODE_VOLUME_UP || code == KvmKeys.KEYCODE_VOLUME_DOWN || code == KvmKeys.KEYCODE_VOLUME_MUTE) {
            if (down) volume(code);
            return;
        }
        if (code == KvmKeys.KEYCODE_MEDIA_PLAY_PAUSE || code == KvmKeys.KEYCODE_MEDIA_NEXT || code == KvmKeys.KEYCODE_MEDIA_PREVIOUS) {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            am.dispatchMediaKeyEvent(new KeyEvent(down ? KeyEvent.ACTION_DOWN : KeyEvent.ACTION_UP, code));
            return;
        }
        if (Build.VERSION.SDK_INT >= 33 && imeKey(code, down, KvmKeys.meta(mods))) return;
        if (down) fieldKey(code, KvmKeys.meta(mods), mods);
    }

    private void volume(int code) {
        AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        int dir = code == KvmKeys.KEYCODE_VOLUME_UP ? AudioManager.ADJUST_RAISE : code == KvmKeys.KEYCODE_VOLUME_DOWN ? AudioManager.ADJUST_LOWER : AudioManager.ADJUST_TOGGLE_MUTE;
        am.adjustSuggestedStreamVolume(dir, AudioManager.USE_DEFAULT_STREAM_TYPE, AudioManager.FLAG_SHOW_UI);
    }

    /** Android 13+: the service's input method types into the focused editor like a hardware keyboard. */
    @android.annotation.TargetApi(33)
    private boolean imeKey(int code, boolean down, int meta) {
        android.accessibilityservice.InputMethod im = getInputMethod();
        if (im == null) return false;
        android.accessibilityservice.InputMethod.AccessibilityInputConnection ic = im.getCurrentInputConnection();
        if (ic == null) return false;
        long now = SystemClock.uptimeMillis();
        int uni = chars.get(code, meta);
        boolean ctrl = (meta & KeyEvent.META_CTRL_ON) != 0;
        if (uni != 0 && !ctrl && (uni & KeyCharacterMap.COMBINING_ACCENT) == 0) {
            if (down) ic.commitText(String.valueOf((char) uni), 1, null);
            return true;
        }
        ic.sendKeyEvent(new KeyEvent(now, now, down ? KeyEvent.ACTION_DOWN : KeyEvent.ACTION_UP, code, 0, meta, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, KeyEvent.FLAG_SOFT_KEYBOARD | KeyEvent.FLAG_KEEP_TOUCH_MODE));
        return true;
    }

    /** Older Android: edit the focused field's text (characters, Backspace, Delete, Enter, Ctrl+A/C/X/V, arrows). */
    private void fieldKey(int code, int meta, int mods) {
        AccessibilityNodeInfo n = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (n == null || !n.isEditable()) return;
        CharSequence cur = n.getText();
        String text = cur == null || n.isShowingHintText() ? "" : cur.toString();
        int s = Math.max(0, Math.min(n.getTextSelectionStart(), text.length()));
        int e = Math.max(s, Math.min(n.getTextSelectionEnd(), text.length()));
        if (n.getTextSelectionStart() < 0) s = e = text.length();
        if ((mods & KvmKeys.MOD_CTRL) != 0) {
            if (code == KeyEvent.KEYCODE_A) select(n, 0, text.length());
            else if (code == KeyEvent.KEYCODE_C) n.performAction(AccessibilityNodeInfo.ACTION_COPY);
            else if (code == KeyEvent.KEYCODE_X) n.performAction(AccessibilityNodeInfo.ACTION_CUT);
            else if (code == KeyEvent.KEYCODE_V) n.performAction(AccessibilityNodeInfo.ACTION_PASTE);
            return;
        }
        switch (code) {
            case KeyEvent.KEYCODE_DEL:
                if (s == e && s > 0) s--;
                setText(n, text.substring(0, s) + text.substring(e), s);
                return;
            case KeyEvent.KEYCODE_FORWARD_DEL:
                if (s == e && e < text.length()) e++;
                setText(n, text.substring(0, s) + text.substring(e), s);
                return;
            case KeyEvent.KEYCODE_DPAD_LEFT:
                select(n, Math.max(0, s - 1), Math.max(0, s - 1));
                return;
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                select(n, Math.min(text.length(), e + 1), Math.min(text.length(), e + 1));
                return;
            case KeyEvent.KEYCODE_MOVE_HOME:
                select(n, 0, 0);
                return;
            case KeyEvent.KEYCODE_MOVE_END:
                select(n, text.length(), text.length());
                return;
            case KeyEvent.KEYCODE_ENTER:
                if (Build.VERSION.SDK_INT >= 30 && !n.isMultiLine()) {
                    n.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId());
                    return;
                }
                break;
            default:
                break;
        }
        int uni = code == KeyEvent.KEYCODE_ENTER ? '\n' : chars.get(code, meta);
        if (uni == 0 || (uni & KeyCharacterMap.COMBINING_ACCENT) != 0) return;
        setText(n, text.substring(0, s) + (char) uni + text.substring(e), s + 1);
    }

    private static void setText(AccessibilityNodeInfo n, String text, int caret) {
        Bundle b = new Bundle();
        b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
        n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b);
        select(n, caret, caret);
    }

    private static void select(AccessibilityNodeInfo n, int s, int e) {
        Bundle b = new Bundle();
        b.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, s);
        b.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, e);
        n.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, b);
    }

    private static int num(Object o) {
        return o instanceof Number ? ((Number) o).intValue() : 0;
    }

    private static float fnum(Object o) {
        return o instanceof Number ? ((Number) o).floatValue() : 0f;
    }
}
