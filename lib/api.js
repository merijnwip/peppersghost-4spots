const fs = require('fs');
const path = require('path');
const config = require('./config');
const { shellyHTTP, shellyRPC } = require('./shelly');
const { executeAction, getAllStatus } = require('./devices');
const { getLog, udpServer } = require('./udp');
const discovery = require('./discovery');
const { readBody, jsonResponse } = require('./utils');
const sse = require('./sse');
const webhooks = require('./webhooks');
const chase = require('./chase');

const STATIC_ROOT = path.join(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

async function handleRequest(req, res) {
  const allowedIps = config.getAllowedIPs();

  // --- API: Get config ---
  if (req.method === 'GET' && req.url === '/api/config') {
    jsonResponse(res, 200, config.get());
    return;
  }

  // --- API: Save config ---
  if (req.method === 'PUT' && req.url === '/api/config') {
    try {
      const body = await readBody(req);
      const parsed = JSON.parse(body);
      if (!parsed.devices || !Array.isArray(parsed.devices)) throw new Error('devices must be an array');
      if (!parsed.udpCommands || typeof parsed.udpCommands !== 'object') throw new Error('udpCommands must be an object');
      if (!parsed.scenes || typeof parsed.scenes !== 'object') throw new Error('scenes must be an object');
      config.set(parsed);
      jsonResponse(res, 200, { ok: true });
    } catch (e) {
      jsonResponse(res, 400, { error: e.message });
    }
    return;
  }

  // --- API: Reset config ---
  if (req.method === 'POST' && req.url === '/api/config/reset') {
    config.reset();
    jsonResponse(res, 200, { ok: true });
    return;
  }

  // --- API: Webhook callback from Shelly devices ---
  if (req.method === 'GET' && req.url.startsWith('/api/webhook?')) {
    const query = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
    webhooks.handleWebhook(query);
    jsonResponse(res, 200, { ok: true });
    return;
  }

  // --- API: SSE stream ---
  if (req.method === 'GET' && req.url === '/api/events') {
    sse.addClient(req, res);
    return;
  }

  // --- API: Get all device status (from webhook cache) ---
  if (req.method === 'GET' && req.url === '/api/status') {
    try {
      const cached = webhooks.buildStatusFromCache();
      const hasData = cached.some(s => s.online);
      if (hasData) {
        jsonResponse(res, 200, cached);
      } else {
        // No cache yet — do a direct poll (first load)
        const statuses = await getAllStatus();
        jsonResponse(res, 200, statuses);
      }
    } catch (e) {
      jsonResponse(res, 500, { error: e.message });
    }
    return;
  }

  // --- API: Manual control ---
  if (req.method === 'POST' && req.url === '/api/control') {
    try {
      const body = await readBody(req);
      const { deviceId, action, params } = JSON.parse(body);
      if (!deviceId || !action) throw new Error('deviceId and action required');

      const deviceIds = Array.isArray(deviceId) ? deviceId : [deviceId];

      // Auto-stop chase if any target device belongs to the active chase group
      for (const id of deviceIds) {
        if (chase.shouldAutoStop(id)) { chase.stop(); break; }
      }

      // Capture pre-optimistic lit state per device (for fade-through-dark)
      const preLitState = {};
      for (const id of deviceIds) {
        const device = config.getDeviceById(id);
        if (device && device.type === 'rgbww') {
          const cached = webhooks.statusCache[device.ip];
          const channels = device.channels || { r: 0, g: 1, b: 2 };
          preLitState[id] = cached && [channels.r, channels.g, channels.b].some(ch => {
            const c = cached.channels?.[ch];
            return c && c.on && c.brightness > 0;
          });
        }
      }

      // Optimistic update: immediately set cache to target state & broadcast
      for (const id of deviceIds) {
        webhooks.optimisticUpdate(id, action, params);
      }

      const results = await Promise.allSettled(
        deviceIds.map(id => {
          const p = Object.assign({}, params);
          if (preLitState[id] !== undefined) p._wasLit = preLitState[id];
          return executeAction(id, action, p);
        })
      );
      const allOk = results.every(r => r.status === 'fulfilled');
      // Delayed confirmation poll — wait for on-device transitions to finish (5s)
      setTimeout(() => webhooks.fullStatusPoll().catch(() => {}), 5000);
      if (allOk) {
        jsonResponse(res, 200, { ok: true });
      } else {
        const errors = results.filter(r => r.status === 'rejected').map(r => r.reason?.message);
        sse.broadcast('device-error', { source: 'control', errors });
        jsonResponse(res, 207, { ok: false, errors });
      }
    } catch (e) {
      jsonResponse(res, 400, { error: e.message });
    }
    return;
  }

  // --- API: UDP log ---
  if (req.method === 'GET' && req.url === '/api/log') {
    jsonResponse(res, 200, getLog());
    return;
  }

  // --- API: Chase control ---
  if (req.method === 'GET' && req.url === '/api/chase') {
    const status = chase.getStatus();
    status.savedSettings = chase.getSavedSettings(status.group);
    jsonResponse(res, 200, status);
    return;
  }

  if (req.method === 'GET' && req.url.startsWith('/api/chase/settings/')) {
    const group = decodeURIComponent(req.url.split('/api/chase/settings/')[1]);
    jsonResponse(res, 200, chase.getSavedSettings(group) || {});
    return;
  }

  if (req.method === 'POST' && req.url === '/api/chase') {
    try {
      const body = await readBody(req);
      const { group, scene, speed, fade } = JSON.parse(body);
      if (!group) throw new Error('group required');
      chase.start(group, scene, speed, fade);
      jsonResponse(res, 200, { ok: true, ...chase.getStatus() });
    } catch (e) {
      jsonResponse(res, 400, { error: e.message });
    }
    return;
  }

  if (req.method === 'DELETE' && req.url === '/api/chase') {
    chase.stop();
    jsonResponse(res, 200, { ok: true });
    return;
  }

  // --- API: Send test UDP ---
  if (req.method === 'POST' && req.url === '/api/test-udp') {
    try {
      const body = await readBody(req);
      const { command } = JSON.parse(body);
      if (!command) throw new Error('command required');
      udpServer.emit('message', Buffer.from(command), { address: '127.0.0.1', port: 0 });
      jsonResponse(res, 200, { ok: true });
    } catch (e) {
      jsonResponse(res, 400, { error: e.message });
    }
    return;
  }

  // --- API: Shelly RPC proxy ---
  if (req.method === 'POST' && req.url === '/api/shelly') {
    try {
      const body = await readBody(req);
      const { ip, method, params } = JSON.parse(body);
      if (!allowedIps.has(ip)) { jsonResponse(res, 403, { error: 'IP not allowed' }); return; }
      if (!/^Light\.\w+$/.test(method)) { jsonResponse(res, 400, { error: 'Invalid method' }); return; }
      const data = await shellyRPC(ip, method, params);
      jsonResponse(res, 200, data);
    } catch (e) {
      jsonResponse(res, 502, { error: e.message });
    }
    return;
  }

  // --- API: Light HTTP proxy ---
  if (req.method === 'GET' && req.url.startsWith('/api/light/')) {
    const match = req.url.match(/^\/api\/light\/([\d.]+)\/(\d+)\?(.*)$/);
    if (!match) { jsonResponse(res, 400, { error: 'Bad request' }); return; }
    const [, ip, id, qs] = match;
    if (!allowedIps.has(ip)) { jsonResponse(res, 403, { error: 'IP not allowed' }); return; }
    try {
      const data = await shellyHTTP(ip, id, Object.fromEntries(new URLSearchParams(qs)));
      jsonResponse(res, 200, data);
    } catch (e) {
      jsonResponse(res, 502, { error: e.message });
    }
    return;
  }

  // --- API: Discover Shelly devices on network ---
  if (req.method === 'POST' && req.url === '/api/discover') {
    if (discovery.isScanning()) {
      jsonResponse(res, 200, { scanning: true, results: discovery.getLastResults() });
    } else {
      // Run scan async — respond immediately, client polls for results
      discovery.scan().catch(() => {});
      jsonResponse(res, 200, { scanning: true, results: discovery.getLastResults() });
    }
    return;
  }

  // --- API: Get discovery status/results ---
  if (req.method === 'GET' && req.url === '/api/discover') {
    jsonResponse(res, 200, { scanning: discovery.isScanning(), results: discovery.getLastResults() });
    return;
  }

  // --- API: Assign discovered Shelly IP to a device ---
  if (req.method === 'POST' && req.url === '/api/discover/assign') {
    try {
      const body = await readBody(req);
      const { deviceId, ip } = JSON.parse(body);
      if (!deviceId || !ip) throw new Error('deviceId and ip required');
      if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) throw new Error('Invalid IP format');
      const cfg = config.get();
      const device = cfg.devices.find(d => d.id === deviceId);
      if (!device) throw new Error('Device not found: ' + deviceId);
      device.ip = ip;
      config.set(cfg);
      jsonResponse(res, 200, { ok: true, device: device.name, ip });
    } catch (e) {
      jsonResponse(res, 400, { error: e.message });
    }
    return;
  }

  // --- Serve static files from public/ ---
  let filePath = req.url.split('?')[0];
  if (filePath === '/') filePath = '/index.html';
  filePath = path.normalize(filePath);
  if (filePath.includes('..')) { res.writeHead(403); res.end(); return; }
  const fullPath = path.join(STATIC_ROOT, filePath);
  const ext = path.extname(fullPath);

  fs.readFile(fullPath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

module.exports = { handleRequest };
