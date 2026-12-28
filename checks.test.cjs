'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
process.argv.push('--loopback-test');
const { valid, createShare } = require('./share.cjs');
test('Only explicit game controls are accepted', () => {
  const allowed = [87, 65, 83, 68, 69, 86, 32];
  for (let key = 0; key < 256; key++) {
    assert.equal(valid([60, key, 0]), allowed.includes(key));
    assert.equal(valid([61, key]), allowed.includes(key));
  }
  for (const packet of [
    false,
    null,
    'text',
    [],
    {},
    [50, 123],
    [60, 87, 1],
    [60, 69, -1],
    [61, 86, 0],
    [74, 2],
    [75, 255, 1, 1, 2, 3, 4],
    [72, 0, 0, 0, 0, 0],
    [51, 10],
  ])
    assert.equal(valid(packet), false);
  assert.ok(valid([74, 0, 128, 0, 128, 12, 0, 1, 0]));
  assert.ok(valid([75, 136, 255, 0, 128, 0, 128]));
});
test(
  'Guest session is isolated, authenticated, exclusive and revocable',
  { timeout: 8000 },
  async (t) => {
    let ready;
    const first = new Promise((resolve) => (ready = resolve)),
      events = [];
    const share = createShare({
      readyState: 1,
      send(raw) {
        const m = JSON.parse(raw);
        events.push(m);
        if (m.link) ready(new URL(m.link));
      },
    });
    t.after(() => share.stop());
    const link = await first;
    assert.equal(link.hostname, '127.0.0.1');
    for (const suffix of [
      '/health',
      '/engine',
      '/share.cjs',
      '/runtime/Game.log',
      '/../server.cjs',
      '/package.json',
    ]) {
      const res = await fetch(link.origin + suffix);
      assert.equal(res.status, 404);
    }
    const endpoint = 'ws://' + link.host + '/join';
    function open(token) {
      const ws = new WebSocket(endpoint, { origin: link.origin });
      ws.on('open', () => ws.send(token));
      return ws;
    }
    const token = link.hash.slice(1);
    assert.equal((await once(open('invalid'), 'close'))[0], 4403);
    const bad = open(token);
    await once(bad, 'message');
    bad.send('[60,27,0]');
    assert.equal((await once(bad, 'close'))[0], 4400);
    const player = open(token);
    await once(player, 'message');
    assert.equal((await once(open(token), 'close'))[0], 4409);
    player.send('[60,87,0]');
    const frame = once(player, 'message');
    share.frame(Buffer.from([1, 0, 0, 0, 0, 0]));
    assert.ok((await frame)[1]);
    const closed = once(player, 'close');
    share.stop();
    await closed;
    assert.equal(share.closed, true);
    assert.deepEqual(
      events.filter((x) => x.type === 'input').map((x) => x.keys),
      [[60, 87, 0]],
    );
  },
);
test('Only named visual modes can change rendering options', () => {
  const { streamArgs, selectMode } = require('./quality.cjs');
  assert.equal(selectMode('constructor'), 'smooth');
  assert.equal(selectMode('detail --extra'), 'smooth');
  assert.equal(selectMode(null), 'smooth');
  for (const [mode, w, h, fps] of [
    ['smooth', 1920, 1080, 100],
    ['detail', 2560, 1440, 72],
    ['remote', 1920, 1080, 60],
  ]) {
    const args = streamArgs(mode);
    assert.ok(args.includes('-ResX=' + w) && args.includes('-ResY=' + h));
    assert.ok(args.includes('-PixelStreamingWebRTCFps=' + fps));
    assert.ok(args.includes('-PixelStreamingUseMediaCapture=false'));
    assert.ok(args.some((v) => v.endsWith('t.MaxFPS ' + fps)));
  }
});
