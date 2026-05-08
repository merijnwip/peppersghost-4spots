const dgram = require('dgram');
const config = require('./config');
const { executeAction, getAllStatus } = require('./devices');
const { log } = require('./utils');
const sse = require('./sse');
const chase = require('./chase');
const webhooks = require('./webhooks');

const UDP_LOG_MAX = 200;
const udpLog = [];
let udpCount = 0;

function addUdpLog(entry) {
  udpLog.push(entry);
  if (udpLog.length > UDP_LOG_MAX) udpLog.shift();
}

function getLog() {
  return { log: udpLog, total: udpCount };
}

// --- UDP Server ---
const udpServer = dgram.createSocket('udp4');

udpServer.on('message', (msg, rinfo) => {
  const raw = msg.toString().trim();

  udpCount++;
  const cmd = raw.toLowerCase();
  const n = udpCount;
  const ts = new Date().toISOString();
  const cfg = config.get();

  const mapping = cfg.udpCommands[cmd];
  if (!mapping) {
    log(`[UDP #${n}] Unknown: "${raw}" from ${rinfo.address}`);
    const logEntry = { n, ts, cmd: raw, from: rinfo.address, matched: false, action: null, result: 'unknown command' };
    addUdpLog(logEntry);
    sse.broadcast('udp', logEntry);
    return;
  }

  // --- Chase commands ---
  if (mapping.action === 'chase') {
    const actionDesc = `${mapping.group} → chase:${mapping.scene}`;
    log(`[UDP #${n}] "${raw}" → ${actionDesc}`);
    try {
      chase.start(mapping.group, mapping.scene, mapping.speed, mapping.fade);
      const logEntry = { n, ts, cmd: raw, from: rinfo.address, matched: true, action: actionDesc, result: 'OK' };
      addUdpLog(logEntry);
      sse.broadcast('udp', logEntry);
    } catch (e) {
      const logEntry = { n, ts, cmd: raw, from: rinfo.address, matched: true, action: actionDesc, result: e.message };
      addUdpLog(logEntry);
      sse.broadcast('udp', logEntry);
      sse.broadcast('device-error', { source: 'udp', command: raw, errors: [e.message] });
    }
    return;
  }

  if (mapping.action === 'chase-stop') {
    const actionDesc = `${mapping.group || 'all'} → chase-stop`;
    log(`[UDP #${n}] "${raw}" → ${actionDesc}`);
    chase.stop();
    const logEntry = { n, ts, cmd: raw, from: rinfo.address, matched: true, action: actionDesc, result: 'OK' };
    addUdpLog(logEntry);
    sse.broadcast('udp', logEntry);
    return;
  }

  const deviceIds = Array.isArray(mapping.deviceId) ? mapping.deviceId : [mapping.deviceId];

  // Auto-stop chase if any target device belongs to the active chase group
  for (const id of deviceIds) {
    if (chase.shouldAutoStop(id)) { chase.stop(); break; }
  }

  const actionDesc = `${deviceIds.join(',')} → ${mapping.action}${mapping.scene ? ':' + mapping.scene : ''}`;
  log(`[UDP #${n}] "${raw}" → ${actionDesc}`);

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
  const action = mapping.action;
  const baseParams = {};
  if (mapping.scene) baseParams.scene = mapping.scene;
  if (mapping.brightness !== undefined) baseParams.brightness = mapping.brightness;
  if (mapping.channel) baseParams.channel = mapping.channel;
  for (const id of deviceIds) {
    webhooks.optimisticUpdate(id, action, baseParams);
  }

  const promises = deviceIds.map(deviceId => {
    const params = Object.assign({}, baseParams);
    if (preLitState[deviceId] !== undefined) params._wasLit = preLitState[deviceId];
    return executeAction(deviceId, action, params);
  });

  Promise.allSettled(promises).then(results => {
    const allOk = results.every(r => r.status === 'fulfilled');
    const result = allOk ? 'OK' : results.map(r => r.status === 'fulfilled' ? 'OK' : r.reason?.message).join(', ');
    log(`  [UDP #${n}] -> ${result}`);
    const logEntry = { n, ts, cmd: raw, from: rinfo.address, matched: true, action: actionDesc, result };
    addUdpLog(logEntry);
    // Push instant updates via SSE
    sse.broadcast('udp', logEntry);
    if (!allOk) {
      const errors = results.filter(r => r.status === 'rejected').map(r => r.reason?.message);
      sse.broadcast('device-error', { source: 'udp', command: raw, errors });
    }
    getAllStatus().then(s => sse.broadcast('status', s)).catch(() => {});
  });
});

function start(port) {
  return new Promise((resolve) => {
    udpServer.on('listening', () => {
      const addr = udpServer.address();
      try {
        udpServer.setRecvBufferSize(1024 * 1024);
        console.log(`UDP recv buffer set to ${udpServer.getRecvBufferSize()} bytes`);
      } catch (e) {
        console.warn('Could not set UDP recv buffer:', e.message);
      }
      console.log(`UDP server listening on ${addr.address}:${addr.port}`);
      resolve();
    });
    udpServer.bind(port);
  });
}

module.exports = { start, getLog, udpServer };
