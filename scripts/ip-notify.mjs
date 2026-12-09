// PulseGuard local hotspot IP alert broadcaster.
//
// Run on the laptop that hosts the hotspot:   npm run notify
//   Host control panel (this machine only):   http://localhost:4000/
//   Receiver page (phones on the hotspot):     http://<hotspot-ip>:4000/receiver
//
// The Next.js SOS route (/api/alerts/trigger) posts to /trigger on this server,
// so every armed receiver gets a siren, vibration and popup.
//
// Security model: only the host machine (loopback) can open the control panel or
// trigger alerts. Other devices on the hotspot can only listen. To allow a remote
// trigger, set IP_NOTIFY_TOKEN and send it as the "x-notify-token" header.

import http from 'node:http';
import os from 'node:os';
import { timingSafeEqual } from 'node:crypto';

const PORT = Number(process.env.IP_NOTIFY_PORT) || 4000;
const TOKEN = process.env.IP_NOTIFY_TOKEN?.trim() || '';
const MAX_BODY_BYTES = 8 * 1024;
const MAX_TEXT = 300;
const HEARTBEAT_MS = 20_000;
const MAX_RECEIVERS = 500;

const receivers = new Set();
const hosts = new Set();
let nextId = 1;

function getHotspotIP() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] ?? []) {
      if (net.family === 'IPv4' && !net.internal) candidates.push(net.address);
    }
  }
  // Windows Mobile Hotspot uses 192.168.137.x; prefer it when present.
  return candidates.find((ip) => ip.startsWith('192.168.137.')) ?? candidates[0] ?? '127.0.0.1';
}

function cleanIP(rawIp) {
  return rawIp ? rawIp.replace('::ffff:', '') : 'Unknown';
}

function isLoopback(req) {
  const ip = cleanIP(req.socket.remoteAddress);
  return ip === '127.0.0.1' || ip === '::1';
}

function hasValidToken(req) {
  if (!TOKEN) return false;
  const supplied = Buffer.from(String(req.headers['x-notify-token'] ?? ''));
  const expected = Buffer.from(TOKEN);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function sendEvent(client, payload) {
  client.res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function broadcastClientsList() {
  const devices = Array.from(receivers).map((c) => ({ id: c.id, ip: c.ip }));
  const payload = { type: 'clients', count: devices.length, devices };
  for (const host of hosts) sendEvent(host, payload);
}

function cleanText(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const text = value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_TEXT);
  return text || fallback;
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const senderHTML = `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>PulseGuard Hotspot Broadcaster</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; max-width: 600px; margin: 30px auto; padding: 20px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 20px; margin-bottom: 16px; }
    input, textarea { width: 100%; box-sizing: border-box; padding: 10px; margin: 8px 0 14px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #fff; }
    button { width: 100%; padding: 14px; border: none; border-radius: 8px; background: #ef4444; color: white; font-size: 16px; font-weight: bold; cursor: pointer; }
    button:hover { background: #dc2626; }
    button:disabled { opacity: .6; cursor: wait; }
    .badge { display: inline-block; background: #0284c7; padding: 4px 10px; border-radius: 999px; font-size: 13px; }
    code { background: #0f172a; padding: 3px 6px; border-radius: 4px; color: #38bdf8; }
    #status.err { color: #f87171; }
  </style>
</head>
<body>
  <div class="card">
    <h2>PulseGuard Hotspot Broadcaster</h2>
    <p>Phones on the hotspot should open:<br/><code id="receiverUrl"></code></p>
    <p>Connected devices: <span class="badge" id="count">0</span></p>
    <ul id="deviceList"></ul>
  </div>

  <div class="card">
    <label for="title">Alert title</label>
    <input id="title" maxlength="${MAX_TEXT}" value="EMERGENCY SOS ALERT" />
    <label for="message">Message</label>
    <textarea id="message" rows="3" maxlength="${MAX_TEXT}">Incident hotspot triggered! Immediate response required.</textarea>
    <button id="sendBtn" onclick="sendAlert()">Send alert to all devices</button>
    <p id="status" style="margin-top:12px; color:#4ade80;"></p>
  </div>

  <script>
    document.getElementById('receiverUrl').textContent = 'http://__HOTSPOT_IP__:${PORT}/receiver';

    const es = new EventSource('/events?role=host');
    es.onmessage = (e) => {
      const data = JSON.parse(e.data);
      if (data.type !== 'clients') return;
      document.getElementById('count').textContent = data.count;
      const ul = document.getElementById('deviceList');
      ul.replaceChildren(...data.devices.map((d) => {
        const li = document.createElement('li');
        li.textContent = 'Device #' + d.id + ' → IP ' + d.ip;
        return li;
      }));
    };

    async function sendAlert() {
      const btn = document.getElementById('sendBtn');
      const status = document.getElementById('status');
      btn.disabled = true;
      status.className = '';
      try {
        const res = await fetch('/trigger', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: document.getElementById('title').value,
            message: document.getElementById('message').value,
          }),
        });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error || 'Send failed');
        status.textContent = 'Sent to ' + out.deliveredTo + ' device(s) at ' + new Date().toLocaleTimeString();
      } catch (err) {
        status.className = 'err';
        status.textContent = 'Could not send: ' + err.message;
      } finally {
        btn.disabled = false;
      }
    }
  </script>
</body>
</html>`;

const receiverHTML = `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>PulseGuard Alert Receiver</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #090d16; color: #f8fafc; text-align: center; padding: 24px; transition: background 0.3s; }
    body.alert-active { background: #7f1d1d; }
    .box { max-width: 480px; margin: 20px auto; background: #1e293b; border: 1px solid #334155; border-radius: 14px; padding: 24px; }
    button { padding: 12px 20px; border-radius: 8px; border: none; background: #22c55e; color: #052e16; font-weight: bold; font-size: 15px; cursor: pointer; }
    .alert-card { display: none; margin-top: 20px; background: #ef4444; color: #fff; padding: 20px; border-radius: 12px; text-align: left; }
    .alert-card.show { display: block; }
    #connStatus.off { color: #fbbf24; }
  </style>
</head>
<body>
  <div class="box">
    <h2>PulseGuard Alert Receiver</h2>
    <p id="connStatus">Connecting…</p>
    <button id="armBtn" onclick="armDevice()">Enable sound, vibration &amp; popup</button>

    <div id="alertCard" class="alert-card" role="alert">
      <h3 id="aTitle" style="margin-top:0;"></h3>
      <p id="aMsg"></p>
      <small id="aMeta"></small><br/><br/>
      <button style="background:#fff; color:#7f1d1d;" onclick="ackAlert()">Acknowledge</button>
    </div>
  </div>

  <script>
    let audioCtx = null;
    let sirenTimer = null;

    function armDevice() {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      audioCtx.resume();
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission();
      }
      const btn = document.getElementById('armBtn');
      btn.textContent = 'Armed — waiting for alerts';
      btn.style.background = '#38bdf8';
    }

    function sirenBurst() {
      try {
        const ctx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        [880, 660, 880, 980].forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.value = freq;
          gain.gain.value = 0.25;
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(ctx.currentTime + i * 0.22);
          osc.stop(ctx.currentTime + (i + 1) * 0.22);
        });
      } catch (e) { /* audio blocked until the device is armed */ }
    }

    function ackAlert() {
      clearInterval(sirenTimer);
      sirenTimer = null;
      if (navigator.vibrate) navigator.vibrate(0);
      document.body.classList.remove('alert-active');
      document.getElementById('alertCard').classList.remove('show');
    }

    function connect() {
      const status = document.getElementById('connStatus');
      const es = new EventSource('/events?role=receiver');
      es.onopen = () => {
        status.className = '';
        status.textContent = 'Connected to ' + window.location.host;
      };
      es.onerror = () => {
        status.className = 'off';
        status.textContent = 'Connection lost — reconnecting…';
      };
      es.onmessage = (e) => {
        const data = JSON.parse(e.data);
        if (data.type !== 'alert') return;
        document.body.classList.add('alert-active');
        document.getElementById('aTitle').textContent = data.title;
        document.getElementById('aMsg').textContent = data.message;
        document.getElementById('aMeta').textContent = 'From ' + data.sourceIp + ' at ' + data.time;
        document.getElementById('alertCard').classList.add('show');
        // Keep sounding until acknowledged, so an alert is not missed.
        clearInterval(sirenTimer);
        sirenBurst();
        sirenTimer = setInterval(sirenBurst, 2500);
        if (navigator.vibrate) navigator.vibrate([500, 200, 500, 200, 800]);
        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification(data.title, { body: data.message, requireInteraction: true });
        }
      };
    }
    connect();
  </script>
</body>
</html>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/') {
    if (!isLoopback(req)) {
      res.writeHead(302, { Location: '/receiver' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(senderHTML.replace('__HOTSPOT_IP__', getHotspotIP()));
  }

  if (req.method === 'GET' && url.pathname === '/receiver') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(receiverHTML);
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    return json(res, 200, { ok: true, receivers: receivers.size });
  }

  if (req.method === 'GET' && url.pathname === '/events') {
    const isHost = url.searchParams.get('role') === 'host';
    if (isHost && !isLoopback(req)) return json(res, 403, { error: 'Host view is local only.' });
    if (!isHost && receivers.size >= MAX_RECEIVERS) {
      return json(res, 503, { error: 'Too many connected devices.' });
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write('retry: 3000\n\n');

    const client = { id: nextId++, ip: cleanIP(req.socket.remoteAddress), res };
    // SSE comment lines keep mobile networks and proxies from dropping idle streams.
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);

    if (isHost) {
      hosts.add(client);
      const devices = Array.from(receivers).map((c) => ({ id: c.id, ip: c.ip }));
      sendEvent(client, { type: 'clients', count: devices.length, devices });
    } else {
      receivers.add(client);
      broadcastClientsList();
    }

    req.on('close', () => {
      clearInterval(heartbeat);
      if (isHost) {
        hosts.delete(client);
      } else {
        receivers.delete(client);
        broadcastClientsList();
      }
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/trigger') {
    if (!isLoopback(req) && !hasValidToken(req)) {
      return json(res, 403, { error: 'Alerts can only be triggered from the host machine.' });
    }
    // Block cross-site form posts from other pages open on the host: a JSON content type
    // forces a CORS preflight (which this server never approves), and a browser Origin must
    // be this server itself.
    const contentType = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
      return json(res, 415, { error: 'Send the alert as application/json.' });
    }
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) {
      return json(res, 403, { error: 'Cross-site alert requests are not allowed.' });
    }

    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        json(res, 413, { error: 'Request body is too large.' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (res.writableEnded) return;
      let parsed = {};
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        return json(res, 400, { error: 'Invalid JSON body.' });
      }
      const payload = {
        type: 'alert',
        title: cleanText(parsed.title, 'EMERGENCY SOS ALERT'),
        message: cleanText(parsed.message, 'Triggered from the hotspot host.'),
        sourceIp: getHotspotIP(),
        time: new Date().toLocaleTimeString(),
      };
      for (const client of receivers) sendEvent(client, payload);
      json(res, 200, { ok: true, deliveredTo: receivers.size, payload });
    });
    return;
  }

  json(res, 404, { error: 'Not found' });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Stop the other process or set IP_NOTIFY_PORT.`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, '0.0.0.0', () => {
  const ip = getHotspotIP();
  console.log('\nPulseGuard hotspot broadcaster is running');
  console.log(`  Host control panel (this machine): http://localhost:${PORT}/`);
  console.log(`  Receiver for phones on hotspot:    http://${ip}:${PORT}/receiver`);
  console.log(TOKEN ? '  Remote trigger: enabled with IP_NOTIFY_TOKEN\n' : '  Remote trigger: host machine only\n');
});
