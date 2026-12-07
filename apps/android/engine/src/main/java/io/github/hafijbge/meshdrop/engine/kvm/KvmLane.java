package io.github.hafijbge.meshdrop.engine.kvm;

import io.github.hafijbge.meshdrop.engine.util.Json;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.SocketAddress;
import java.net.SocketException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.List;
import java.util.Map;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * The driven side of the KVM input lane (packages/core/src/kvm/lane.ts has the wire format): an
 * encrypted UDP socket that hears the PC's pointer position and numbered events, applies the events
 * in order exactly once, acknowledges them, and tells the PC this screen's size.
 * The peer's address is the last authenticated packet's, so the lane follows a network switch.
 */
public final class KvmLane implements AutoCloseable {
    public static final int VERSION = 1;
    public static final int T_MOVE = 1, T_EVENTS = 2, T_PING = 3, T_BYE = 4;
    public static final int T_ACK = 0x81, T_INFO = 0x82, T_PONG = 0x83;
    public static final int DIR_DRIVE = 1, DIR_BACK = 2;
    private static final int HEADER = 12, TAG = 16;
    /** The PC pings every second: nothing for this long ends the session (PC gone, Wi-Fi changed). */
    private static final int IDLE_MS = 6000;

    public interface Listener {
        void move(float x, float y);
        void event(Map<String, Object> e);
        /** The PC ended the session (BYE) or the lane was closed. */
        void ended();
    }

    /** A decoded packet. */
    public static final class Packet {
        public final int type;
        public final long seq;
        public final byte[] body;

        Packet(int type, long seq, byte[] body) {
            this.type = type;
            this.seq = seq;
            this.body = body;
        }
    }

    private final byte[] key;
    private final Listener listener;
    private final DatagramSocket sock;
    private final Thread thread;
    private volatile boolean closed;
    private volatile SocketAddress peer;
    private long seqOut;
    private long lastIn;
    private long applied;
    private volatile String info = "{}";

    public KvmLane(byte[] key, Listener listener) throws SocketException {
        if (key.length != 32) throw new IllegalArgumentException("key");
        this.key = key.clone();
        this.listener = listener;
        this.sock = new DatagramSocket(0);
        this.sock.setSoTimeout(IDLE_MS);
        this.thread = new Thread(this::loop, "kvm-lane");
        this.thread.setDaemon(true);
        this.thread.setPriority(Thread.MAX_PRIORITY);
        this.thread.start();
    }

    public int port() {
        return sock.getLocalPort();
    }

    /** This screen's state as a JSON object (w, h, rot...): sent on every ping and now. */
    public void setInfo(Map<String, Object> m) {
        info = Json.stringify(m);
        send(T_INFO, info.getBytes(StandardCharsets.UTF_8));
    }

    private void loop() {
        byte[] buf = new byte[2048];
        DatagramPacket dp = new DatagramPacket(buf, buf.length);
        while (!closed) {
            try {
                dp.setLength(buf.length);
                sock.receive(dp);
                byte[] pkt = java.util.Arrays.copyOfRange(dp.getData(), dp.getOffset(), dp.getOffset() + dp.getLength());
                Packet p = open(key, DIR_DRIVE, pkt);
                if (p == null || Long.compareUnsigned(p.seq, lastIn) <= 0) continue;
                lastIn = p.seq;
                peer = dp.getSocketAddress();
                handle(p);
            } catch (java.net.SocketTimeoutException x) {
                if (closed) break;
                close();
                listener.ended();
                break;
            } catch (IOException | RuntimeException x) {
                if (closed) break;
            }
        }
    }

    @SuppressWarnings("unchecked")
    private void handle(Packet p) {
        switch (p.type) {
            case T_MOVE:
                if (p.body.length >= 8) {
                    ByteBuffer b = ByteBuffer.wrap(p.body);
                    listener.move(b.getFloat(0), b.getFloat(4));
                }
                break;
            case T_EVENTS: {
                Object o = Json.parse(new String(p.body, StandardCharsets.UTF_8));
                if (!(o instanceof Map)) break;
                Map<String, Object> m = (Map<String, Object>) o;
                long n = m.get("n") instanceof Number ? ((Number) m.get("n")).longValue() : 0;
                if (m.get("e") instanceof List) {
                    List<Object> list = (List<Object>) m.get("e");
                    for (int i = 0; i < list.size(); i++) {
                        if (n + i != applied + 1) continue;
                        applied++;
                        if (list.get(i) instanceof Map) {
                            try {
                                listener.event((Map<String, Object>) list.get(i));
                            } catch (RuntimeException ignored) {
                                // one bad event never stops the lane
                            }
                        }
                    }
                }
                send(T_ACK, ByteBuffer.allocate(8).putLong(applied).array());
                break;
            }
            case T_PING:
                send(T_PONG, new byte[0]);
                send(T_INFO, info.getBytes(StandardCharsets.UTF_8));
                break;
            case T_BYE:
                listener.ended();
                break;
            default:
                break;
        }
    }

    private synchronized void send(int type, byte[] body) {
        SocketAddress to = peer;
        if (to == null || closed) return;
        seqOut++;
        try {
            byte[] pkt = seal(key, DIR_BACK, type, seqOut, body);
            sock.send(new DatagramPacket(pkt, pkt.length, to));
        } catch (IOException | GeneralSecurityException ignored) {
            // best effort: the PC resends, or falls back
        }
    }

    @Override
    public void close() {
        if (closed) return;
        closed = true;
        sock.close();
    }

    public static byte[] seal(byte[] key, int dir, int type, long seq, byte[] body) throws GeneralSecurityException {
        byte[] head = new byte[HEADER];
        head[0] = 0x4d;
        head[1] = 0x4b;
        head[2] = VERSION;
        head[3] = (byte) type;
        ByteBuffer.wrap(head).putLong(4, seq);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce(dir, seq)));
        c.updateAAD(head);
        byte[] ct = c.doFinal(body);
        byte[] out = new byte[HEADER + ct.length];
        System.arraycopy(head, 0, out, 0, HEADER);
        System.arraycopy(ct, 0, out, HEADER, ct.length);
        return out;
    }

    /** The packet, or null when it is not a lane packet or does not authenticate. */
    public static Packet open(byte[] key, int dir, byte[] pkt) {
        if (pkt.length < HEADER + TAG || pkt[0] != 0x4d || pkt[1] != 0x4b || pkt[2] != VERSION) return null;
        long seq = ByteBuffer.wrap(pkt).getLong(4);
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce(dir, seq)));
            c.updateAAD(pkt, 0, HEADER);
            byte[] body = c.doFinal(pkt, HEADER, pkt.length - HEADER);
            return new Packet(pkt[3] & 0xff, seq, body);
        } catch (GeneralSecurityException x) {
            return null;
        }
    }

    private static byte[] nonce(int dir, long seq) {
        byte[] n = new byte[12];
        n[0] = (byte) dir;
        ByteBuffer.wrap(n).putLong(4, seq);
        return n;
    }
}
