package io.github.hafijbge.meshdrop.engine.kvm;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import io.github.hafijbge.meshdrop.engine.util.Hex;
import io.github.hafijbge.meshdrop.engine.util.Json;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.junit.Test;

public class KvmLaneTest {
    @SuppressWarnings("unchecked")
    private static Map<String, Object> vectors() throws Exception {
        return (Map<String, Object>) Json.parse(Files.readString(Path.of(System.getProperty("meshdrop.repo"), "protocol/vectors/kvm-lane.json")));
    }

    @Test
    @SuppressWarnings("unchecked")
    public void matchesTheNodeVectors() throws Exception {
        Map<String, Object> v = vectors();
        byte[] key = Hex.parse((String) v.get("key"));
        for (Object o : (List<Object>) v.get("packets")) {
            Map<String, Object> p = (Map<String, Object>) o;
            int dir = ((Number) p.get("dir")).intValue();
            int type = ((Number) p.get("type")).intValue();
            long seq = Long.parseLong((String) p.get("seq"));
            byte[] body = Hex.parse((String) p.get("body"));
            assertEquals(p.get("packet"), Hex.of(KvmLane.seal(key, dir, type, seq, body)));
            KvmLane.Packet back = KvmLane.open(key, dir, Hex.parse((String) p.get("packet")));
            assertNotNull(back);
            assertEquals(type, back.type);
            assertEquals(p.get("body"), Hex.of(back.body));
            assertNull(KvmLane.open(key, 3 - dir, Hex.parse((String) p.get("packet"))));
        }
    }

    @Test
    public void appliesEventsOnceInOrderAndAcknowledges() throws Exception {
        byte[] key = new byte[32];
        key[0] = 9;
        List<String> seen = Collections.synchronizedList(new ArrayList<>());
        try (KvmLane lane = new KvmLane(key, new KvmLane.Listener() {
            @Override public void move(float x, float y) { seen.add("move " + x + "," + y); }
            @Override public void event(Map<String, Object> e) { seen.add("event " + e.get("k")); }
            @Override public void ended() { seen.add("bye"); }
        }); DatagramSocket pc = new DatagramSocket()) {
            pc.setSoTimeout(2000);
            InetAddress lo = InetAddress.getLoopbackAddress();
            long[] seq = {0};
            java.util.function.BiConsumer<Integer, byte[]> send = (t, b) -> {
                try {
                    byte[] pkt = KvmLane.seal(key, KvmLane.DIR_DRIVE, t, ++seq[0], b);
                    pc.send(new DatagramPacket(pkt, pkt.length, lo, lane.port()));
                } catch (Exception x) {
                    throw new RuntimeException(x);
                }
            };
            send.accept(KvmLane.T_MOVE, ByteBuffer.allocate(8).putFloat(10f).putFloat(20f).array());
            send.accept(KvmLane.T_EVENTS, "{\"n\":1,\"e\":[{\"t\":\"key\",\"k\":1},{\"t\":\"key\",\"k\":2}]}".getBytes(StandardCharsets.UTF_8));
            long ack = readAck(pc, key);
            // a resend overlapping what was applied, plus one new event
            send.accept(KvmLane.T_EVENTS, "{\"n\":2,\"e\":[{\"t\":\"key\",\"k\":2},{\"t\":\"key\",\"k\":3}]}".getBytes(StandardCharsets.UTF_8));
            long ack2 = readAck(pc, key);
            // a replayed packet (old seq) is ignored
            byte[] old = KvmLane.seal(key, KvmLane.DIR_DRIVE, KvmLane.T_BYE, 1, new byte[0]);
            pc.send(new DatagramPacket(old, old.length, lo, lane.port()));
            send.accept(KvmLane.T_BYE, new byte[0]);
            Thread.sleep(200);
            assertEquals(2, ack);
            assertEquals(3, ack2);
            assertEquals(List.of("move 10.0,20.0", "event 1", "event 2", "event 3", "bye"), new ArrayList<>(seen));
        }
    }

    private static long readAck(DatagramSocket pc, byte[] key) throws Exception {
        byte[] buf = new byte[512];
        while (true) {
            DatagramPacket dp = new DatagramPacket(buf, buf.length);
            pc.receive(dp);
            KvmLane.Packet p = KvmLane.open(key, KvmLane.DIR_BACK, java.util.Arrays.copyOf(buf, dp.getLength()));
            assertNotNull(p);
            if (p.type == KvmLane.T_ACK) return ByteBuffer.wrap(p.body).getLong();
            assertTrue(p.type == KvmLane.T_INFO || p.type == KvmLane.T_PONG);
        }
    }
}
