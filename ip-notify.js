const http = require('http');
const os = require('os');

const PORT = 4000;
const clients = new Set();

function getHotspotIP() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        if (net.address.startsWith('192.168.137.')) return net.address;
      }
    }
  }
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

function cleanIP(rawIp) {
  if (!rawIp) return 'Unknown';
  return rawIp.replace('::ffff:', '');
}

function broadcastClientsList() {
  const list = Array.from(clients).map((c) => ({ id: c.id, ip: c.ip }));
  const payload = JSON.stringify({ type: 'clients', count: list.length, devices: list });
  for (const client of clients) {
    client.res.write(`data: ${payload}\n\n`);
  }
}

const senderHTML = `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Hotspot IP Notification Host</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; max-width: 600px; margin: 30px auto; padding: 20px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 20px; margin-bottom: 16px; }
    input, textarea { width: 100%; box-sizing: border-box; padding: 10px; margin: 8px 0 14px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #fff; }
    button { width: 100%; padding: 14px; border: none; border-radius: 8px; background: #ef4444; color: white; font-size: 16px; font-weight: bold; cursor: pointer; }
    button:hover { background: #dc2626; }
    .badge { display: inline-block; background: #0284c7; padding: 4px 10px; border-radius: 999px; font-size: 13px; }
    code { background: #0f172a; padding: 3px 6px; border-radius: 4px; color: #38bdf8; }
  </style>
</head>
<body>
  <div class="card">
    <h2>Source Hotspot IP Broadcaster</h2>
    <p>Remote Devices par yeh URL kholein: <br/><code id="receiverUrl"></code></p>
    <p>Connected Remote Devices: <span class="badge" id="count">0</span></p>
    <ul id="deviceList"></ul>
  </div>

  <div class="card">
    <label>Alert Title</label>
    <input id="title" value="EMERGENCY SOS ALERT" />
    <label>Message</label>
    <textarea id="message" rows="3">Incident hotspot triggered! Immediate response required.</textarea>
    <button onclick="sendAlert()">TRIGGER NOTIFICATION ON ALL REMOTE DEVICES</button>
    <p id="status" style="margin-top:12px; color:#4ade80;"></p>
  </div>

  <script>
    const hostUrl = window.location.origin + '/receiver';
    document.getElementById('receiverUrl').textContent = hostUrl;

    const es = new EventSource('/events?role=host');
    es.onmessage = (e) => {
      const data = JSON.parse(e.data);
      if (data.type === 'clients') {
        document.getElementById('count').textContent = data.count;
        const ul = document.getElementById('deviceList');
        ul.innerHTML = data.devices.map(d => '<li>Device #' + d.id + ' &rarr; IP: <code>' + d.ip + '</code></li>').join('');
      }
    };

    async function sendAlert() {
      const title = document.getElementById('title').value;
      const message = document.getElementById('message').value;
      const res = await fetch('/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, message })
      });
      const out = await res.json();
      document.getElementById('status').textContent = 'Sent via IP to ' + out.deliveredTo + ' remote device(s) at ' + new Date().toLocaleTimeString();
    }
  </script>
</body>
</html>`;

const receiverHTML = `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Remote Device IP Receiver</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #090d16; color: #f8fafc; text-align: center; padding: 24px; transition: background 0.3s; }
    body.alert-active { background: #7f1d1d; }
    .box { max-width: 480px; margin: 20px auto; background: #1e293b; border: 1px solid #334155; border-radius: 14px; padding: 24px; }
    button { padding: 12px 20px; border-radius: 8px; border: none; background: #22c55e; color: #052e16; font-weight: bold; font-size: 15px; cursor: pointer; }
    .alert-card { display: none; margin-top: 20px; background: #ef4444; color: #fff; padding: 20px; border-radius: 12px; text-align: left; }
    .alert-card.show { display: block; }
  </style>
</head>
<body>
  <div class="box">
    <h2>Remote IP Alert Receiver</h2>
    <p id="connStatus">Connecting to Hotspot Host...</p>
    <button id="armBtn" onclick="armDevice()">Enable Sound, Vibration & Popup</button>

    <div id="alertCard" class="alert-card">
      <h3 id="aTitle" style="margin-top:0;"></h3>
      <p id="aMsg"></p>
      <small id="aMeta"></small><br/><br/>
      <button style="background:#fff; color:#7f1d1d;" onclick="ackAlert()">Acknowledge Alert</button>
    </div>
  </div>

  <script>
    let audioCtx = null;
    function armDevice() {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission();
      }
      const btn = document.getElementById('armBtn');
      btn.textContent = 'Armed & Ready for IP Alerts';
      btn.style.background = '#38bdf8';
    }

    function playSiren() {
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
      } catch (e) {}
    }

    function ackAlert() {
      document.body.classList.remove('alert-active');
      document.getElementById('alertCard').classList.remove('show');
    }

    const es = new EventSource('/events?role=receiver');
    es.onopen = () => {
      document.getElementById('connStatus').textContent = 'Connected to Source Hotspot IP: ' + window.location.host;
    };
    es.onmessage = (e) => {
      const data = JSON.parse(e.data);
      if (data.type === 'alert') {
        document.body.classList.add('alert-active');
        document.getElementById('aTitle').textContent = data.title;
        document.getElementById('aMsg').textContent = data.message;
        document.getElementById('aMeta').textContent = 'From Host IP: ' + data.sourceIp + ' | Time: ' + data.time;
        document.getElementById('alertCard').classList.add('show');
        playSiren();
        if (navigator.vibrate) navigator.vibrate([500, 200, 500, 200, 800]);
        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification(data.title, { body: data.message });
        }
      }
    };
  </script>
</body>
</html>`;

let nextId = 1;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(senderHTML);
  }

  if (req.method === 'GET' && url.pathname === '/receiver') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(receiverHTML);
  }

  if (req.method === 'GET' && url.pathname === '/events') {
    const role = url.searchParams.get('role');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });

    const client = {
      id: nextId++,
      ip: cleanIP(req.socket.remoteAddress),
      role,
      res
    };

    if (role === 'receiver') {
      clients.add(client);
      broadcastClientsList();
    } else {
      const list = Array.from(clients).map((c) => ({ id: c.id, ip: c.ip }));
      res.write(`data: ${JSON.stringify({ type: 'clients', count: list.length, devices: list })}\n\n`);
    }

    req.on('close', () => {
      if (role === 'receiver') {
        clients.delete(client);
        broadcastClientsList();
      }
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/trigger') {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      let parsed = {};
      try { parsed = JSON.parse(body || '{}'); } catch (e) {}
      const payload = {
        type: 'alert',
        title: parsed.title || 'EMERGENCY IP ALERT',
        message: parsed.message || 'Triggered from Hotspot Host',
        sourceIp: getHotspotIP(),
        time: new Date().toLocaleTimeString()
      };
      for (const client of clients) {
        client.res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, deliveredTo: clients.size, payload }));
    });
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  const ip = getHotspotIP();
  console.log(`\nHotspot IP Notification Server Running!`);
  console.log(`Source Host Control Panel : http://${ip}:${PORT}`);
  console.log(`Remote Devices Receiver   : http://${ip}:${PORT}/receiver\n`);
});