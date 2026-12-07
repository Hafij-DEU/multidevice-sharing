package io.github.hafijbge.meshdrop.engine.send;

import io.github.hafijbge.meshdrop.engine.identity.Identity;
import io.github.hafijbge.meshdrop.engine.net.Http;
import io.github.hafijbge.meshdrop.engine.net.Tls;
import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Socket;
import java.net.SocketException;
import java.security.cert.CertificateException;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLHandshakeException;
import javax.net.ssl.SSLSocket;

/** Requests over pinned mutual-TLS connections to the target's LAN address, kept for reuse (protocol v1 M1 path). */
public final class LanTransport implements Transport {
    /** A kept connection is used again within this time, below both servers' keep-alive (Node 5 s, MeshServer 10 s). */
    private static final long IDLE_KEEP_MS = 4000;
    private static final int MAX_IDLE_PER_PEER = 8;
    /** Idle kept connections per peer address, device id and our own identity; newest last. */
    private static final Map<String, ArrayDeque<Conn>> IDLE = new HashMap<>();

    private static final class Conn {
        final SSLSocket s;
        final InputStream in;
        long idleSince;

        Conn(SSLSocket s) throws IOException {
            this.s = s;
            this.in = new BufferedInputStream(s.getInputStream());
        }
    }

    private final Identity me;
    private final Sender.Target t;
    private final int connectTimeoutMs;

    public LanTransport(Identity me, Sender.Target t, int connectTimeoutMs) {
        this.me = me;
        this.t = t;
        this.connectTimeoutMs = connectTimeoutMs;
    }

    @Override
    public String kind() {
        return "lan";
    }

    @Override
    public Http.Response request(String method, String path, byte[] body, String contentType, int timeoutMs, Set<Socket> track, BooleanSupplier aborted)
            throws IOException {
        if (t.host == null || t.port <= 0) throw new NoRoute();
        String key = me.deviceId() + ">" + t.deviceId + "@" + t.host + ":" + t.port;
        Conn kept = take(key);
        if (kept != null) {
            try {
                return exchange(key, kept, method, path, body, contentType, timeoutMs, track);
            } catch (Http.BodyTooLarge | SSLHandshakeException e) {
                throw e;
            } catch (SocketException | SSLException e) {
                // the peer closed the kept connection as we reused it: try once on a new one
                if (aborted != null && aborted.getAsBoolean()) throw e;
            } catch (IOException e) {
                if (!"connection closed before a response".equals(e.getMessage()) || (aborted != null && aborted.getAsBoolean())) throw e;
            }
        }
        return exchange(key, new Conn(connect()), method, path, body, contentType, timeoutMs, track);
    }

    private SSLSocket connect() throws IOException {
        try {
            return Tls.connect(Tls.pinnedClient(me, t.deviceId), t.host, t.port, connectTimeoutMs);
        } catch (SSLHandshakeException e) {
            for (Throwable c = e; c != null; c = c.getCause()) {
                if (c instanceof CertificateException && String.valueOf(c.getMessage()).contains("pin-mismatch")) throw new Sender.PinMismatch();
            }
            throw e;
        }
    }

    private static Http.Response exchange(String key, Conn c, String method, String path, byte[] body, String contentType, int timeoutMs, Set<Socket> track)
            throws IOException {
        if (track != null) track.add(c.s);
        boolean keep = false;
        try {
            c.s.setSoTimeout(timeoutMs);
            Map<String, String> h = new LinkedHashMap<>();
            if (contentType != null) h.put("Content-Type", contentType);
            try {
                Http.Response r = Http.exchange(c.s, c.in, method, path, h, body, Sender.MAX_REPLY, true);
                keep = r.keepAlive;
                return r;
            } catch (Http.BodyTooLarge e) {
                throw new Sender.Protocol("reply too large"); // a malformed reply is permanent (protocol: Sender algorithm step 6)
            }
        } finally {
            if (track != null) track.remove(c.s);
            if (keep && !c.s.isClosed()) put(key, c);
            else Sender.closeQuietly(c.s);
        }
    }

    private static synchronized Conn take(String key) {
        sweep();
        ArrayDeque<Conn> q = IDLE.get(key);
        Conn c = q == null ? null : q.pollLast();
        if (q != null && q.isEmpty()) IDLE.remove(key);
        return c;
    }

    private static synchronized void put(String key, Conn c) {
        sweep();
        ArrayDeque<Conn> q = IDLE.computeIfAbsent(key, k -> new ArrayDeque<>());
        if (q.size() >= MAX_IDLE_PER_PEER) {
            Sender.closeQuietly(c.s);
            return;
        }
        c.idleSince = System.currentTimeMillis();
        q.addLast(c);
    }

    /** Closes kept connections idle for too long (the peer may be closing them). */
    private static void sweep() {
        long now = System.currentTimeMillis();
        for (Iterator<ArrayDeque<Conn>> qs = IDLE.values().iterator(); qs.hasNext(); ) {
            ArrayDeque<Conn> q = qs.next();
            for (Iterator<Conn> it = q.iterator(); it.hasNext(); ) {
                Conn c = it.next();
                if (now - c.idleSince > IDLE_KEEP_MS || c.s.isClosed()) {
                    it.remove();
                    Sender.closeQuietly(c.s);
                }
            }
            if (q.isEmpty()) qs.remove();
        }
    }
}
