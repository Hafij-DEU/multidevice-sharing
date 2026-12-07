package io.github.hafijbge.meshdrop.engine.mesh;

import io.github.hafijbge.meshdrop.engine.identity.Identity;
import io.github.hafijbge.meshdrop.engine.net.Http;
import io.github.hafijbge.meshdrop.engine.net.Tls;
import io.github.hafijbge.meshdrop.engine.util.B64;
import io.github.hafijbge.meshdrop.engine.util.Json;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.SSLSocket;

/**
 * QR pair links (protocol v1), ported from mesh/pairlink.ts: pair this phone with a PC directly,
 * without a mesh. The PC shows
 *   meshdrop://pair?v=1&s=<secret b64url>&i=<pc id>&n=<alias>&l=<host:port>...&e=<epoch s>
 * and this phone posts {deviceId, alias, cert, proof} to the PC's POST /mesh/v1/pair over TLS pinned
 * to the PC's id. The PC enforces expiry and single use; on 200 the caller trusts the PC in turn.
 */
public final class PairLink {
    public static final String PAIR_DOMAIN = "meshdrop-pair-v1";
    private static final String PREFIX = "meshdrop://pair?";
    private static final Pattern HEX64 = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern SECRET = Pattern.compile("^[A-Za-z0-9_-]{22}$");
    private static final Pattern EXPIRY = Pattern.compile("^[0-9]{1,12}$");
    private static final Pattern CONTROL = Pattern.compile("[\\u0000-\\u001f\\u007f]");
    private static final List<String> ORDER = Arrays.asList("v", "s", "i", "n", "l", "e");
    private static final int MAX_LAN = 8;
    private static final int MAX_ALIAS = 64;
    private static final int TIMEOUT_MS = 15_000;

    public final byte[] secret;
    /** The PC that made the link (this phone pins it). */
    public final String owner;
    public final String alias;
    public final List<Invite.Addr> lan;
    public final long expiresAt;

    PairLink(byte[] secret, String owner, String alias, List<Invite.Addr> lan, long expiresAt) {
        this.secret = secret.clone();
        this.owner = owner;
        this.alias = alias;
        this.lan = Collections.unmodifiableList(new ArrayList<>(lan));
        this.expiresAt = expiresAt;
    }

    private static Invite.InviteError bad(String why) {
        return new Invite.InviteError("invalid pair link: " + why);
    }

    public static boolean isPairLink(String s) {
        return s != null && s.startsWith(PREFIX);
    }

    public static PairLink parse(String s) {
        if (s == null || s.length() > 2048 || !s.startsWith(PREFIX)) throw bad("scheme");
        int last = -1;
        Map<String, String> one = new HashMap<>();
        List<Invite.Addr> lan = new ArrayList<>();
        for (String kv : s.substring(PREFIX.length()).split("&", -1)) {
            int eq = kv.indexOf('=');
            if (eq <= 0) throw bad("parameter");
            String k = kv.substring(0, eq);
            String v;
            try {
                v = Invite.decode(kv.substring(eq + 1));
            } catch (Invite.InviteError e) {
                throw bad("encoding");
            }
            int idx = ORDER.indexOf(k);
            // Fixed order v, s, i, n, l*, e; only l may repeat.
            if (idx < 0 || idx < last || (idx == last && !k.equals("l"))) throw bad("parameter " + k);
            last = idx;
            if (k.equals("l")) {
                try {
                    lan.add(Invite.addrOf(v));
                } catch (Invite.InviteError e) {
                    throw bad("lan address");
                }
            } else {
                one.put(k, v);
            }
        }
        for (String k : Arrays.asList("v", "s", "i", "n", "e")) if (!one.containsKey(k)) throw bad("missing " + k);
        if (!"1".equals(one.get("v"))) throw bad("version");
        if (!SECRET.matcher(one.get("s")).matches()) throw bad("secret");
        if (!HEX64.matcher(one.get("i")).matches()) throw bad("owner");
        String alias = one.get("n");
        if (alias.isEmpty() || alias.length() > MAX_ALIAS || CONTROL.matcher(alias).find()) throw bad("alias");
        if (!EXPIRY.matcher(one.get("e")).matches()) throw bad("expiry");
        if (lan.isEmpty()) throw bad("no address");
        if (lan.size() > MAX_LAN) throw bad("too many addresses");
        return new PairLink(B64.urlDecode(one.get("s")), one.get("i"), alias, lan, Long.parseLong(one.get("e")) * 1000);
    }

    /** base64(HMAC-SHA256(secret, "meshdrop-pair-v1\0" + phoneId + "\0" + owner)). */
    public static String proof(byte[] secret, String phoneId, String owner) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret, "HmacSHA256"));
            return B64.std(mac.doFinal((PAIR_DOMAIN + "\0" + phoneId + "\0" + owner).getBytes(StandardCharsets.UTF_8)));
        } catch (java.security.GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * Proves the link to its PC at each address in turn; returns the address that admitted this phone.
     * A refusal (403: used, expired, bad proof…) is final; an address that does not answer is skipped.
     */
    public Invite.Addr redeem(Identity id, String myAlias) throws IOException {
        Map<String, Object> req = new LinkedHashMap<>();
        req.put("deviceId", id.deviceId());
        req.put("alias", myAlias);
        req.put("cert", B64.std(id.certDer()));
        req.put("proof", proof(secret, id.deviceId(), owner));
        byte[] body = Json.stringify(req).getBytes(StandardCharsets.UTF_8);
        IOException last = new IOException("pair: no address of the link answered");
        for (Invite.Addr a : lan) {
            Http.Response res;
            try {
                SSLSocket s = Tls.connect(Tls.pinnedClient(id, owner), a.host, a.port, 5000);
                s.setSoTimeout(TIMEOUT_MS);
                Map<String, String> h = new LinkedHashMap<>();
                h.put("content-type", "application/json");
                res = Http.request(s, "POST", "/mesh/v1/pair", h, body, 1 << 16);
            } catch (IOException e) {
                last = e;
                continue;
            }
            if (res.status != 200) {
                Object err = null;
                try {
                    Object j = Json.parse(res.text());
                    if (j instanceof Map) err = ((Map<?, ?>) j).get("error");
                } catch (RuntimeException ignored) {
                    // not JSON: report the status
                }
                throw new IOException("pair refused: " + (err instanceof String ? err : String.valueOf(res.status)));
            }
            return a;
        }
        throw last;
    }
}
