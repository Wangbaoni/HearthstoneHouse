'use strict';
const http = require('node:http'),
  fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  { spawn } = require('node:child_process');
const { createShare } = require('./share.cjs');
const { selectMode, streamArgs } = require('./quality.cjs');
let share,
  runningMode,
  requestedMode,
  restart = false;
const { WebSocketServer } = require('ws');
const port = 17959,
  here = __dirname,
  host = '127.0.0.1',
  base = host + ':' + port;
const game =
  process.env.UE_HOUSE_PROJECT ||
  path.resolve(here, '../HearthstoneHouse/HearthstoneHouse.uproject');
const editor =
  process.env.UE_HOUSE_EXE || 'D:/Epic Games/UE_5.9/Engine/Binaries/Win64/UnrealEditor.exe';
const secret = crypto.randomBytes(24).toString('hex');
const dir = path.join(here, 'runtime');
fs.mkdirSync(dir, { recursive: true });
function log(...a) {
  console.log(new Date().toISOString().slice(11, 19), ...a);
}
let lastActive = Date.now();
let child = null,
  ue = null,
  client = null,
  id = 100,
  connected = false,
  idle,
  booting = 0,
  ready = false;
const files = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css'],
  '/player.js': ['player.js', 'application/javascript'],
  '/cover.jpg': ['cover.jpg', 'image/jpeg'],
  '/house.svg': ['house.svg', 'image/svg+xml'],
};
const server = http.createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; connect-src 'self' ws://" +
      base +
      "; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  );
  if (req.headers.host !== base || req.method !== 'GET') {
    res.writeHead(403);
    return res.end();
  }
  const url = req.url.split('?')[0];
  if (url === '/health') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ house: 1, engine: !!child, stream: ready, active: !!client }));
  }
  if (url === '/') lastActive = Date.now();
  const file = Object.hasOwn(files, url) ? files[url] : null;
  if (!file || !fs.existsSync(path.join(here, file[0]))) {
    res.writeHead(404);
    return res.end();
  }
  res.setHeader('Content-Type', file[1]);
  fs.createReadStream(path.join(here, file[0])).pipe(res);
});
const ws = new WebSocketServer({ noServer: true, maxPayload: 4194304, perMessageDeflate: false });
const send = (s, m) => {
  if (s?.readyState === 1) s.send(JSON.stringify(m));
};
const state = (value) => send(client, { type: 'stage', value });
function stop() {
  share?.stop();
  if (child) {
    log('closing own game', child.pid);
    child.kill();
  }
}
function disconnect() {
  if (connected) send(ue, { type: 'playerDisconnected', playerId: String(id) });
  connected = false;
}
function pair() {
  if (ready && ue && client && !connected) {
    connected = true;
    state('connecting');
    log('pair', id);
    send(ue, {
      type: 'playerConnected',
      playerId: String(id),
      dataChannel: true,
      sfu: false,
      sendOffer: true,
    });
  }
}
function launch() {
  if (child) {
    if (runningMode !== requestedMode || child.killed) {
      restart = true;
      ready = false;
      state('switching');
      if (!child.killed) stop();
    }
    return;
  }
  runningMode = requestedMode;
  if (!fs.existsSync(editor) || !fs.existsSync(game)) {
    state('missing');
    return;
  }
  booting = Date.now();
  let args = [
    game,
    '/Game/StoneHouse/L_Dusk',
    '-game',
    '-EnablePlugins=PixelStreaming2',
    '-PixelStreamingURL=ws://' + base + '/engine/' + secret,
    '-RenderOffscreen',
    '-Windowed',
    '-ForceRes',
    ...streamArgs(runningMode),
    '-AudioMixer',
    '-Unattended',
    '-NoSplash',
    '-NoLiveCoding',
    '-NoAssetRegistryCacheWrite',
    '-ini:EditorPerProjectUserSettings:[/Script/ModelContextProtocol.ModelContextProtocolSettings]:bAutoStartServer=False',
    '-abslog=' + path.join(dir, 'Game.log'),
  ];
  const proc = (child = spawn(editor, args, {
    cwd: path.dirname(editor),
    windowsHide: true,
    stdio: 'ignore',
  }));
  log('game started', proc.pid);
  const done = (code) => {
    if (child !== proc) return;
    log('game exit', code);
    child = null;
    ready = false;
    connected = false;
    ue?.terminate();
    ue = null;
    if (restart) {
      restart = false;
      if (client) launch();
      return;
    }
    if (client) {
      state('failed');
      client.close();
    }
  };
  proc.once('exit', done);
  proc.once('error', (e) => done(e.message));
}
function message(s, cb) {
  s.on('message', (buf, binary) => {
    if (binary) {
      if (s === client) share?.frame(buf);
      return;
    }
    try {
      const m = JSON.parse(buf.toString());
      if (m.type === 'ping') return send(s, { type: 'pong', time: Date.now() / 1000 });
      cb(m);
    } catch (e) {
      log('invalid message', e.message);
    }
  });
  s.on('error', (e) => log('socket', e.message));
}
function engine(s) {
  ue = s;
  log('engine online');
  message(s, (m) => {
    if (ue !== s) return;
    if (m.type !== 'iceCandidate') log('UE', m.type, Object.keys(m).join('/'));
    if (m.type === 'endpointId') {
      setTimeout(() => {
        if (ue === s) {
          ready = true;
          pair();
        }
      }, 650);
      return;
    }
    if (!client || String(m.playerId) !== String(id)) return;
    delete m.playerId;
    if (['offer', 'iceCandidate', 'answer'].includes(m.type)) send(client, m);
    if (m.type === 'disconnectPlayer') {
      state('closed');
      client.close();
    }
  });
  s.on('close', () => {
    if (ue !== s) return;
    ue = null;
    ready = false;
    connected = false;
    log('stream lost');
    if (client) {
      state('closed');
      client.close();
    }
  });
  send(s, { type: 'config', peerConnectionOptions: { iceServers: [] } });
  send(s, { type: 'identify' });
}
function player(s, req) {
  if (client) {
    send(s, { type: 'stage', value: 'busy' });
    s.close();
    return;
  }
  requestedMode = selectMode(new URL(req.url, 'http://' + base).searchParams.get('mode'));
  client = s;
  id++;
  log('browser', id);
  clearTimeout(idle);
  message(s, (m) => {
    if (s !== client || !connected) return;
    if (m.type === 'shareOn' && (!share || share.closed)) {
      share = createShare(s);
      return;
    }
    if (m.type === 'shareOff') {
      share?.stop();
      return;
    }
    if (m.type === 'answer' || m.type === 'iceCandidate') {
      if (m.type === 'answer') log('client answer');
      send(
        ue,
        m.type === 'answer'
          ? { type: m.type, playerId: String(id), sdp: m.sdp }
          : { type: m.type, playerId: String(id), candidate: m.candidate },
      );
    }
  });
  s.on('close', () => {
    if (s !== client) return;
    share?.stop();
    disconnect();
    client = null;
    log('player left');
    lastActive = Date.now();
    idle = setTimeout(() => {
      if (!client) stop();
    }, 20000);
  });
  state('loading');
  launch();
  pair();
}
server.on('upgrade', (req, s, b) => {
  const src = req.url.split('?')[0] === '/engine/' + secret && !ue,
    dst = req.url.split('?')[0] === '/play' && req.headers.origin === 'http://' + base;
  if (req.headers.host !== base || !(src || dst)) {
    s.destroy();
    return;
  }
  ws.handleUpgrade(req, s, b, src ? engine : (socket) => player(socket, req));
});
server.on('clientError', (e, s) => {
  log('err', e.code);
  s.destroy();
});
server.on('error', (err) => {
  console.error(err.message);
  process.exit(1);
});
server.listen(port, host, () => {
  log('house', base);
  if (process.argv.includes('--preload')) {
    launch();
    idle = setTimeout(() => {
      if (!client) stop();
    }, 1200000);
  }
});
setInterval(() => {
  if (!child && !client && Date.now() - lastActive > 180000) process.exit(0);
}, 15000).unref();
process.on('exit', stop);
process.on('SIGINT', () => process.exit());
process.on('SIGTERM', () => process.exit());
