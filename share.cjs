'use strict';
// Only this guest server is ever forwarded. The game and its signalling endpoint stay on loopback.
const http = require('node:http'),
  path = require('node:path'),
  fs = require('node:fs'),
  crypto = require('node:crypto');
const { forward } = require('./transport.cjs'),
  { WebSocketServer } = require('ws');
const loop = '127.0.0.1',
  local = process.argv.includes('--loopback-test');
const send = (s, m) => {
  if (s?.readyState === 1) s.send(JSON.stringify(m));
};
const resources = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css'],
  '/player.js': ['player.js', 'application/javascript'],
  '/house.svg': ['house.svg', 'image/svg+xml'],
  '/cover.jpg': ['cover.jpg', 'image/jpeg'],
};
function valid(m) {
  if (!Array.isArray(m) || m.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return false;
  switch (m[0]) {
    case 60:
    case 61:
      return (
        m.length === (m[0] === 60 ? 3 : 2) && !m[2] && [87, 65, 83, 68, 69, 86, 32].includes(m[1])
      );
    case 74:
      return m.length === 9 && m[1] === 0 && m[2] === 128 && m[3] === 0 && m[4] === 128;
    case 75:
      return (
        m.length === 7 &&
        m[3] === 0 &&
        m[4] === 128 &&
        m[5] === 0 &&
        m[6] === 128 &&
        ((m[1] === 136 && m[2] === 255) || (m[1] === 120 && !m[2]))
      );
    default:
      return false;
  }
}
function createShare(owner) {
  let bridge,
    visitor,
    agent,
    origin,
    expiry,
    heartbeat,
    closed = false,
    awaitKey = true,
    asked = 0,
    lastPong = 0;
  const token = crypto.randomBytes(24).toString('hex');
  const wss = new WebSocketServer({ noServer: true, maxPayload: 180, perMessageDeflate: false });
  const info = (state, extra = {}) => send(owner, { type: 'share', state, ...extra });
  const stop = (reason = 'off') => {
    if (closed) return;
    closed = true;
    clearTimeout(expiry);
    clearInterval(heartbeat);
    for (const c of wss.clients) c.terminate();
    bridge?.close();
    bridge?.closeAllConnections();
    agent?.kill();
    info(reason);
  };
  function live(url) {
    origin = url;
    info('ready', { link: url + '/#' + token });
    clearTimeout(expiry);
    expiry = setTimeout(() => stop('expired'), 58 * 60 * 1000);
  }
  bridge = http.createServer((req, res) => {
    const f = Object.hasOwn(resources, req.url.split('?')[0])
      ? resources[req.url.split('?')[0]]
      : null;
    if (!origin || req.method !== 'GET' || !f) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; connect-src 'self' " +
        origin.replace(/^http/, 'ws') +
        "; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    );
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', f[1]);
    const filename = path.join(__dirname, f[0]);
    if (!fs.existsSync(filename)) {
      res.writeHead(404);
      return res.end();
    }
    const read = fs.createReadStream(filename);
    read.on('error', () => res.destroy());
    read.pipe(res);
  });
  bridge.on('upgrade', (req, s, b) => {
    if (
      !origin ||
      closed ||
      req.headers.origin !== origin ||
      req.url !== '/join' ||
      wss.clients.size >= 8
    )
      return s.destroy();
    wss.handleUpgrade(req, s, b, (c) => {
      c.on('error', () => c.terminate());
      const auth = setTimeout(() => c.terminate(), 4500);
      c.once('message', (buf, bin) => {
        clearTimeout(auth);
        if (bin || buf.length !== token.length || !crypto.timingSafeEqual(buf, Buffer.from(token)))
          return c.close(4403);
        if (visitor) return c.close(4409);
        visitor = c;
        awaitKey = true;
        lastPong = Date.now();
        info('joined');
        send(c, { type: 'joined' });
        c.on('pong', () => (lastPong = Date.now()));
        let at = Date.now(),
          total = 0;
        c.on('message', (data, binary) => {
          if (Date.now() - at > 1000) {
            total = 0;
            at = Date.now();
          }
          if (++total > 300 || binary) return c.close(4400);
          let keys;
          try {
            keys = JSON.parse(data);
          } catch {
            return c.close(4400);
          }
          if (!valid(keys)) return c.close(4400);
          send(owner, { type: 'input', keys });
        });
        c.on('close', () => {
          if (visitor === c) {
            visitor = null;
            if (!closed) info('left');
          }
        });
      });
    });
  });
  heartbeat = setInterval(() => {
    if (visitor) {
      if (Date.now() - lastPong > 16000) visitor.terminate();
      else visitor.ping();
    }
  }, 5000);
  bridge.on('error', () => stop('error'));
  expiry = setTimeout(() => stop('error'), 45000);
  bridge.listen(0, loop, () => {
    if (closed) return bridge.close();
    const localUrl = 'http://' + loop + ':' + bridge.address().port;
    if (local) return live(localUrl);
    agent = forward(bridge.address().port, live, () => stop('error'));
  });
  return {
    stop,
    get closed() {
      return closed;
    },
    frame(buf) {
      if (!visitor || visitor.readyState !== 1 || closed || buf.length < 6) return;
      if (visitor.bufferedAmount > 1200000) {
        awaitKey = true;
        return;
      }
      if (awaitKey && buf[0] !== 1) {
        if (Date.now() - asked > 1400) {
          asked = Date.now();
          info('key');
        }
        return;
      }
      if (buf[0] === 1) awaitKey = false;
      visitor.send(buf, { binary: true });
    },
  };
}
module.exports = { createShare, valid };
