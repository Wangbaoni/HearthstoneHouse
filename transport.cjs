'use strict';
// Temporary guest-only HTTP forwarding. No local shell, agent, credentials or filesystem access.
const { Client } = require('ssh2'),
  net = require('node:net'),
  crypto = require('node:crypto');
const expected = 'nFd5rfJMGuZXvfeRzJ/BtT3TfksAxTWMajcrHRcI7AM';
function forward(port, onURL, ended) {
  const connection = new Client();
  const connections = new Set();
  let closed = false;
  function close(reason) {
    if (closed) return;
    closed = true;
    for (const s of connections) s.destroy();
    connection.end();
    ended(reason);
  }
  connection
    .on('error', (e) => close(e.code || e.level || 'error'))
    .on('close', () => close('closed'));
  connection.on('tcp connection', (_, accept, reject) => {
    if (closed || connections.size >= 24) return reject();
    const stream = accept();
    const socket = net.connect({ host: '127.0.0.1', port });
    connections.add(socket);
    stream.on('error', () => socket.destroy()).on('close', () => socket.destroy());
    socket
      .on('error', () => stream.destroy())
      .on('close', () => {
        connections.delete(socket);
        stream.destroy();
      });
    stream.pipe(socket).pipe(stream);
  });
  connection.on('ready', () => {
    connection.forwardIn('localhost', 0, (err) => {
      if (err) return close('forward');
      connection.shell(false, (err, stream) => {
        if (err) return close('session');
        let listing = '',
          found = false;
        const read = (buf) => {
          if (found) return;
          listing = (listing + buf.toString()).slice(-4096);
          const m = listing.match(
            /https:\/\/[a-z0-9-]+(?:\.free\.pinggy\.net|\.run\.pinggy-free\.link|\.a\.free\.pinggy\.link)(?=[\s\x1b/])/i,
          );
          if (m) {
            found = true;
            onURL(m[0]);
          }
        };
        stream
          .on('data', read)
          .on('error', () => close('session'))
          .on('close', () => close('closed'));
        stream.stderr.on('data', read);
      });
    });
  });
  connection.connect({
    host: 'free.pinggy.io',
    port: 443,
    username: 'free',
    password: '',
    readyTimeout: 12000,
    keepaliveInterval: 15000,
    hostVerifier: (key) =>
      crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '') === expected,
  });
  return { kill: () => close('stop') };
}
module.exports = { forward };
