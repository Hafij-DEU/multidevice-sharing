package io.github.hafijbge.meshdrop.engine.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;

import io.github.hafijbge.meshdrop.engine.send.PathSource;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.Test;

/** Device files on a phone: the same protocol as the PC's fsshare.ts. */
public class FsShareTest {
    private static Map<String, Object> msg(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i < kv.length; i += 2) m.put((String) kv[i], kv[i + 1]);
        return m;
    }

    private static int status(List<FsShare.Root> roots, Map<String, Object> m) {
        return FsShare.reply(true, roots, m, new LinkedHashMap<>());
    }

    @Test
    public void refusesEscapesLinksRootsAndOff() throws Exception {
        Path d = Files.createTempDirectory("md-fs");
        Path out = Files.createTempDirectory("md-out");
        Files.write(out.resolve("secret"), new byte[] {1});
        Files.createSymbolicLink(d.resolve("link"), out);
        List<FsShare.Root> roots = Collections.singletonList(new FsShare.Root("Phone", d.toFile()));
        assertEquals(403, status(roots, msg("op", "list", "path", "/Phone/../..")));
        assertEquals(403, status(roots, msg("op", "read", "path", "/Phone/link/secret")));
        assertEquals(403, status(roots, msg("op", "delete", "path", "/Phone")));
        assertEquals(404, status(roots, msg("op", "list", "path", "/Nope")));
        Map<String, Object> body = new LinkedHashMap<>();
        assertEquals(403, FsShare.reply(false, roots, msg("op", "roots"), body));
        assertEquals("off", body.get("error"));
        body.clear();
        assertEquals(403, FsShare.reply(true, null, msg("op", "roots"), body));
        assertEquals("permission", body.get("error"));
    }

    @Test
    public void copiesBothWaysInPiecesUnderFreeNames() throws Exception {
        Path remote = Files.createTempDirectory("md-remote");
        Path local = Files.createTempDirectory("md-local");
        List<FsShare.Root> roots = Collections.singletonList(new FsShare.Root("Phone", remote.toFile()));
        FsShare.Send send = (id, m, ms) -> {
            // through JSON like the real route (numbers come back as Long)
            Object parsed = io.github.hafijbge.meshdrop.engine.util.Json.parse(io.github.hafijbge.meshdrop.engine.util.Json.stringify(m));
            @SuppressWarnings("unchecked")
            Map<String, Object> pm = (Map<String, Object>) parsed;
            Map<String, Object> body = new LinkedHashMap<>();
            int st = FsShare.reply(true, roots, pm, body);
            Map<String, Object> r = new LinkedHashMap<>();
            r.put("status", (long) st);
            r.put("body", io.github.hafijbge.meshdrop.engine.util.Json.parse(io.github.hafijbge.meshdrop.engine.util.Json.stringify(body)));
            return r;
        };
        byte[] big = new byte[FsShare.READ * 2 + 99];
        big[7] = 5;
        Files.write(remote.resolve("big.bin"), big);
        File dest = local.resolve("big.bin").toFile();
        FsShare.download(send, "id", "/Phone/big.bin", dest);
        assertArrayEquals(big, Files.readAllBytes(dest.toPath()));

        Path up = local.resolve("up.txt");
        Files.write(up, "one".getBytes(StandardCharsets.UTF_8));
        assertEquals("/Phone/up.txt", FsShare.upload(send, "id", PathSource.file(up), "/Phone"));
        Files.write(up, "two".getBytes(StandardCharsets.UTF_8));
        assertEquals("/Phone/up (2).txt", FsShare.upload(send, "id", PathSource.file(up), "/Phone"));
        assertEquals("two", new String(Files.readAllBytes(remote.resolve("up (2).txt")), StandardCharsets.UTF_8));
        byte[] large = new byte[FsShare.WRITE * 2 + 3];
        large[FsShare.WRITE] = 9;
        Path l = local.resolve("large.bin");
        Files.write(l, large);
        FsShare.upload(send, "id", PathSource.file(l), "/Phone");
        assertArrayEquals(large, Files.readAllBytes(remote.resolve("large.bin")));
    }
}
