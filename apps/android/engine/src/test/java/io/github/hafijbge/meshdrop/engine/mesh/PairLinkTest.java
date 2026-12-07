package io.github.hafijbge.meshdrop.engine.mesh;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import io.github.hafijbge.meshdrop.engine.util.Hex;
import io.github.hafijbge.meshdrop.engine.util.Io;
import io.github.hafijbge.meshdrop.engine.util.Json;
import java.nio.file.Paths;
import java.util.List;
import java.util.Map;
import org.junit.Test;

public class PairLinkTest {
    @SuppressWarnings("unchecked")
    static Map<String, Object> vector() throws Exception {
        return (Map<String, Object>) Json.parse(Io.readString(Paths.get(System.getProperty("meshdrop.repo"), "protocol/vectors/pair-v1.json")));
    }

    @Test
    @SuppressWarnings("unchecked")
    public void theVectorParsesAndProves() throws Exception {
        Map<String, Object> v = vector();
        Map<String, Object> want = (Map<String, Object>) v.get("link");
        PairLink p = PairLink.parse((String) v.get("uri"));
        assertArrayEquals(Hex.parse((String) want.get("secretHex")), p.secret);
        assertEquals(want.get("owner"), p.owner);
        assertEquals(want.get("alias"), p.alias);
        List<Object> lan = (List<Object>) want.get("lan");
        assertEquals(lan.size(), p.lan.size());
        for (int i = 0; i < lan.size(); i++) assertEquals(lan.get(i), p.lan.get(i).toString());
        assertEquals(((Number) want.get("expiresAt")).longValue(), p.expiresAt);
        assertEquals(v.get("proof"), PairLink.proof(p.secret, (String) v.get("phone"), p.owner));
        // Its own domain: never the mesh-invite proof for the same secret.
        assertFalse(v.get("proof").equals(Invite.proof(p.secret, (String) v.get("phone"), p.owner)));
    }

    @Test
    public void badLinksAreRefused() throws Exception {
        String ok = (String) vector().get("uri");
        assertTrue(PairLink.isPairLink(ok));
        assertFalse(PairLink.isPairLink(ok.replace("meshdrop://pair?", "meshdrop://join?")));
        assertThrows(Invite.InviteError.class, () -> PairLink.parse(ok.replace("meshdrop://pair?", "meshdrop://join?")));
        assertThrows(Invite.InviteError.class, () -> PairLink.parse(ok.replaceAll("&l=[^&]+", "")));
        assertThrows(Invite.InviteError.class, () -> PairLink.parse(ok.replace("n=Hafij", "n=Ha%0Afij")));
        assertThrows(Invite.InviteError.class, () -> PairLink.parse(ok.replace("&e=", "&x=1&e=")));
        assertThrows(Invite.InviteError.class, () -> PairLink.parse(ok.replace("i=aaaa", "i=zzzz")));
    }
}
