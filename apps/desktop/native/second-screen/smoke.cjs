// Tests the bridge used by Electron against a temporary profile and a synthetic tablet.
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const tls = require('node:tls');

const addon = require(resolve(process.argv[2]));
const dispatch = (request) => JSON.parse(addon.dispatch(JSON.stringify(request)));
function command(request) {
  const response = dispatch(request);
  assert.equal(response.ok, true, response.error);
  return response.value;
}

const home = mkdtempSync(join(tmpdir(), 'meshdrop-native-screen-'));
const options = { mode: 'extend', wifi: true, usb: false };
const hello = () => {
  const name = Buffer.from('Synthetic test tablet');
  const header = Buffer.alloc(18);
  header.write('SMON');
  header[4] = 4;
  header.writeUInt16BE(960, 5);
  header.writeUInt16BE(640, 7);
  header.writeUInt16BE(160, 9);
  header[17] = name.length;
  return Buffer.concat([header, name, randomBytes(16)]);
};

async function pairAfterCheckingCode(delay) {
  const code = command({ op: 'status' }).code;
  assert.match(code, /^\d{6}$/);
  const socket = tls.connect({ host: '127.0.0.1', port: 52020, rejectUnauthorized: false });
  socket.setTimeout(18_000, () => socket.destroy(new Error('pairing protocol timed out')));
  await once(socket, 'secureConnect');
  const fingerprint = createHash('sha256').update(socket.getPeerCertificate().raw).digest();
  assert.equal(code, String(fingerprint.readUInt32BE(0) % 1_000_000).padStart(6, '0'));
  await sleep(delay);
  const pending = once(socket, 'data');
  socket.write(hello());
  assert.equal((await pending)[0][0], 1);

  let pairing;
  for (let tries = 0; tries < 20 && !pairing; tries++) {
    pairing = command({ op: 'status' }).pairing;
    if (!pairing) await sleep(20);
  }
  assert.equal(pairing?.name, 'Synthetic test tablet');
  assert.equal(dispatch({ op: 'pair', id: 'expired-request', decision: 'always-allow' }).ok, false);
  const answer = once(socket, 'data');
  command({ op: 'pair', id: pairing.id, decision: 'deny' });
  assert.equal((await answer)[0][0], 2);
  socket.destroy();
}

(async () => {
  try {
    command({ op: 'start', home, options });
    await pairAfterCheckingCode(11_000);
    command({ op: 'stop' });
    assert.equal(command({ op: 'status' }).running, false);
    command({ op: 'start', home, options });
    assert.match(command({ op: 'status' }).code, /^\d{6}$/);
    assert.throws(() => readFileSync(join(home, 'second-screen', 'trusted-tablets.json')), { code: 'ENOENT' });
    console.log('Native pairing code, delayed hello, explicit denial, and restart verified.');
  } finally {
    command({ op: 'stop' });
    rmSync(home, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
