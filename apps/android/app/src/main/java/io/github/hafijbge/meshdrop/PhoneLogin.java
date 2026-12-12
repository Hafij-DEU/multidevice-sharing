package io.github.hafijbge.meshdrop;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.util.Base64;

import org.json.JSONObject;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

final class PhoneLogin {
    static final String PREFIX = "meshdrop-ubuntu-login:";
    static final String CONTEXT = "meshdrop-phone-login-v1\napprove\n";
    static final String CHANNEL = "ubuntu-sign-in";
    static final int NOTE = 112;
    private static final int PORT = 47301;
    private static final int MAX_PACKET = 2048;
    private static final SecureRandom RANDOM = new SecureRandom();
    static volatile Request pending;
    private static String notified;

    static final class Request {
        final String nonce, computer, keyring;
        Request(String nonce, String computer, String keyring) { this.nonce = nonce; this.computer = computer; this.keyring = keyring; }
    }

    static android.content.SharedPreferences settings(Context context) {
        return context.getSharedPreferences("ubuntu-sign-in", Context.MODE_PRIVATE);
    }

    static Map<String, Object> status(Context context) {
        return Map.of("paired", settings(context).contains("code"), "available", android.os.Build.VERSION.SDK_INT >= 30, "keyring", PhoneKeyring.configured(context));
    }

    static ScheduledExecutorService listen(Context context) {
        ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
        worker.scheduleWithFixedDelay(() -> check(context), 0, 8, TimeUnit.SECONDS);
        return worker;
    }

    private static void check(Context context) {
        String code = settings(context).getString("code", null);
        if (code == null) return;
        NotificationManager notifications = context.getSystemService(NotificationManager.class);
        if (!notifications.areNotificationsEnabled()) return;
        try {
            JSONObject answer = exchange(context, code, "poll", token(), new JSONObject());
            String nonce = answer.optString("nonce");
            if (nonce.isEmpty()) {
                pending = null;
                notifications.cancel(NOTE);
                return;
            }
            if (decode(nonce).length != 32 || !code.equals(settings(context).getString("code", null))) return;
            String computer = answer.getString("pc");
            pending = new Request(nonce, computer, answer.optString("keyring"));
            if (nonce.equals(notified)) return;
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Ubuntu sign-in",
                    NotificationManager.IMPORTANCE_HIGH);
            notifications.createNotificationChannel(channel);
            if (notifications.getNotificationChannel(CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE) return;
            Intent approve = new Intent(context, PhoneLoginActivity.class).putExtra("nonce", nonce);
            PendingIntent open = PendingIntent.getActivity(context, NOTE, approve,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            notifications.notify(NOTE, new Notification.Builder(context, CHANNEL)
                    .setSmallIcon(R.drawable.ic_notify).setContentTitle("Ubuntu sign-in")
                    .setContentText("Approve sign-in to " + computer + " with your fingerprint.")
                    .setContentIntent(open).setAutoCancel(true).setTimeoutAfter(90_000)
                    .setVisibility(Notification.VISIBILITY_PRIVATE).build());
            notified = nonce;
        } catch (Exception ignored) {
            // The PC may be off, signed in, or outside this Wi-Fi network.
        }
    }

    static JSONObject exchange(Context context, String code, String op, String request, JSONObject msg)
            throws Exception {
        byte[] secret = decode(code);
        if (secret.length != 32) throw new IllegalArgumentException("Invalid pairing code");
        msg.put("op", op).put("request", request);
        byte[] body = msg.toString().getBytes(StandardCharsets.UTF_8);
        JSONObject envelope = new JSONObject().put("body", encode(body)).put("mac", encode(mac(secret, body)));
        byte[] data = envelope.toString().getBytes(StandardCharsets.UTF_8);

        ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
        Network wifi = null;
        List<InetAddress> broadcasts = new ArrayList<>();
        for (Network network : manager.getAllNetworks()) {
            NetworkCapabilities capabilities = manager.getNetworkCapabilities(network);
            LinkProperties links = manager.getLinkProperties(network);
            if (capabilities == null || !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    || links == null) continue;
            for (LinkAddress link : links.getLinkAddresses()) {
                if (!(link.getAddress() instanceof Inet4Address) || link.getPrefixLength() >= 31) continue;
                byte[] ip = link.getAddress().getAddress();
                for (int bit = link.getPrefixLength(); bit < 32; bit++) ip[bit / 8] |= 1 << (7 - bit % 8);
                broadcasts.add(InetAddress.getByAddress(ip));
            }
            if (!broadcasts.isEmpty()) { wifi = network; break; }
        }
        if (wifi == null) throw new IllegalStateException("Connect the phone and PC to the same Wi-Fi network.");
        try (DatagramSocket socket = new DatagramSocket()) {
            wifi.bindSocket(socket);
            socket.setBroadcast(true);
            for (InetAddress address : broadcasts) socket.send(new DatagramPacket(data, data.length, address, PORT));
            long until = android.os.SystemClock.elapsedRealtime() + 2800;
            byte[] buffer = new byte[MAX_PACKET + 1];
            while (true) {
                long remaining = until - android.os.SystemClock.elapsedRealtime();
                if (remaining <= 0) throw new SocketTimeoutException("The Ubuntu PC did not reply.");
                socket.setSoTimeout((int) remaining);
                DatagramPacket reply = new DatagramPacket(buffer, buffer.length);
                socket.receive(reply);
                if (reply.getPort() != PORT || reply.getLength() > MAX_PACKET) continue;
                try {
                    JSONObject response = new JSONObject(new String(buffer, 0, reply.getLength(), StandardCharsets.UTF_8));
                    byte[] received = decode(response.getString("body"));
                    if (!MessageDigest.isEqual(mac(secret, received), decode(response.getString("mac")))) continue;
                    JSONObject answer = new JSONObject(new String(received, StandardCharsets.UTF_8));
                    if (op.equals(answer.optString("op")) && request.equals(answer.optString("request"))) return answer;
                } catch (IllegalArgumentException | org.json.JSONException ignored) { }
            }
        }
    }

    static String token() {
        byte[] value = new byte[16];
        RANDOM.nextBytes(value);
        return encode(value);
    }

    static String encode(byte[] value) {
        return Base64.encodeToString(value, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    static byte[] decode(String value) {
        byte[] raw = Base64.decode(value, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
        if (!encode(raw).equals(value)) throw new IllegalArgumentException("Invalid sign-in message");
        return raw;
    }

    private static byte[] mac(byte[] key, byte[] data) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return mac.doFinal(data);
    }
}
