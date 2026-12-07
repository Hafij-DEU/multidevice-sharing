package io.github.hafijbge.meshdrop;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;

/**
 * The PC's pointer arrow on this screen while a PC drives the phone. The PC keeps the position and
 * sends it (pixels of the screen as turned now); we draw it in a small window that takes no touches,
 * one pixel off the tip so it never covers the point clicked. With the Accessibility service on, the
 * window is the service's (drawn above the notification shade and Settings); without it, an app
 * overlay when "Display over other apps" is allowed; else no arrow.
 * Moves arrive faster than frames: only the latest position is drawn, once per frame.
 */
final class KvmPointer {
    private static KvmPointer instance;

    static synchronized KvmPointer get(Context c) {
        if (instance == null) instance = new KvmPointer(c.getApplicationContext());
        return instance;
    }

    private static final int SIZE_DP = 22;

    private final Context app;
    private final Handler main = new Handler(Looper.getMainLooper());
    private View view;
    private WindowManager wm;
    private WindowManager.LayoutParams lp;
    private volatile float x = -1, y = -1;
    private volatile boolean show;
    private boolean posted;

    private KvmPointer(Context app) {
        this.app = app;
    }

    /** From any thread: the latest position wins. A negative x or y keeps the last position. */
    void set(float nx, float ny, boolean on) {
        if (nx >= 0 && ny >= 0) {
            x = nx;
            y = ny;
            KvmService s = KvmService.running;
            if (s != null) main.post(() -> s.moved(nx, ny));
        }
        show = on;
        synchronized (this) {
            if (posted) return;
            posted = true;
        }
        main.post(this::draw);
    }

    /** The Accessibility service came or went: the window moves to the other owner. */
    void serviceChanged() {
        main.post(() -> {
            remove();
            draw();
        });
    }

    private void draw() {
        synchronized (this) {
            posted = false;
        }
        if (!show || x < 0) {
            remove();
            return;
        }
        if (view == null && !add()) return;
        lp.x = Math.round(x) + 1;
        lp.y = Math.round(y) + 1;
        try {
            wm.updateViewLayout(view, lp);
        } catch (RuntimeException e) {
            view = null;
        }
    }

    private boolean add() {
        Context owner;
        int type;
        KvmService s = KvmService.running;
        if (s != null) {
            owner = s;
            type = WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY;
        } else if (Settings.canDrawOverlays(app)) {
            owner = app;
            type = WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY;
        } else return false;
        int px = Math.round(SIZE_DP * app.getResources().getDisplayMetrics().density);
        lp = new WindowManager.LayoutParams(px, px, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        if (android.os.Build.VERSION.SDK_INT >= 28) lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        wm = (WindowManager) owner.getSystemService(Context.WINDOW_SERVICE);
        view = new Arrow(owner);
        try {
            wm.addView(view, lp);
            return true;
        } catch (RuntimeException e) {
            view = null;
            return false;
        }
    }

    private void remove() {
        if (view == null) return;
        try {
            wm.removeView(view);
        } catch (RuntimeException ignored) {
            // gone with its service
        }
        view = null;
    }

    /** A classic arrow: white with a dark edge, readable on any background. */
    private static final class Arrow extends View {
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint edge = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();

        Arrow(Context c) {
            super(c);
            fill.setColor(Color.WHITE);
            edge.setColor(0xff202020);
            edge.setStyle(Paint.Style.STROKE);
            edge.setStrokeJoin(Paint.Join.ROUND);
        }

        @Override
        protected void onSizeChanged(int w, int h, int ow, int oh) {
            float u = w / 22f;
            edge.setStrokeWidth(1.6f * u);
            path.reset();
            path.moveTo(1 * u, 1 * u);
            path.lineTo(1 * u, 18 * u);
            path.lineTo(5.5f * u, 14 * u);
            path.lineTo(9 * u, 21 * u);
            path.lineTo(12 * u, 19.5f * u);
            path.lineTo(8.5f * u, 13 * u);
            path.lineTo(14.5f * u, 13 * u);
            path.close();
        }

        @Override
        protected void onDraw(Canvas c) {
            c.drawPath(path, fill);
            c.drawPath(path, edge);
        }
    }
}
