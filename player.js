'use strict';
const $ = (s) => document.querySelector(s),
  video = $('video'),
  sound = $('audio'),
  statusEl = $('#status'),
  button = $('#play');
const guest = location.host !== '127.0.0.1:17959',
  canvas = $('canvas'),
  display = guest ? canvas : video;
let sending = false,
  canShare = true,
  joined = false,
  audioContext;
let ws,
  pc,
  dc,
  active = false,
  keys = new Set(),
  playing = false;
function stage(s) {
  statusEl.textContent = s;
}
function packet(a) {
  if (guest) {
    if (ws?.readyState === 1) ws.send(JSON.stringify(Array.from(a)));
    return;
  }
  if (dc?.readyState === 'open') dc.send(Uint8Array.from(a));
}
function key(n, d) {
  if (joined || keys.has(n) === d) return;
  d ? keys.add(n) : keys.delete(n);
  packet(d ? [60, n, 0] : [61, n]);
}
function clearKeys() {
  for (let n of keys) key(n, false);
}
function mouse(x, y) {
  if (joined) return;
  let a = new DataView(new ArrayBuffer(9));
  a.setUint8(0, 74);
  a.setUint16(1, 32768, true);
  a.setUint16(3, 32768, true);
  a.setInt16(
    5,
    Math.round((x * 32767) / (display.videoWidth || (guest && canvas.width) || 1600)),
    true,
  );
  a.setInt16(
    7,
    Math.round((y * 32767) / (display.videoHeight || (guest && canvas.height) || 900)),
    true,
  );
  packet(new Uint8Array(a.buffer));
}
function wheel(d) {
  if (joined) return;
  packet([75, d > 0 ? 136 : 120, d > 0 ? 255 : 0, 0, 128, 0, 128]);
}
const quality = $('#quality');
if (!guest) {
  // Keep the local launcher available while the player is choosing a preset.
  // The root page renews the idle timer without starting UE or a guest session.
  setInterval(() => {
    if (!active) fetch('/', { cache: 'no-store' }).catch(() => {});
  }, 60000);
  $('#modePicker').hidden = false;
  try {
    const prior = localStorage.getItem('house-preset');
    if (['smooth', 'detail', 'remote'].includes(prior)) quality.value = prior;
  } catch {}
}
let relayMode = false,
  pendingInvite = false,
  switching = false,
  guestFrames = 0;
// Switch the WebRTC receiver without restarting UE or changing the player transform.
function changeReceiver(forGuest) {
  if (guest || switching || !active) return;
  clearKeys();
  switching = true;
  pendingInvite = forGuest;
  const previous = ws;
  previous.onclose = () => {
    if (!active) return;
    pc.close();
    dc = null;
    start(forGuest);
  };
  previous.close();
}
function start(forGuest = false) {
  if (guest) return join();
  active = true;
  relayMode = forGuest || quality.value === 'remote';
  quality.disabled = true;
  try {
    localStorage.setItem('house-preset', quality.value);
  } catch {}
  button.disabled = true;
  stage('正在打开原版关卡…');
  ws = new WebSocket('ws://' + location.host + '/play?mode=' + quality.value);
  pc = new RTCPeerConnection({ iceServers: [], encodedInsertableStreams: relayMode });
  const send = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
  pc.onicecandidate = (e) => {
    if (e.candidate) send({ type: 'iceCandidate', candidate: e.candidate.toJSON() });
  };
  pc.ontrack = (e) => {
    if (relayMode) passThrough(e);
    if (e.track.kind === 'video' && 'jitterBufferTarget' in e.receiver) {
      try {
        e.receiver.jitterBufferTarget = 0;
      } catch {}
    }
    let el = e.track.kind === 'audio' ? sound : video;
    el.srcObject = new MediaStream([e.track]);
    el.play().catch(() => {
      if (el === sound) {
        sound.muted = true;
        $('#audio').textContent = '开启声音';
      }
    });
  };
  pc.ondatachannel = (e) => {
    dc = e.channel;
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => {
      packet([1]);
      packet([0]);
      packet([70]);
      switching = false;
      if (pendingInvite) {
        pendingInvite = false;
        if (canShare) send({ type: 'shareOn' });
        else sharing({ state: 'error' });
      }
    };
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed') ws.close();
  };
  const ice = [];
  ws.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.value === 'missing') {
      stage('找不到原始工程或虚幻引擎，请检查所在目录后刷新页面');
      return;
    }
    if (m.type === 'share') return sharing(m);
    if (m.type === 'input') {
      if (joined) {
        if (m.keys[0] === 60) peerKeys.add(m.keys[1]);
        if (m.keys[0] === 61) peerKeys.delete(m.keys[1]);
        packet(m.keys);
      }
      return;
    }
    if (m.type === 'stage') {
      stage(
        {
          switching: '正在切换画质，稍候进入客厅…',
          busy: '已有一位玩家正在体验',
          connecting: '正在连接 UE5…',
          failed: '游戏启动失败',
          missing: '找不到原始工程或虚幻引擎',
        }[m.value] || '正在准备石屋…',
      );
      return;
    }
    if (m.type === 'offer') {
      await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      let sdp = pc.localDescription.sdp;
      if (relayMode && quality.value !== 'remote') {
        // Limit the optional relay independently of the high-rate local session.
        sdp = sdp.replace(/(m=video[^\r]*\r\nc=IN [^\r]*\r\n)/, '$1b=AS:15500\r\n');
      }
      send({ type: 'answer', sdp });
      for (const c of ice) await pc.addIceCandidate(c);
    }
    if (m.type === 'iceCandidate') {
      if (!pc.remoteDescription) ice.push(m.candidate);
      else await pc.addIceCandidate(m.candidate);
    }
  };
  ws.onclose = () => {
    if (active) {
      switching = pendingInvite = false;
      quality.disabled = false;
      active = false;
      sharing({ state: 'off' });
      playing = false;
      document.exitPointerLock?.();
      document.body.classList.remove('playing');
      pc.close();
      button.disabled = false;
      if (!statusEl.textContent.includes('玩家') && !statusEl.textContent.includes('找不到'))
        stage('已断开，点击重新进入');
    }
  };
}
video.onplaying = () => {
  playing = true;
  if (canShare && $('aside').hidden) $('#invite').hidden = false;
  document.body.classList.add('playing');
  $('nav').hidden = false;
};
button.onclick = () => start();
const stats = $('#stats'),
  perf = $('#perf');
let meter;
stats.onclick = () => {
  perf.hidden = !perf.hidden;
  stats.setAttribute('aria-pressed', String(!perf.hidden));
  clearInterval(meter);
  if (perf.hidden) return;
  const count = () => {
    if (guest) return guestFrames;
    const q = video.getVideoPlaybackQuality();
    return q.totalVideoFrames - q.droppedVideoFrames;
  };
  let frames = count(),
    t = performance.now();
  perf.textContent = '测量中…';
  meter = setInterval(() => {
    const n = count(),
      now = performance.now();
    if (n >= frames)
      perf.textContent =
        (guest ? canvas.width : video.videoWidth) +
        ' × ' +
        (guest ? canvas.height : video.videoHeight) +
        '  ·  ' +
        Math.round(((n - frames) * 1000) / (now - t)) +
        ' FPS';
    t = now;
    frames = n;
  }, 1000);
};
window.addEventListener('pagehide', () => {
  active = false;
  clearKeys();
  ws?.close();
});
const map = { KeyW: 87, KeyS: 83, KeyA: 65, KeyD: 68, KeyE: 69, KeyV: 86, Space: 32 };
for (let t of ['keydown', 'keyup'])
  addEventListener(t, (e) => {
    if (!playing || !map[e.code]) return;
    e.preventDefault();
    key(map[e.code], t === 'keydown');
  });
display.onclick = () => {
  if (!touch && !joined) display.requestPointerLock?.()?.catch(() => {});
};
document.onpointerlockchange = () => {
  document.body.classList.toggle('locked', !!document.pointerLockElement);
  clearKeys();
};
let mx = 0,
  my = 0,
  pending = false;
addEventListener('blur', clearKeys);
addEventListener('mousemove', (e) => {
  if (playing && document.pointerLockElement) {
    mx += e.movementX;
    my += e.movementY;
    if (!pending) {
      pending = true;
      requestAnimationFrame(() => {
        if (playing && document.pointerLockElement) mouse(mx, my);
        mx = my = 0;
        pending = false;
      });
    }
  }
});
display.onwheel = (e) => wheel(e.deltaY);
$('#quit').onclick = () => {
  clearKeys();
  location.reload();
};
$('#audio').onclick = (e) => {
  sound.muted = !sound.muted;
  if (guest) {
    if (sound.muted) audioContext.suspend();
    else audioContext.resume();
  } else sound.play().catch(() => {});
  e.target.textContent = sound.muted ? '开启声音' : '静音';
};
$('#full').onclick = () =>
  document.fullscreenElement
    ? document.exitFullscreen()
    : document.documentElement.requestFullscreen();
const touch = navigator.maxTouchPoints > 0;
document.body.classList.toggle('touch', touch);
const peerKeys = new Set();
function releasePeer() {
  for (const n of peerKeys) packet([61, n]);
  peerKeys.clear();
}
function passThrough(e) {
  const r = e.receiver;
  if (!r.createEncodedStreams) {
    canShare = false;
    $('#invite').hidden = true;
    return;
  }
  const { readable, writable } = r.createEncodedStreams(),
    audio = e.track.kind === 'audio';
  readable
    .pipeThrough(
      new TransformStream({
        transform(frame, controller) {
          if (sending && ws.readyState === 1 && frame.data.byteLength) {
            const data = new Uint8Array(5 + frame.data.byteLength);
            data[0] = audio ? 3 : frame.type === 'key' ? 1 : 2;
            new DataView(data.buffer).setUint32(1, frame.timestamp);
            data.set(new Uint8Array(frame.data), 5);
            ws.send(data);
          }
          controller.enqueue(frame);
        },
      }),
    )
    .pipeTo(writable)
    .catch(() => {});
}
function sharing(m) {
  const note = $('#note'),
    box = $('aside'),
    input = $('input');
  if (m.state === 'ready') {
    input.value = m.link;
    $('#copy').hidden = input.hidden = false;
    note.textContent = '链接已生成。等几秒后再打开，限一位访客，最长 58 分钟。请保持本页在前台。';
  } else if (m.state === 'key') packet([0]);
  else if (m.state === 'joined') {
    clearKeys();
    sending = joined = true;
    packet([0]);
    note.textContent = '朋友正在游玩。按 Esc 后可以结束分享。';
  } else {
    releasePeer();
    sending = joined = false;
    if (m.state === 'left') {
      note.textContent = '朋友已离开。邀请链接仍然有效。';
      return;
    }
    input.value = '';
    $('#copy').hidden = input.hidden = true;
    box.hidden = m.state === 'off';
    note.textContent =
      m.state === 'expired'
        ? '本次分享已到期。'
        : '未能建立分享连接。请检查网络后重试，关闭提示后重新开启。';
    $('#invite').hidden = !canShare;
    if (active && relayMode && quality.value !== 'remote' && !switching) changeReceiver(false);
  }
}
$('#invite').onclick = () => {
  if (
    !confirm(
      '确认通过 Pinggy 临时分享当前游戏？\n\n只邀请你信任的人。服务商会中转游戏音画和按键，访问提示页可能显示你的公网 IP。持有链接的人能操作本局角色，每次限一人，最长 58 分钟。\n\n点「结束分享」或关掉此页即可停止。',
    )
  )
    return;
  if (!playing || guest || dc?.readyState !== 'open') return;
  $('aside').hidden = false;
  $('#note').textContent = '正在创建临时链接，打开后朋友可以控制当前角色。';
  $('#invite').hidden = true;
  if (relayMode) ws.send(JSON.stringify({ type: 'shareOn' }));
  else changeReceiver(true);
};
$('#stop').onclick = () => {
  sending = pendingInvite = false;
  if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'shareOff' }));
  sharing({ state: 'off' });
};
$('#copy').onclick = async (e) => {
  const el = $('input');
  el.select();
  try {
    await navigator.clipboard.writeText(el.value);
    e.target.textContent = '已复制';
  } catch {
    e.target.textContent = '请手动复制';
  }
  setTimeout(() => ($('#copy').textContent = '复制邀请链接'), 1700);
};
function join() {
  if (!window.VideoDecoder || !window.AudioDecoder) {
    stage('请在新版 Chrome 或 Edge 中打开邀请链接');
    return;
  }
  if (!/^#[a-f0-9]{48}$/.test(location.hash)) {
    stage('请使用主人发来的完整邀请链接');
    return;
  }
  active = true;
  button.disabled = true;
  stage('正在连接主人的石屋…');
  audioContext = new AudioContext({ sampleRate: 48000 });
  audioContext.resume();
  let at = 0;
  let ctx = canvas.getContext('2d', { alpha: false }),
    configured = false;
  const fail = () => ws?.close(4001);
  const v = new VideoDecoder({
    error: fail,
    output: (f) => {
      if (canvas.width !== f.displayWidth || canvas.height !== f.displayHeight) {
        canvas.width = f.displayWidth;
        canvas.height = f.displayHeight;
      }
      ctx.drawImage(f, 0, 0);
      guestFrames++;
      f.close();
      if (!playing) {
        playing = true;
        canvas.hidden = false;
        video.hidden = true;
        document.body.classList.add('playing');
        $('nav').hidden = false;
      }
    },
  });
  const a = new AudioDecoder({
    error: () => {},
    output: (f) => {
      try {
        if (audioContext.state !== 'running') return;
        const buf = audioContext.createBuffer(f.numberOfChannels, f.numberOfFrames, f.sampleRate);
        for (let i = 0; i < f.numberOfChannels; i++)
          f.copyTo(buf.getChannelData(i), { planeIndex: i, format: 'f32-planar' });
        const node = audioContext.createBufferSource();
        node.buffer = buf;
        node.connect(audioContext.destination);
        let now = audioContext.currentTime;
        if (at < now || at > now + 0.28) at = now + 0.05;
        node.start(at);
        at += buf.duration;
      } finally {
        f.close();
      }
    },
  });
  a.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 });
  ws = new WebSocket(
    (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/join',
  );
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => ws.send(location.hash.slice(1));
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') {
      stage('已连接，正在接收实机画面…');
      return;
    }
    const u = new Uint8Array(e.data),
      type = u[0],
      data = u.subarray(5),
      t = new DataView(e.data).getUint32(1);
    if (type === 3) {
      if (a.state === 'configured')
        a.decode(
          new EncodedAudioChunk({ type: 'key', timestamp: Math.round((t * 1e6) / 48000), data }),
        );
      return;
    }
    if (!configured) {
      if (type !== 1) return;
      let code = '42c02a';
      for (let i = 3; i + 3 < data.length; i++) {
        if ((data[i] & 31) === 7 && data[i - 1] === 1 && !data[i - 2] && !data[i - 3]) {
          code = Array.from(data.subarray(i + 1, i + 4), (x) =>
            x.toString(16).padStart(2, '0'),
          ).join('');
          break;
        }
      }
      v.configure({ codec: 'avc1.' + code, optimizeForLatency: true });
      configured = true;
    }
    if (v.state === 'configured')
      v.decode(
        new EncodedVideoChunk({
          type: type === 1 ? 'key' : 'delta',
          timestamp: Math.round((t * 1e6) / 90000),
          data,
        }),
      );
  };
  ws.onclose = (e) => {
    playing = false;
    active = false;
    document.exitPointerLock?.();
    document.body.classList.remove('playing');
    button.disabled = false;
    audioContext.close();
    if (v.state !== 'closed') v.close();
    if (a.state !== 'closed') a.close();
    stage(
      { 4403: '邀请已失效', 4409: '已有一位朋友在玩', 4001: '请使用新版 Chrome 或 Edge' }[e.code] ||
        '分享已结束或连接断开',
    );
  };
}
if (guest) $('#status').textContent = '来自石屋主人的邀请';
if (touch) {
  $('#guide').textContent = '横屏体验更佳 · 左侧移动 · 右侧环顾 · 双指缩放';
  const pad = $('#pad'),
    drag = new Map();
  let padId;
  pad.onpointerdown = (e) => {
    padId = e.pointerId;
    pad.setPointerCapture(padId);
    pad.onpointermove(e);
  };
  pad.onpointermove = (e) => {
    if (padId !== e.pointerId) return;
    const b = pad.getBoundingClientRect(),
      x = e.clientX - b.left - 57,
      y = e.clientY - b.top - 57,
      q = Math.min(1, 39 / Math.hypot(x, y));
    $('#pad i').style.transform = 'translate(' + x * q + 'px,' + y * q + 'px)';
    key(65, x < -14);
    key(68, x > 14);
    key(87, y < -14);
    key(83, y > 14);
  };
  pad.onlostpointercapture = () => {
    padId = null;
    $('#pad i').style.transform = '';
    clearKeys();
  };
  let distance = 0;
  display.onpointerdown = (e) => {
    display.setPointerCapture(e.pointerId);
    drag.set(e.pointerId, [e.clientX, e.clientY]);
    distance = 0;
  };
  display.onpointermove = (e) => {
    let xy = drag.get(e.pointerId);
    if (!xy) return;
    let x = e.clientX,
      y = e.clientY;
    drag.set(e.pointerId, [x, y]);
    if (drag.size === 1) mouse((x - xy[0]) * 2, (y - xy[1]) * 2);
    else {
      let [a, b] = [...drag.values()],
        d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (!distance) distance = d;
      if (Math.abs(distance - d) > 22) {
        wheel(distance - d);
        distance = d;
      }
    }
  };
  display.onlostpointercapture = (e) => drag.delete(e.pointerId);
  for (let [id, n] of [
    ['#use', 69],
    ['#jump', 32],
    ['#view', 86],
  ])
    $(id).onpointerdown = (e) => {
      key(n, true);
      $(id).setPointerCapture(e.pointerId);
      $(id).onlostpointercapture = () => key(n, false);
    };
}
