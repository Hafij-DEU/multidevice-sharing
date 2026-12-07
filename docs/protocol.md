# MeshDrop wire protocol (v1)

This is the normative description of protocol v1, as implemented by the Node engine in `packages/core/src`.
A second engine (the M4 Android/Java engine) must follow it. What is normative on the wire is the behaviour
described here plus the HPKE and chunk vectors in `protocol/vectors/`, which it must reproduce byte for byte.
The device certificate is the exception: its exact encoding is *not* normative (see Identity); the `x509-v1`
vector only pins the profile the Node engine emits. Contents: identity and device id, TLS rules, HPKE suite and
chunk sealing, manifest schema, endpoints, sender/resume algorithm, announce packet, M1 pairing, notes for
other engines, test vectors.

## Identity and device id

Implemented in `identity.ts` and `x509.ts`.

Normative:

- Every device has one long-term **EC P-256** key pair and a **self-signed X.509 certificate** carrying its
  public key as a P-256 `SubjectPublicKeyInfo`. The same key is used for TLS, ECDSA and HPKE (static DH key).
- **Peers MUST accept any well-formed self-signed certificate with a P-256 SPKI** and derive everything from
  it: the device id (below) and the public key (stored as SPKI). They MUST NOT require a particular subject,
  serial, validity, extension set or signature encoding, and MUST NOT reject a certificate for its validity
  dates (pinning replaces CA and expiry checks). This lets another engine use a certificate its platform
  generates (e.g. the self-signed certificate AndroidKeyStore creates for a generated key) as long as the key
  is P-256.
- **Device id** = lowercase hex SHA-256 of the certificate **DER** (64 characters). The short display form is
  its first 8 characters. Ids are never taken from a JSON field when the certificate is available: on the
  wire the id is always recomputed from the certificate the peer presented.
- Stored as `<config>/identity/key.pem` (PKCS#8, mode 0600) and `<config>/identity/cert.der`. Config dir:
  `$MESHDROP_HOME`, else `$XDG_CONFIG_HOME/meshdrop`, else `~/.config/meshdrop`. On load the certificate must
  verify under the stored key. If only one of the two files exists, loading fails with an error naming the
  missing file; the engine never regenerates half an identity (that would silently change the device id).
  A new identity is written to a temporary directory and renamed into place, so a crash cannot leave half of one.
- A device id stays valid as long as the certificate DER is unchanged; re-issuing the certificate (even for
  the same key) is a new device id and needs re-pairing.

Certificate profile of the Node engine (informative; pinned by `x509-v1.json`): X.509 v3, signature
ECDSA-with-SHA256, subject = issuer = `CN=meshdrop-<first 8 hex of SHA-256(SPKI DER)>` (UTF8String), a 16-byte
random positive serial, validity notBefore `200101000000Z` (UTCTime, as RFC 5280 requires for dates before 2050)
to notAfter `99991231235959Z` (GeneralizedTime, "no expiry"), and one critical `basicConstraints` extension with
`cA` FALSE.

## TLS rules

Implemented in `tls.ts`.

- **TLS 1.3 only** (`minVersion: 'TLSv1.3'`) on every connection: server, pinned client, probe.
- **Server** (TCP 53318 by default): presents the device certificate, requests a client certificate but
  accepts any (self-signed peers cannot pass CA validation). The application decides trust: the client's
  device id (SHA-256 of its certificate DER) must be in the TrustStore for every route except `GET info`.
- **Pinned client** (every transfer request): presents its own certificate, disables CA and hostname
  validation, and on `secureConnect` checks that SHA-256(server certificate DER) equals the expected device
  id. On a mismatch (or no certificate) the socket is destroyed before any application byte is written
  (`pin-mismatch`, never retried). Each request uses a fresh connection.
  In TLS 1.3 the client sends its Certificate and CertificateVerify in its second flight, and Node's
  `secureConnect` fires only after that, so **an impostor server at the peer's address receives our client
  certificate (and with it our device id) before the pin check rejects it**. It learns who is connecting, but
  cannot complete any request or impersonate us (it lacks our key). An engine that can verify the server
  certificate inside the handshake (e.g. a custom `X509TrustManager.checkServerTrusted` on Android, which runs
  before the client flight) should pin there and avoid the disclosure.
- **Probe / pairing** (`GET info`, pairing): TLS 1.3 without pinning and **without a client certificate**,
  so a scan does not reveal who is scanning. The result is only trusted as far as the certificate goes: the
  device id is the hash of the presented certificate, and an `info.deviceId` that disagrees fails the probe.
- The trust store (`<config>/trust.json`, mode 0600) holds `{deviceId, alias, publicKeyPem (SPKI, EC P-256
  only), addedAt}` per device; anything else (a private key PEM, a certificate PEM, another curve) is refused.

## HPKE suite and chunk sealing

Implemented in `crypto/hpke.ts` (RFC 9180 over `node:crypto`) and `chunk.ts`.

| Parameter | Value |
|---|---|
| mode | `mode_auth` `0x02` (sender authenticated by its static key) |
| KEM | DHKEM(P-256, HKDF-SHA256) `0x0010` |
| KDF | HKDF-SHA256 `0x0001` |
| AEAD | AES-256-GCM `0x0002` (16-byte tag appended to the ciphertext) |
| `info` | UTF-8 `"meshdrop/v1 " + sessionId` |
| `enc` | uncompressed SEC1 point (65 bytes), base64 in the Offer |

- One HPKE context per **(session, target)**. The sender runs `SetupAuthS(pkR = receiver's static key,
  info, skS = sender's static key)`; the receiver runs `SetupAuthR(enc, skR, info, pkS)` with `pkS` taken from
  its **trust store**, never from the offer.
- Messages are sealed at an explicit sequence number (random access, so chunks can be resent in any order):
  nonce = `base_nonce XOR I2OSP(seq, 12)` (RFC 9180 section 5.2).

| Message | seq | AAD |
|---|---|---|
| manifest | `0` | UTF-8(`sessionId`) |
| chunk `(fileId, index)` | `((fileId + 1) << 32) \| index` (u64; `fileId`, `index` are u32) | UTF-8(`sessionId`) ‖ u32be(`fileId`) ‖ u32be(`index`) |

  Sequence numbers never repeat within a context, and every ciphertext is bound to its session and position.
- **Chunks:** `CHUNK_SIZE` = 4 194 304 bytes (4 MiB) of plaintext; chunk `i` of a file covers bytes
  `[i * CHUNK_SIZE, min(size, (i + 1) * CHUNK_SIZE))`. A file has `ceil(size / CHUNK_SIZE)` chunks (a 0-byte
  file has none). A sealed chunk is at most `CHUNK_SIZE + 16` bytes. Different plaintext must never be sealed
  under a seq already used in the same context (see Sender algorithm, step 5).
- **Session id:** 16 random bytes, base64url without padding (22 characters `[A-Za-z0-9_-]`).
- **Offer** (the body of `POST offer`):

  ```json
  {"v":1,"sessionId":"<22 chars>","from":"<sender device id>","to":"<receiver device id>","enc":"<base64>","sealedManifest":"<base64>"}
  ```

  `enc` and `sealedManifest` are standard base64 with padding. The receiver opens the manifest and requires
  `manifest.sessionId`, `manifest.from` and `manifest.to` to equal the offer's `sessionId`, `from` and its own
  device id; `offer.from` must also equal the TLS peer's device id.

## Manifest schema

The manifest is the HPKE plaintext at seq 0: UTF-8 JSON, serialized **compactly with keys in this fixed
order** (byte-exactness matters only to the sealing side; receivers may parse with any JSON parser). String
escaping is ECMAScript `JSON.stringify`'s: only `"`, `\`, control characters below U+0020 and lone surrogates
are escaped; everything else is raw UTF-8.

```text
Manifest  = { v: 1, sessionId: string(22), from: deviceId, to: deviceId, createdAt: uint (epoch ms),
              files: FileEntry[], dirs: DirEntry[], text?: string }      // text omitted when absent
FileEntry = { fileId: u32, path: string, size: uint (<= 2^53-1), mime: string, sha256: hex64 (plaintext) }
DirEntry  = { path: string }                                             // empty directories only
```

Rules enforced by the receiver (`422 bad-offer` otherwise): `v` is 1; `fileId`s unique; at most 100 000 files
and 100 000 dirs; `text` at most 1 MiB of UTF-8. Paths are `/`-separated and relative; the receiver
sanitizes every path (`sanitize.ts`): absolute paths, drive letters, NUL and `..` segments are rejected; `\` also
splits segments; empty and `.` segments are dropped; `<>:"|?*`, control characters and lone surrogates become `_`;
Windows-reserved stems (`con`, `nul`, `com1`, ...) get a `_` prefix; at most 32 segments, 240 UTF-8 bytes per
segment (longer names are truncated, keeping an extension of up to 16 bytes) and 3072 bytes in total. A name that
already exists in the inbox becomes `stem (n).ext`; nothing is ever overwritten. The sender numbers files
`0..n-1`; `sha256` is checked by the receiver on `complete` (`422 integrity`).

**Clipboard messages (M3).** A manifest may carry `"clipboard": true` after `text`, only together with `text` and
with no files and no dirs. It marks the text as clipboard content: the receiving app places it on its clipboard
(and shows a notification); it is never opened or executed. When false the field is absent, so manifests without
it serialize exactly as before (all vectors unchanged).

## Endpoints (v1)

Transport: HTTPS/1.1 over mutual TLS 1.3 on TCP 53318. All paths are under `/mesh/v1/`. Every route except
`GET info` requires the peer's certificate to hash (SHA-256 of the DER) to a trusted device id, otherwise the
response is `403 {"error":"untrusted"}`. Error bodies are JSON `{"error": "<code>"}`; 500 never carries
exception text. A session belongs to the device named in its manifest (`from`); any other peer gets
`403 {"error":"forbidden"}` on `chunk`, `complete`, `finish` and `cancel`.

Error codes (the complete set; senders match on status first, the code is informative):

| Status | `error` | Meaning |
|---|---|---|
| 400 | `bad-json` | `offer` body is not valid JSON |
| 400 | `bad-request` | unparsable request URL, or a non-numeric / out-of-format `fileId` or `index` |
| 403 | `untrusted` | the peer's certificate is not in the trust store (every route but `info`) |
| 403 | `forbidden` | `offer.from` is missing or is not the TLS peer, or the session/tombstone belongs to another device |
| 404 | `not-found` | unknown route or method |
| 404 | `unknown-session` | malformed session id, or no such (live) session |
| 409 | `session-conflict` | re-`offer` of a live session with a different HPKE context |
| 409 | `range` | unknown `fileId`, chunk index out of range, or wrong plaintext length |
| 409 | `incomplete` | `complete` with chunks missing (also when the partial data vanished: the file restarts), or `finish` before every file was completed |
| 413 | `too-large` | body over the route's cap (connection closed after the reply) |
| 422 | `bad-offer` | malformed offer or manifest, unsafe path, not addressed to us, wrong sender key |
| 422 | `decrypt` | chunk failed AEAD authentication (nothing recorded) |
| 422 | `integrity` | whole-file SHA-256 mismatch on `complete` (the data is discarded) |
| 507 | `no-space` | ENOSPC while storing a chunk, finalizing a file (`complete`, `finish`), or writing session state (`offer`) |
| 500 | `internal` | anything else |

| Method | Path | Request body | Success | Error statuses |
|---|---|---|---|---|
| GET | `info` | none | `200 {v:1, deviceId, alias, deviceType}` | none (open to any peer) |
| POST | `offer` | `Offer` JSON (`{v, sessionId, from, to, enc, sealedManifest}`), at most 64 MiB | `200 {have: HaveMap}`, or `200 {done: true, files: [path]}` if the session was already finished (see Tombstones) | 400 `bad-json`; 403 `untrusted`, or `forbidden` when `offer.from` is not the peer (checked right after parsing: a JSON object **without** `from` is `403 forbidden`, not 422) or the session belongs to someone else; 409 `session-conflict`; 413 `too-large`; 422 `bad-offer` (non-object JSON, bad `sessionId`, malformed offer or manifest, unsafe path, not addressed to this device, wrong sender key); 507 `no-space`; 500 |
| PUT | `chunk/:sessionId/:fileId/:index` | raw sealed chunk (ciphertext + 16-byte tag), at most `CHUNK_SIZE + 16` bytes | `204` | 400 non-numeric `fileId`/`index`; 403; 404 `unknown-session`; 409 `range` (unknown file, index out of range, wrong plaintext length); 413 body too large (checked on `Content-Length` and while streaming; the connection is closed); 422 `decrypt` (authentication failed, nothing recorded); 507 `no-space` (disk full; partial data kept, `error` event emitted); 500 |
| POST | `complete/:sessionId/:fileId` | none | `200 {path}` (idempotent; `path` is where the file landed, relative to the receiver's inbox root, `/`-separated, e.g. `photos/a (1).jpg`) | 403; 404; 409 `incomplete` (chunks missing, or the partial data was lost and the file restarts) or `range` (unknown file); 422 `integrity` (SHA-256 mismatch; the received data is discarded so the file restarts from scratch); 507 `no-space`; 500 |
| POST | `finish/:sessionId` | none | `200 {files: [path]}` (inbox-relative, as for `complete`); creates the manifest's empty directories, writes the tombstone, emits `received` (with `text` if any), drops the partial session state. Retryable: on a finished session it returns the same `files` with no second `received` | 403; 404; 409 `incomplete` (some manifest file was not completed; session kept); 507 `no-space` (creating directories / the tombstone); 500 |
| POST | `cancel/:sessionId` | none | `204` (idempotent; unknown session is also 204) | 403; 500 |

Notes:

- **Resume.** Repeating `offer` with the same `sessionId` and the same sealed offer returns the current have
  map (`{fileId: [chunk indices]}`) without touching stored data. A repeat whose HPKE context differs from the
  stored one is `409 session-conflict`; an existing session is never re-begun or wiped.
- **Tombstones.** After `finish`, the receiver keeps a record `{from, files}` of the delivered session for at
  least 7 days (it survives restarts). While it exists, `finish` is idempotent (200, same files, no second
  `received`) and a re-`offer` of that `sessionId` (which must still be a valid offer from the same peer; any
  other peer gets 403) answers `200 {done: true, files}` instead of creating a new session, so a lost `finish`
  response can never cause the files to be received twice. Order inside `finish`: create dirs, write tombstone,
  emit `received`, drop partial state.
- **Error events.** Any failure carrying an errno-style code (ENOSPC, EACCES, EIO, ...) emits an `error`
  event with that code; the HTTP reply stays generic (507 `no-space` for ENOSPC, 500 `internal` otherwise).
- **Session ids** are 22 base64url characters; anything else in a path is `404 unknown-session`.
- **Abandoned sessions.** A receiver deletes partial sessions whose state (session dir, `state.json`, progress
  log) was last touched more than 30 days ago when it starts (configurable), and tombstones older than 7 days.
  Senders normally clean up earlier by posting `cancel` (see Sender algorithm, step 7).
- **Paths on the wire** (`complete`, `finish`, `offer` `{done, files}`, and the tombstone) are always relative
  to the receiver's inbox root with `/` separators; a receiver never reveals its absolute directory layout.
- **Receiver events** (not on the wire): `offer`, `progress {fileId, chunks, total}`, `file {fileId, path}`,
  `received {files, text?}`, `error {code}`, `cancelled`, each carrying `sessionId` and `from`. Event paths are
  absolute local paths.

## Sender algorithm / resume

Implemented in `packages/core/src/transfer/send.ts` (`sendTo`, `Outbox`) and `multisend.ts` (`multiSend`).

1. **Manifest.** Items are walked and every file is hashed (SHA-256 of the plaintext) with positional reads;
   each source's `size` and `mtimeMs` are recorded, plus a SHA-256 of every `CHUNK_SIZE` plaintext chunk
   (sender-side only, never on the wire). A `file` item is sent under its base name (an explicitly
   chosen symlink is followed). A `dir` item is walked under its base name with `/`-separated paths; inside the
   walk symlinks and special files are skipped silently (never followed), and every directory that ends up
   with no entries is listed in `dirs`. At most one `text` item per send. `fileId`s are 0..n-1.
2. **Session.** A fresh `sessionId` and HPKE context per target (`createOffer`). With an outbox, the entry
   `{sessionId, target, itemsKey, offer, manifest, sources (path, size, mtimeMs, chunk hashes), ctxExport}` is written to
   `<config>/outbox/<sessionId>.json` atomically with mode 0600 (it holds key material) before any request.
3. **Offer.** `POST offer` with the stored Offer, byte-identical on every resume (a different `enc` would be
   `409 session-conflict`). `200 {have}` gives the chunks to skip; `200 {done: true}` means the receiver already
   finished the session (lost `finish` reply), which is treated as done.
4. **Chunks.** Each missing chunk is read at offset `index * CHUNK_SIZE` (never the whole file), sealed at its
   fixed `(fileId, index)` seq and PUT; 8 requests and 16 MiB of chunks in flight by default. A file is `complete`d as soon as its last missing
   chunk is acknowledged (files with nothing missing, including 0-byte files, are completed directly). Then
   `finish`. A file of exactly N × 4 MiB has exactly N chunks; a 0-byte file has none.
5. **Source changes.** Before the session starts and before every chunk read, each source's size and mtime
   are compared with the recorded values, and every chunk read is checked against its recorded SHA-256 before
   it is sealed; any difference fails the session with `source-changed`. Different plaintext must never be
   sealed under an already-used seq (AES-GCM nonce reuse), and size + mtime alone miss in-place rewrites that
   keep both (`cp -p`, `rsync -t`, `touch -r`, coarse FAT/exFAT/FUSE timestamps). `422 integrity` from
   `complete` is also terminal `source-changed` (the receiver has discarded that file; it is never resealed).
   If only chunks the receiver already holds were rewritten, the resume still completes and the receiver keeps
   the original snapshot the manifest hash describes. Calling `sendTo` again with
   the same items after a source changed supersedes the stale outbox entry with a brand-new session.
6. **Retries.** Network errors, timeouts and any 5xx (including 507) are retried 3 times after 0.5 s, 1 s and
   2 s. 4xx (403/404/409/413/422), TLS pin mismatch and malformed replies (a 2xx with invalid JSON, an
   oversized body) fail at once; `error` carries
   `http-<status> <code>` (e.g. `http-409 session-conflict`), `pin-mismatch`, `bad-response`, `source-changed`
   or the network error message. Each request uses a fresh pinned connection; offer/chunk requests have a 30 s
   idle timeout, `complete`/`finish` 10 min (the receiver hashes whole files before answering).
7. **Outcome.** `done` deletes the outbox entry. `failed` keeps it. Aborting the caller's `AbortSignal` means
   *pause*: the result is `cancelled`, nothing is posted to the receiver (no `cancel`), and the entry is kept
   so `sendTo` with the same items, or `Outbox.resumeAll`, continues from the receiver's have map.
   A session that can never complete is cancelled on the receiver: after a terminal failure (`source-changed`,
   including `422 integrity`, and any 4xx such as `409 session-conflict`), and when an outbox entry is superseded
   by a new session (step 5) or removed by the user, the sender posts `cancel/:sessionId` once, best effort (one
   attempt, 3 s connect and request timeout, every error ignored). Transient failures (network, 5xx) and pause
   never post `cancel`, since those sessions stay resumable.
   `resumeAll(id, resolveTarget)` resumes all entries concurrently; entries whose device cannot be resolved are
   kept and reported as `failed` / `target-unresolved`.
8. **Multi-send.** Items are hashed once; each target gets its own session, keys and outbox entry, all run
   concurrently. One target failing never affects the others; results come back in target order.

## Announce packet

Implemented in `packages/core/src/discovery.ts` (`Discovery`).

Transport: UDP multicast to `224.0.0.168:53318` (TTL 1, link-local), sent every 5 s from every non-internal IPv4
interface (or one chosen interface). Payload: one JSON object, at most 1024 bytes, UTF-8:

```json
{"v":1,"deviceId":"<64 lowercase hex>","alias":"<string, at most 64 chars>","deviceType":"desktop|mobile|headless","port":53318}
```

`port` is the TCP port of the mesh HTTPS server (integer 1-65535). Receivers validate every field strictly and
silently drop anything else (non-JSON, non-object, `v` other than 1, bad `deviceId`/`alias`/`deviceType`/`port`,
oversized). Unknown extra fields are ignored. Packets carrying the receiver's own `deviceId` are ignored.

- **An announce is an unauthenticated hint.** Anyone on the LAN can forge one. Trust is never taken from it:
  the sender is pinned by certificate (device id = SHA-256 of the cert DER) at connect time and must be in the
  TrustStore for any route other than `GET info`.
- **Host.** A peer's address is the UDP source address of the packet, never a field of the payload.
- **Peer table.** Keyed by `deviceId`, at most 256 entries; when full, announces from unknown device ids are
  ignored (live peers are never evicted). `peer` is emitted for a new peer or when host/port/alias/deviceType
  changes, not on a plain refresh. An announced peer not heard from for `ttlMs` (15 s) is dropped with `lost`. Peers added by `probe` are
  `manual`: exempt from expiry (an announce for the same id refreshes them but keeps them manual) until
  `forget(deviceId)` (emits `lost`) or `stop()`.
- **Probe** (manual add, later subnet scan): `GET /mesh/v1/info` over TLS 1.3 without pinning and without a
  client certificate. The peer's device id is the hash of the certificate it presented; if `info.deviceId`
  differs, or `v`/`alias`/`deviceType` are invalid, the probe fails and nothing is emitted. Default timeout 5 s,
  response body capped at 4 KiB.

## M1 pairing and the engine

Implemented in `engine.ts` (`Engine`) and `cli.ts` (`meshdrop`). Not part of the wire protocol; recorded here so
other engines behave the same.

- **Manual pairing** (`pairManual(host, port, alias)`, CLI `meshdrop pair <host[:port]> <alias>`) was the M1
  trust bootstrap. Since M2 the normal way is a QR invite and the hub's signed device list (see "Invites and
  join"); manual pairing stays as a developer fallback and for devices outside any mesh. It opens an unpinned TLS 1.3 connection
  without a client certificate, takes the device id (SHA-256 of the certificate DER) and the certificate's
  public key (stored as SPKI PEM) from what the peer presented, then probes `GET info` (which must agree) and
  adds the device to the trust store under the user-chosen alias. Pairing with one's own device id is refused.
  Pairing is one-directional: the other device must pair back before it accepts our offers. The address is
  remembered in `<config>/manual-peers.json` and re-probed (2 s timeout) on every engine start, so manually
  paired devices are present without multicast.
- **First contact is unauthenticated (trust on first use).** Pairing trusts whatever certificate answers at
  `host:port`: an active man-in-the-middle during `pair` would be trusted in place of the real device, and every
  later pinned connection would faithfully pin the attacker. `meshdrop pair` therefore prints both devices' full
  ids; users should compare them out of band (run `meshdrop id` on the other device and check it shows the id
  `pair` printed, and vice versa) before relying on the pairing. M2's QR pairing carries the id in the QR code
  and removes this step.
- **Targets.** A target is given as a unique prefix (at least 4 hex characters, case-insensitive) of a trusted
  device id; an unknown, ambiguous or malformed prefix is an error before anything is sent. `all` means every
  trusted device currently present in the peer table (empty: nothing is sent, the CLI exits non-zero). A trusted
  device that is not present fails with `offline`. Host and port come from the peer table, the HPKE recipient
  key from the trust store.
- **Outbox.** Every engine send is persisted in `<config>/outbox/` (see Sender algorithm), so a send interrupted
  by `stop()` or a crash is `cancelled`/`failed` and resumable. Nothing resumes automatically on start;
  `resumePending()` (CLI `meshdrop resume`) resumes every entry whose device is trusted and present.
  `listOutbox()` (CLI `meshdrop outbox`) lists the entries; `removeOutbox(sessionId or unique prefix)` (CLI
  `meshdrop outbox rm <prefix>`) deletes one and posts a best-effort `cancel` to its receiver (at the address
  discovery knows, else the recorded one) so the receiver drops the partial data. A send running in the same
  process cannot be removed.
- **Who runs discovery.** Only an engine that runs the receiver server announces and listens for multicast.
  A client-only engine (the CLI's `pair`, `send`, `peers`, `resume`, which run next to a `listen` on the same
  config dir) never announces, since it would advertise a server it does not run; it reaches trusted devices at
  their recorded manual addresses.
- **Trust changes across processes.** A running engine re-reads `trust.json` when the file changes on disk, so a
  device paired by a separate `meshdrop pair` process is accepted by a running `meshdrop listen` at once.
- **Ctrl-C.** The first SIGINT/SIGTERM stops the engine gracefully: hashing of the items is abandoned and
  in-flight sends end `cancelled` (resumable, no `cancel` posted). A second signal exits at once (130 for
  SIGINT, 143 for SIGTERM).
- **Defaults.** Port 53318, inbox `~/Downloads/MeshDrop`, alias = host name (at most 64 characters),
  device type `desktop`.

## M2: the mesh and its hub

Everything below is new in M2. The M1 endpoints, HPKE suite and chunk format are unchanged; on the LAN, devices
still talk directly over pinned mutual TLS.

### Canonical JSON and signatures

Signed JSON is serialized canonically (`mesh/canonical.ts`): object keys sorted by UTF-16 code unit, no
whitespace, strings escaped exactly as `JSON.stringify` does (lone surrogates as `\udXXX`), numbers only as safe
integers (`-0` is `0`), arrays in order. Anything else (fractions, NaN, `undefined`, Buffers, Dates, class
instances) is an error. A signature is ECDSA P-256 / SHA-256 in DER (Java `SHA256withECDSA`), base64, over

    utf8(domain) || 0x00 || payload

where `domain` is printable ASCII (0x21–0x7E) without a NUL. Domains in use: `meshdrop-membership-v1`,
`meshdrop-envelope-v1`, `meshdrop-hub-auth-v1`. Verifiers accept only P-256 public keys.

### Membership list

The hub holds a **mesh root key** (P-256, `<home>/hub/root-key.pem`, separate from its device key). The mesh id
is the hex SHA-256 of the root key's SPKI DER. Every device stores the root public key (its anchor,
`mesh/anchor.pem`) and the newest signed list (`mesh/membership.json`, exactly `{list, sig}`):

    list = { v:1, mesh, version, issuedAt, hub: {deviceId, urls[]}, members: [{deviceId, alias, publicKeyPem, role:'hub'|'member', addedAt}], revoked: [{deviceId, revokedAt}] }
    sig  = sign('meshdrop-membership-v1', canonicalJson(list), rootKey)

Rules: exactly one member has role `hub` and it is `hub.deviceId`; ids are unique; a revoked id is never a
member; at most 256 members; unknown fields are rejected (a new field needs `v` 2). A device accepts a list only
if the signature verifies against its anchor and `mesh` equals the anchor hash. A lower version is ignored
(`stale`), the same version with different content is a fork (rejected), a higher version replaces the current
one. Trust for the receiver API = mesh members (minus revoked) plus manually paired devices that are not revoked.

### Hub link

Devices keep one WebSocket to the hub at `/mesh/v1/hub`: on the hub's mesh port over mutual TLS on the LAN
(pinned: the hub's certificate must hash to `list.hub.deviceId`), or through `list.hub.urls` (`wss://`, CA
validation; tunnels point at the hub's plain-HTTP ingress, `127.0.0.1:53319` only). Handshake, JSON text frames:

    hub    → {t:'hello', v:1, hub, nonce}                                  nonce: 32 random bytes, base64
    device → {t:'auth', deviceId, cert, nonce, sig, lan:[{host,port}], mv}
             sig = sign('meshdrop-hub-auth-v1', hub + '\0' + deviceId + '\0' + hubNonce, deviceKey)
    hub    → {t:'welcome', sig, membership?, directory}
             sig = sign('meshdrop-hub-auth-v1', 'hub\0' + deviceId + '\0' + deviceNonce, hubDeviceKey)

The hub checks `deviceId == sha256(cert)`, the signature, that the cert's key is the member's registered key, and
(on mTLS) that the TLS client certificate is the same device. `membership` is included when the device's `mv` is
older. The device verifies the welcome signature with the hub's member key. Close codes: **4401** authentication
failed (or no auth within 10 s), **4403** revoked or not a member (preceded by `{t:'revoked'}`; the device stops
for good), **4409** replaced by a newer link of the same device. Keep-alive: `{t:'ping'}` every 240 s; the hub
drops a link silent for 510 s. Reconnect backoff 1, 2, 5, 10, 30, 60 s (reset after a minute online).
Hub → device pushes: `{t:'membership', s}`, `{t:'directory', devices:[{deviceId, online, lastSeen, lanAddrs}]}`,
`{t:'held-delivered'|'held-failed', ...}`. After a recovery the hub's id changes: a device then accepts a hello
from another hub id only over an unpinned URL, and only if the welcome carries a newer list (verified against
its anchor) that names that hub.

### Relay envelopes

Over the link, one receiver-API request or response travels as a binary frame (`mesh/envelope.ts`):

    header = {v:1, kind:'req'|'res', id, from, to, method?, path?, status?, contentType?, bodySha256, holdBytes?, sig}
    sig    = sign('meshdrop-envelope-v1', canonicalJson(header without sig), senderDeviceKey)
    frame  = u32be(len(H)) || H || body,   H = utf8(canonicalJson(header)),  len(H) <= 16384

`id` is 16 random bytes (base64url); a `res` repeats its request's `id`. A `req` has `method` GET/POST/PUT and a
`path` of the form `/mesh/v1/<segment>(/<segment>)*` with segments `[A-Za-z0-9_-]+`; a `res` has `status`.
Unknown header fields are rejected. The hub forwards a `req` from `from` (which must be the link it came on) to
`to` (a member other than the sender) unchanged, and forwards back only a `res` signed by that target. Hub-signed
answers (from the hub's own device key): `400 bad-envelope`, `503 offline`, `504 relay-timeout` (600 s),
`507 hub-quota` / `507 hub-no-space`. Senders accept hub-signed answers only with those codes, plus the held
replies below. A receiving device answers each request id once; a repeated id (e.g. a hub replay after a link
drop) gets the cached signed answer, never a second run of the handler. Chunk bodies are HPKE ciphertext, so the
hub never sees file contents.

### Held files

A `req` for an offline target whose offer carries `holdBytes` (the sender's bound on what it will upload) is
stored on the hub (`<home>/hub/held/<to>/<sessionId>/`, frames verbatim) and answered by the hub itself:
offer `200 {have, held:true}` (`have` lists the chunks already stored, so a sender restart re-sends only missing
chunks; each chunk was checked against its `bodySha256` when stored), chunk `204`, complete `200 {held:true}`,
finish `200 {held:true}` (the session is then ready). The sender ends with status `held` and drops its outbox
entry; the hub owns delivery. When the target connects, the hub replays offer, chunks in (fileId, index) order
(skipping chunks the target already has), completes and finish, waiting for each real answer. Success sends the
sender `{t:'held-delivered', to, sessionId, files}` (queued until the sender's next link if it is offline); a 4xx
answer sends `{t:'held-failed', to, sessionId, status, error}`; either way the session is deleted. A 5xx or a link
drop leaves it for the next connect. Limits: quota 20 GiB total (by reserved `holdBytes`), a session storing more
than its `holdBytes` is cut off with `507 hub-quota`, sessions older than 7 days (hub clock) are pruned.

### Invites and join

An owner device creates a single-use invite (valid 5 minutes, at most 5 proof attempts, one live invite per
inviter) and shows it as a QR code:

    meshdrop://join?v=1&s=<16-byte secret, base64url>&i=<inviter id>&r=<mesh id>&l=<host:port>...&h=<hub url>...&e=<expiry, epoch s>

Parameters in exactly this order; `l` and `h` repeat. The joining device proves the secret, bound to itself and
the inviter: `proof = base64(HMAC-SHA256(secret, "meshdrop-join-v1\0" + newDeviceId + "\0" + inviter))`. Only
the enforcing side (inviter or hub) judges expiry, by its own clock.

- **Over the LAN**: `POST /mesh/v1/join` to the inviter over pinned TLS (pinned to `i`), body
  `{deviceId, alias, cert, proof}`; `deviceId` must be the TLS peer and hash `cert`. The route is open to
  untrusted peers. If the inviter is the hub, or its hub link is up, the hub signs the device in and the reply is
  `{status:'member', anchorPem, membership}`; a member forwards it as `{t:'join', reqId, newMember}` and gets
  `{t:'join-result', reqId, ok, membership|error}` (any member may add a device). Otherwise the reply is
  `{status:'provisional', anchorPem, inviterKeyPem}`: the inviter trusts the device locally and sends the join
  on its next hub link; the device fetches the signed list later with `GET /mesh/v1/membership` from the inviter.
- **Over the internet**: the first message on the hub link is `{t:'join', deviceId, cert, alias, proof, inviter,
  nonce, sig, lan}` (signature as for `auth`). The hub must enforce the invite: its own, or one a member
  registered with `{t:'invite', secret}`. Success continues as an authenticated link whose welcome carries
  `membership` and `anchorPem`; failure is `{t:'join-failed', error}` and close 4403.
- **The joining device stores nothing** until the anchor's hash equals the invite's mesh id, the list verifies
  against it, and the list contains the device.

`GET /mesh/v1/info` now includes `mv`, the device's list version (0 if it is not in a mesh).
`GET /mesh/v1/membership` returns the signed list to trusted peers. Join error codes: `bad-proof`, `expired`,
`used`, `burned`, `unknown`, `refused`, `revoked`, `no-mesh`, `bad-request`.

### Revocation and propagation

The hub revokes a device by publishing a new list without it and with it under `revoked`. Online devices get the
list at once; the revoked device gets `{t:'revoked'}` + 4403, stops its hub link for good, deletes its `mesh/`
directory and keeps its identity. While the hub is unreachable, a device that sees a mesh peer on the LAN fetches
`info`, and if `mv` is newer pulls `GET /mesh/v1/membership` and accepts it (still only if it verifies against
its own anchor).

### Recovery file

`meshdrop hub recovery-export` writes `{v:1, kdf:'scrypt', N:131072, r:8, p:1, salt, nonce, ct}` (base64
fields): AES-256-GCM, key = scrypt(NFC(passphrase), salt, 32), AAD `utf8('meshdrop-recovery-v1')`, plaintext
`canonicalJson({rootKeyPem, membership})`. Import accepts exactly N=131072, r=8 and p 1–4, requires at least 10
code points after NFC, and verifies the membership against the file's own root key. On a fresh device the import
makes it the hub: the old hub id is revoked, this device becomes the `hub` member, and the list is re-signed with
a higher version.

### Engine behaviour (M2)

- A home with `hub/root-key.pem` runs the hub (link, directory, relay, held store, invites, ingress
  `127.0.0.1:53319`); every serving device in a mesh runs a hub link — the hub too, over loopback to itself, so it
  can send and receive relayed like any device.
- `send()` picks per target: LAN when the device is known on the LAN (discovery, or a directory address that
  answers a probe within 2 s); else the relay if the hub link is up and the target is online; else held on the
  hub; else `failed: offline`. A LAN attempt that fails for a transient reason resumes the same session over the
  hub once.
- Mesh events on the engine's `event` channel: `{source:'mesh', type: 'online' | 'offline' | 'membership' |
  'directory' | 'revoked' | 'joined' | 'held-delivered' | 'held-failed'}`.
- A separate `meshdrop invite` / `join` / `hub revoke` process works next to a running `listen` on the same home:
  the invite is shared through `invite.json`, a join's `mesh/` files are picked up, and a revoke is handed to the
  running hub through `hub/requests/`.

### Wire details for other engines (M2)

- **Envelope `id`**: 16 random bytes as unpadded base64url (22 characters, `^[A-Za-z0-9_-]{22}$`). Header JSON at
  most 16384 bytes; `contentType` printable ASCII up to 128 chars; `holdBytes` a non-negative safe integer and
  only on a `req`.
- **`verifyDomain` rules**: returns false (never throws) unless the domain is non-empty printable ASCII, the
  signature is standard padded base64 that decodes to a DER ECDSA signature, and the key is an EC P-256 public
  key; an empty signature is false.
- **Hub link handshake limits**: `lan` at most 8 entries `{host (1–255 printable ASCII), port 1–65535}`; `cert`
  base64 of at most 8192 characters; `proof` at most 128 characters; `alias` 1–64 characters, no C0/DEL/C1
  controls. `hello` also carries `hv`, the hub's list version; a device whose list is at least that new adds
  `membership` (its signed list) to `auth`/`join`, and the hub adopts a root-verified list newer than its own:
  members of both lists, revocations of both (a revocation wins), itself as hub, any other hub id revoked,
  version = max(both) + 1. `{t:'ping'}` is answered `{t:'pong'}`.
- **Revocation proof**: `{t:'revoked', s}` carries the hub's current signed list. A device drops its mesh state
  only if `s` verifies against its anchor, is at least as new as its own list and does not list it; a bare or
  unverifiable notice (or a 4403 close without one) only stops the link (client state `refused`).
- **Held accounting**: `holdBytes` is compared with the hub's stored bytes, which are the encoded frames
  (`u32 + header + body`) of the offer and of every stored request, a re-stored request replacing its old size.
  Hub-signed replies for held sessions: offer `200 {have, held:true}` (re-offer: the same; another offer body
  under the same id: `409 session-conflict`; another sender: `403 forbidden`); chunk `204`; complete/finish
  `200 {held:true}`, also when repeated after finish; anything else after finish (a chunk, a cancel)
  `409 held-finished`; cancel before finish `204` (session deleted); a quota or disk failure `507 hub-quota` /
  `507 hub-no-space` (session deleted; senders treat these as final for this attempt but keep their outbox
  entry); an unexpected failure `500 internal`. A sender that resumes an interrupted held upload without
  `holdBytes` gets the same held replies and continues it as held.
- **Held notices**: `{t:'held-delivered', to, sessionId, files}` with `files` the receiver's inbox-relative
  paths from its finish reply; `{t:'held-failed', to, sessionId, status, error}` (`error` `expired` with status
  410 when the 7-day TTL pruned it). Held sessions to or from a revoked device are deleted at revocation.
- **Replay**: a device answers a repeated request id from its cache of signed answers; if the answer was evicted
  it runs the request again (all receiver routes are idempotent); a request from a sender not in its list gets a
  signed `403 {"error":"untrusted"}`.
- **Member join messages**: `{t:'invite', secret, ttlMs}` registers the member's live invite (16-byte secret,
  base64url; the hub keeps it at most `min(ttlMs, 5 min)` on its own clock; re-registering a known secret
  changes nothing). `{t:'join', reqId, newMember: {deviceId, alias, publicKeyPem}}` (`reqId`
  `^[A-Za-z0-9_-]{1,32}$`) → `{t:'join-result', reqId, ok:true, membership}` or `{..., ok:false, error}`; it
  also burns the member's registered invite. When the hub admits a device with a member's invite it sends that
  member `{t:'invite-used'}`, so the invite cannot be redeemed twice.
- **Recovery versions**: an imported list gets version `old + 1`; devices whose list is newer than the export
  hand it over on their next link and the hub adopts it (above).

### Running the hub

The simplest hub is the desktop app: Mesh → "Create a mesh on this PC", with "Start MeshDrop when I log in"
and "Keep running in the tray" on (Settings). It serves the mesh while you are logged in.

To keep the hub up without a session, run the CLI instead. On the hub PC: `meshdrop hub init [--url
wss://<tunnel>/mesh/v1/hub]`, then run `meshdrop listen` permanently as a systemd user service:

    install -Dm644 packaging/systemd/meshdrop.service ~/.config/systemd/user/meshdrop.service
    systemctl --user daemon-reload
    systemctl --user enable --now meshdrop.service
    loginctl enable-linger "$USER"     # keep it running when you are logged out

The unit runs `/usr/bin/meshdrop` from the .deb. From a source checkout, put a `meshdrop` launcher in
`~/.local/bin` (e.g. `exec node /path/to/meshdrop/packages/core/src/cli.ts "$@"`) and change `ExecStart` to
`%h/.local/bin/meshdrop listen --device-type headless`. When the service and the desktop app share a config
home, the app sees the service's `listen.pid` (and checks that the service answers on that port with this
device's certificate) and runs client-only: the service receives and serves the hub; the app sends to devices
it can reach on the LAN (announced or paired), not through the hub, and mesh admin actions (create, revoke,
hub URLs, recovery import) go through the CLI. If the app is already receiving, `meshdrop listen` exits
quietly instead of fighting it.

Add devices with `meshdrop invite` (QR) and `meshdrop join <uri>` on the new device (or the Mesh page); list
them with `meshdrop members`. Export the recovery file once and keep it offline.

## Guest tier (LAN, M5a)

A browser on the LAN talks to the owner device's guest server: plain HTTP (browsers reject the devices'
self-signed certificates), default port **53320**, gated by a one-time token. Not part of the device
protocol; any engine may implement it.

- **Token**: 16 random bytes, base64url (22 characters), in the QR as `http://<lan ip>:<port>/g/<token>`.
  Compared in constant time. One live session per device; it ends after its length (owner's choice,
  5 min to 24 h, default 1 h), when the owner ends it, or when a new one opens. Ended tokens answer
  `410 {"error":"expired"}`.
- **One browser**: `GET /g/<token>` by the first browser sets `mdg=<32 random bytes, base64url>; Path=/g;
  HttpOnly; SameSite=Strict`. Without that cookie the token answers `410 used`.
- **API** (`/g/api/…`): the token in `X-Guest-Token` plus the cookie. A custom header means a page on another
  site cannot call it without a CORS preflight, which is never granted. Downloads also take `?t=<token>`
  (a plain link cannot send headers), still with the cookie. No token at all: `404`.

| Route | Answer |
|---|---|
| `GET /g/<token>` | the page; `410` used/expired (text) |
| `GET /g/app.js`, `/g/app.css` | page assets |
| `GET /g/api/session` | `{expiresAt, owner}` |
| `GET /g/api/shared` | `[{id, name, size}]` |
| `GET /g/api/shared/<id>` | the file; `Content-Disposition: attachment; filename*=UTF-8''…`; one `Range` |
| `POST /g/api/offers` | `{files:[{name, size, type?, thumb?}], text?}` → `201 {id, status:"pending"}` |
| `GET /g/api/offers/<id>` | `{status: pending\|accepted\|rejected\|done, files:[{name, size, received}]}` |
| `PUT /g/api/offers/<id>/<i>?offset=N` | one slice → `{received}` |

- **Accept first**: nothing is stored until the owner accepts. Writes before that get `409 not-accepted`;
  after a reject or the end of the session, `410 rejected`.
- **Slices**: at most 4 MiB (`413`), written exactly at the stored offset; any other offset gets
  `409 {"error":"offset", received}`, which is how a cut upload resumes. Bytes past the declared size get
  `400 too-large`.
- **Limits**: 1000 files and 64 KiB of text per offer; names must pass the relative-path rules (`400
  bad-offer`); a thumbnail is a `data:image/(png|jpeg|webp);base64,` URL of at most 48 KiB; at most 4
  unanswered offers (`429 too-many`).
- **Storage**: partial data under `<home>/guest-partial/`; a complete file moves into the inbox under a free
  name (`x (1).txt`), never over an existing file.
- **Every response**: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy:
  no-referrer`, `Content-Security-Policy: default-src 'self'; img-src 'self' data: blob:; style-src 'self';
  script-src 'self'; frame-ancestors 'none'`. Anything outside `/g/` is `404`.

## Internet guest links (M5b)

Served by the hub on its loopback ingress (what a tunnel points at), under `/l/`. The link is
`https://<hub host>/l/<id>#k=<key>`: `id` is 16 random bytes and `key` 32, both base64url. The key never
reaches the hub on a download; the hub stores `SHA-256(key)` only, to check uploads. Vectors:
`protocol/vectors/link-v1.json`.

- **Sealing** (AES-256-GCM, 4 MiB chunks): `nonce = u32be(file) ‖ u64be(chunk)`;
  `AAD = utf8("meshdrop-link-v1") ‖ 0x00 ‖ utf8(id) ‖ 0x00 ‖ u32be(file) ‖ u64be(chunk) ‖ u8(last)`;
  each chunk is `ciphertext ‖ tag`. An empty file is one empty last chunk.
- **Reserved file indexes:** the manifest `{v:1, files:[{name, size, type?}], text?}` is file `0xffffffff`,
  chunk 0, last. An upload offer (the M5a offer JSON) is file `0xfffffffe`. Upload slices of offered file
  `i` are file `0x80000000 + i`, chunk `offset / 4 MiB`, last when the slice reaches the declared size.
- **Limits:** expiry from 1 h to 30 days; optional password checked by the hub (scrypt N=2^15 r=8 p=1);
  5 wrong passwords per 10 min, then `429 throttled`.
- **Download cap:** each `open` counts one, and the cap is never exceeded under concurrency
  (`410 used-up`).
- **Removal:** revoke deletes the link (`404`); expired links answer `410 expired` and are pruned.
- **Quota:** 10 GiB total by default (`507 quota` at creation).

| Route | Answer |
|---|---|
| `GET /l/<id>`, `/l/app.js`, `/l/app.css` | the page |
| `GET /l/<id>/api/info` | `{needsPassword, allowUploads}` |
| `POST /l/<id>/api/open` | `{password?}` → `{session, allowUploads}` (a session lasts 1 h) |
| `POST /l/<id>/api/key` | `X-Link-Key`: only to send files back; checked against the stored hash |
| `GET /l/<id>/api/manifest`, `/api/chunk/<f>/<n>` | sealed bytes (`X-Link-Session`) |
| `POST /l/<id>/api/offers`, `GET …/offers/<oid>`, `PUT …/offers/<oid>/<i>?offset=N` | uploads, as M5a but sealed; the owner accepts each |

Same response headers as the LAN guest tier, plus `Strict-Transport-Security` behind a tunnel
(`X-Forwarded-Proto: https`).

## LocalSend v2 interop (M6)

MeshDrop speaks LocalSend protocol v2 to LocalSend apps; between MeshDrop devices the MeshDrop
protocol is always used.

- **Discovery:** UDP multicast JSON on `224.0.0.167:53317`. We answer a peer's announce with
  `POST /api/localsend/v2/register` to it, or a multicast reply with `announce:false`. Peers expire
  after 60 s of silence.
- **Fingerprint:** over HTTPS, SHA-256 of the certificate (hex). For MeshDrop that is the device id.
  When sending, the peer's certificate must match the fingerprint it announced.
- **Receiving** (HTTPS port 53317, our device certificate, TLS 1.2+):
  - one session at a time, `409` otherwise;
  - `prepare-upload` is answered only after the owner accepts: `403` if declined or after 120 s;
  - `text/*` files with a `preview` are messages: no upload, and `204` when nothing else is offered;
  - file names follow the relative-path rules and land in the inbox under free names;
  - `cancel` drops the partial data.
- **Sending:** `prepare-upload` with our info, then one `upload` per file token; `403` is reported as
  declined, `409` as busy.

## Folder sync (M8a)

LAN only: these routes exist on the TLS receiver, never on the relay. A device answers only the partners it ticked (others: `403 {"error":"not-a-sync-partner"}`).

| Route | Answer |
|---|---|
| `GET /mesh/v1/sync/index?f=<name>` | `{v:1, files:[{rel, size, mtime, hash}]}` (sha256 hex; mtime in whole ms) |
| `GET /mesh/v1/sync/file?f=<name>&rel=&hash=&offset=&len=` | Raw bytes, `len` at most 4 MiB; `409 changed` if the file no longer has `hash` |
| `POST /mesh/v1/sync/poke?f=<name>` | `204`; the partner pulls soon (without `f`: every folder shared with the caller) |

Folders are matched by name (`f`, 1–64 characters, no `/`); `404 no-such-folder` if this device has none by that name. A request without `f` (a 0.3.0 partner) uses the first folder shared with the caller.

**Rounds are pull only.** Each side fetches the partner's index and decides each path against the base (the hash both last agreed on, kept per partner):

- equal → agree;
- only the partner changed → take it (download and verify the hash, or delete);
- only we changed → keep;
- both changed:
  - a change beats a delete;
  - between two changes, the newer mtime wins (tie: the larger device id), and only the losing side renames its copy to a conflict copy.

A file removed by a round (deleted on the partner, or replaced by its newer version) moves to `Deleted/<same path>` at the top of the synced folder, under a free name; that folder is never synced and never emptied automatically.

Never synced: the top-level `Deleted` folder, names starting `.meshdrop-`, `*.part`, `~$*`, `.~lock.*`, `.DS_Store`, `Thumbs.db`, `desktop.ini`; symlinks and special files.

## Photo backup (M8b)

A send whose manifest has `"backup": true` (after `clipboard` in canonical order) is filed by the receiver in its backup folder, `<backupDir>/<sender name>/`, under free names, instead of the inbox. Receivers that do not know the flag treat it as a normal send.

## Notes for other engines (M4 Android)

Not part of the protocol; platform constraints found while specifying it.

- **Static ECDH in AndroidKeyStore.** HPKE mode_auth needs ECDH with the device's long-term P-256 key on both
  sides. AndroidKeyStore supports key agreement (`KeyProperties.PURPOSE_AGREE_KEY`, `KeyAgreement "ECDH"`) only
  from **API 31**. On API 26-30 the identity key cannot both live in the keystore and do HPKE: use a software
  P-256 key there (stored encrypted, e.g. wrapped by a keystore AES key), or raise minSdk to 31.
- **TLS 1.3** is in the platform TLS stack only from **API 29**. Since every connection is TLS 1.3 only, API
  26-28 need a bundled Conscrypt provider (or minSdk 29).
- **Client-certificate disclosure** before the pin check: see TLS rules (pin inside the handshake if you can).
- **Certificates:** any self-signed P-256 certificate works (see Identity); the device id is SHA-256 of
  whatever DER the platform produced, so it must be stored and re-presented byte-identically forever.

What the M4a Java engine (`apps/android/engine`) chose:

- **minSdk 29**: platform TLS 1.3 (Conscrypt), no bundled provider.
- **Identity key**: a software P-256 key (HPKE needs raw ECDH), stored PKCS#8 sealed with an AES-256-GCM key
  in AndroidKeyStore; the certificate is the Node profile, built by the engine (`identity/X509.java`).
- **Pinning inside the handshake**: the pinned client checks the server certificate in
  `X509ExtendedTrustManager.checkServerTrusted`, before its own certificate is sent.
- **HTTP**: Content-Length or chunked bodies; head at most 16 KiB / 100 headers (431 otherwise); 30 s idle
  timeout; 64 concurrent connections. A request with `Connection: keep-alive` whose body was read and whose
  reply is 2xx keeps its connection for the next request (10 s to send its head); anything else is
  `Connection: close`. Senders on both engines keep idle pinned connections per peer for 4 s and reuse them.
- **Received files**: partial data in app storage; finished files are published to MediaStore
  `Download/MeshDrop/<path>`. Empty folders are created where the platform allows it (Android 11+).
- **Pause receiving**: offers get `503 {"error":"paused"}`, like the desktop.

What the M4b Java engine implements of M2 (the phone is a **member only**):

- **Implemented**: canonical JSON and domain signatures; the membership list, its store
  (`mesh/anchor.pem`, `mesh/membership.json`, the same files as Node) and composite trust (members first,
  then manually paired devices, never a revoked one); redeeming invites over the LAN (`POST join`, including
  `provisional` completed later through `GET membership`) and through the hub (`{t:'join'}`); the hub link
  (hello/auth/welcome, pings, liveness, backoff, the hub's LAN address pinned first, then the list's URLs);
  relay envelopes both ways with the replay cache; held sends (`holdBytes` on the offer); revocation on a
  verified notice only (a bare refusal just stops the link); LAN pull of a newer list while the hub is
  unreachable; `GET /mesh/v1/membership` and `mv` in `GET info`.
- **Not implemented** (stays on the PC): being the hub, creating a mesh, invites (no `POST join` handler
  and no InviteBook: the phone never enforces an invite), revocation, hub URLs, recovery.
- **WebSocket**: an own RFC 6455 client (no library is available offline and `java.net.http` is missing on
  Android); messages up to the hub's frame limit (64 MiB + 64 KiB).
- **Invite links**: `meshdrop://join?…` is an intent filter; opening one only pre-fills the join box, the
  user confirms. There is no in-app QR scanner.

## Bluetooth links (btmux v1, M14)

When two trusted devices share no network, they can talk over one Bluetooth RFCOMM connection (service
UUID `6d657368-6472-6f70-0001-000000000001`, secure/bonded sockets only). The link carries a byte-stream
multiplexer. Each side opens two local TCP listeners on `127.0.0.1:<ephemeral>` per link (normal and
priority). A connection to either becomes a mux stream; the far side connects that stream to its own
mTLS mesh port and nothing else (never the guest, LocalSend, hub ingress or handoff ports). Everything
inside the stream is the normal pinned-mTLS mesh protocol, so trust is decided exactly as on the LAN.

Frame (big-endian): `u8 type | u32 stream | u32 len | payload[len]`, `len <= 16384`. A reader closes the
link on an unknown type or an oversized frame.

| type | name | payload |
|---|---|---|
| 0 | HELLO | UTF-8 JSON `{"v":1,"id":"<deviceId>"}`; each side sends it once, as its first frame |
| 1 | OPEN | `u8 flags` (bit0 = priority) |
| 2 | DATA | bytes |
| 3 | END | empty; half-close: the sender sends no more DATA on this stream |
| 4 | CREDIT | `u32` bytes the receiver has written to its local socket |
| 5 | PING | empty; answered with PONG |
| 6 | PONG | empty |
| 7 | RESET | empty; abort the stream both ways at once (no RESET is sent back) |

- Stream ids: the side that dialled the RFCOMM link uses odd ids, the other side even ids, starting at 1
  and 2. An OPEN with the wrong parity, id 0, or an id in use closes the link. Frames for an unknown
  stream are ignored.
- A stream is gone when both sides have sent END, or after a RESET.
- Flow control: a sender may have at most 256 KiB of DATA per stream not yet returned by CREDIT.
- Writer order: control frames (HELLO, OPEN, CREDIT, RESET, PING, PONG) first, then priority streams,
  then the other streams round-robin. DATA frames carry at most 4 KiB so live sound interleaves with a
  running transfer. END follows the stream's queued DATA.
- Keepalive: PING every 15 s; a link with nothing received for 45 s is closed.
- Filler: the Android side is the Bluetooth central, and the far side only gets send slots while it
  transmits. While a stream has received DATA in the last 5 s, Android sends a frame at least every
  10 ms: when nothing else is queued, an empty CREDIT (`u32` 0) on stream 0, ignored as an unknown stream.
- HELLO `id` must be 64 lowercase hex characters. It is an unauthenticated claim, used only to map the
  Bluetooth address to a device; the link manager closes a link whose id is not a trusted device.
- When two links to the same device exist, the one dialled by the device with the lower deviceId stays.

## Test vectors

Frozen files in `protocol/vectors/`. A conforming engine must reproduce `hpke-auth-p256.json`,
`chunk-v1.json`, `canonical-v1.json`, `envelope-v1.json` (except the randomized signatures, which must verify),
`membership-v1.json`, `invite-v1.json`, `recovery-v1.json` and `btmux-v1.json` byte for byte. `x509-v1.json` pins only the certificate profile the Node engine emits (a
regression test for this implementation); other engines need not emit it, only accept it (see Identity).

| File | Pins | Checked by |
|---|---|---|
| `hpke-auth-p256.json` | RFC 9180 test vectors for mode_auth with DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-128-GCM and AES-256-GCM: shared secret, key schedule (key, base_nonce, exporter secret) and sealed messages at successive seqs | `packages/core/test/hpke.test.ts` |
| `chunk-v1.json` | MeshDrop sealing: fixed sender/receiver/ephemeral scalars, `info`, the exact manifest JSON bytes, `enc`, the sealed manifest (seq 0), one sealed chunk (seq/AAD layout above) | `packages/core/test/chunk.test.ts` |
| `canonical-v1.json` | Canonical JSON strings for edge-case inputs, and one domain-separated signature (fixed key, signed-message bytes) | `packages/core/test/canonical.test.ts` |
| `membership-v1.json` | A signed membership list: fixed root key, the list, its canonical bytes, a verifying signature | `packages/core/test/membership.test.ts` |
| `envelope-v1.json` | A relay envelope: fixed sender key, canonical unsigned header, frame bytes, a verifying signature | `packages/core/test/envelope.test.ts` |
| `invite-v1.json` | An invite URI and the join proof for fixed values | `packages/core/test/invite.test.ts` |
| `recovery-v1.json` | A recovery file with fixed salt/nonce and production scrypt parameters, its NFC and NFD passphrases and plaintext | `packages/core/test/recovery.test.ts` |
| `btmux-v1.json` | Bluetooth link frames: each frame type encoded byte for byte, their concatenation (decoded in any split) and two frames a reader must reject | `packages/core/test/btmux.test.ts`, `BtLinkTest.java` |
| `x509-v1.json` | The Node engine's certificate profile: the TBSCertificate bytes for a fixed key, serial and CN (the ECDSA signature is randomized, so only the TBS is pinned). Informative for other engines | `packages/core/test/identity.test.ts` |

Provenance of `hpke-auth-p256.json`: the two entries with `mode == 2 && kem_id == 16 && kdf_id == 1 &&
aead_id in (1, 2)` of the CFRG HPKE test vectors,
`https://github.com/cfrg/draft-irtf-cfrg-hpke/blob/5f503c564da00b0687b3de75f1dfbdfc4079ad31/test-vectors.json`
(commit `5f503c564da00b0687b3de75f1dfbdfc4079ad31`, the latest commit touching that file; the upstream file's
SHA-256 is `61fc662f01996cd06d713dacf5e133167bd309a1f329442d53f1e21a47b3ede6`), copied field for field (only the
entries' key subset: `mode, kem_id, kdf_id, aead_id, info, skEm, pkEm, skRm, pkRm, skSm, pkSm, enc, shared_secret,
key, base_nonce, exporter_secret, encryptions`). SHA-256 of the committed file:
`66bfe56f3d6b0885ef3f46a45ce8bab258a7be9885f046a49af27f8c38357a62`. The aead_id 1 entry is the RFC 9180 A.3.3
vector (DHKEM(P-256), AES-128-GCM, Auth); the aead_id 2 entry (AES-256-GCM, our suite) is only in the CFRG file.
