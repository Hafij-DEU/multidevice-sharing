package io.github.hafijbge.meshdrop;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;

/**
 * Asks for the SMS ("sms") or call log + calling ("phone") permissions, so paired PCs can show
 * Messages and Phone calls without USB debugging. Opened from the Permissions list or from the
 * notification a PC's request shows; when Android no longer asks (denied twice), opens the app page.
 */
public class PhonePermsActivity extends Activity {
    static String[] perms(String what) {
        if ("sms".equals(what)) return new String[] {Manifest.permission.READ_SMS, Manifest.permission.SEND_SMS, Manifest.permission.READ_CONTACTS};
        if ("phone".equals(what)) return new String[] {Manifest.permission.READ_CALL_LOG, Manifest.permission.CALL_PHONE, Manifest.permission.READ_CONTACTS};
        return new String[0];
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        String[] ps = perms(getIntent().getStringExtra("what"));
        boolean all = ps.length > 0;
        for (String p : ps) all &= checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
        if (ps.length == 0 || all) {
            finish();
            return;
        }
        requestPermissions(ps, 21);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] ps, int[] res) {
        boolean denied = false, blocked = false;
        for (int i = 0; i < res.length; i++) {
            if (res[i] != PackageManager.PERMISSION_GRANTED) {
                denied = true;
                if (!shouldShowRequestPermissionRationale(ps[i])) blocked = true;
            }
        }
        if (denied && blocked) {
            // Android stopped asking: the switches are on the app's page
            try {
                startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
            } catch (RuntimeException ignored) {
                // no settings app
            }
        }
        finish();
    }
}
