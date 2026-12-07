package io.github.hafijbge.meshdrop;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import io.github.hafijbge.meshdrop.engine.app.Tr;
import java.util.concurrent.ConcurrentLinkedQueue;

/**
 * An invisible screen that brings MeshDrop to the front for a moment, so another device can turn on this
 * phone's camera, microphone or sound: Android starts those only while the app is on screen. It asks for a
 * missing permission first, runs what waits, then closes. When Android does not let MeshDrop come to the
 * front by itself (no "Display over other apps" and no Remote control service), a notification offers it.
 */
public final class FrontActivity extends Activity {
    /** The FrontActivity on screen now, or null. */
    static volatile FrontActivity shown;

    private static final String CHANNEL = "front";
    private static final int NOTE = 4711;
    private static final long STALE_MS = 120_000;
    /** {kind, job, queued at} */
    private static final ConcurrentLinkedQueue<Object[]> TODO = new ConcurrentLinkedQueue<>();

    private boolean busy;
    private Object[] asking;

    /** Runs `job` once MeshDrop is on screen and `kind` is allowed. */
    static void start(Context ctx, String kind, String title, Runnable job) {
        if (MainActivity.resumed && granted(ctx, kind)) {
            thread(job);
            return;
        }
        TODO.offer(new Object[] {kind, job, System.currentTimeMillis()});
        FrontActivity a = shown;
        if (a != null) {
            a.runOnUiThread(a::next);
            return;
        }
        Intent i = new Intent(ctx, FrontActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        boolean may = android.provider.Settings.canDrawOverlays(ctx) || KvmService.running != null;
        if (may) {
            try {
                ctx.startActivity(i);
            } catch (RuntimeException ignored) {
                // not allowed now: the notification below
            }
        }
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            if (shown == null && !TODO.isEmpty()) offer(ctx, title, i);
        }, may ? 1500 : 0);
    }

    private static void thread(Runnable job) {
        Thread t = new Thread(job, "in-front");
        t.setDaemon(true);
        t.start();
    }

    private static String perm(String kind) {
        if (kind.equals("camera")) return Manifest.permission.CAMERA;
        if (kind.equals("mic") || kind.equals("sound")) return Manifest.permission.RECORD_AUDIO;
        return null;
    }

    private static boolean granted(Context ctx, String kind) {
        String p = perm(kind);
        return p == null || ctx.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
    }

    private static void offer(Context ctx, String title, Intent open) {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, Tr.t("Requests from your devices"), NotificationManager.IMPORTANCE_HIGH));
        }
        PendingIntent pi = PendingIntent.getActivity(ctx, NOTE, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_notify)
                .setContentTitle(title)
                .setContentText(Tr.t("Tap to allow it."))
                .setContentIntent(pi)
                .setAutoCancel(true)
                .build();
        try {
            nm.notify(NOTE, n);
        } catch (SecurityException ignored) {
            // notifications not allowed
        }
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setShowWhenLocked(true);
        getSystemService(NotificationManager.class).cancel(NOTE);
    }

    @Override
    protected void onStart() {
        super.onStart();
        shown = this;
        next();
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (shown == this) shown = null;
    }

    /** Runs the next waiting job, or closes when none is left. */
    private void next() {
        if (busy) return;
        Object[] t;
        do {
            t = TODO.poll();
        } while (t != null && System.currentTimeMillis() - (Long) t[2] > STALE_MS);
        if (t == null) {
            finish();
            return;
        }
        String p = perm((String) t[0]);
        busy = true;
        if (p != null && checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) {
            asking = t;
            requestPermissions(new String[] {p}, 12);
            return;
        }
        go(t);
    }

    private void go(Object[] t) {
        busy = true;
        thread(() -> {
            try {
                ((Runnable) t[1]).run();
            } finally {
                runOnUiThread(() -> {
                    busy = false;
                    if (!isFinishing()) next();
                });
            }
        });
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] perms, int[] results) {
        super.onRequestPermissionsResult(request, perms, results);
        Object[] t = asking;
        asking = null;
        busy = false;
        // denied: the job still runs and reports "Allow MeshDrop to use ..." as a notification
        if (t != null) go(t);
        else next();
    }
}
