// --- Shelly Gen2 Webhook registration & handling ---
// Registers light.on / light.off webhooks on each device so the Shelly
// pushes state changes to the server instantly (no polling needed).

const config = require('./config');
const { shellyHTTP, shellyRPC, shellyRPCPost } = require('./shelly');
const { getLocalIP } = require('./utils');
const sse = require('./sse');

// --- In-memory status cache (updated by webhooks + slow fallback poll) ---
const statusCache = {};

function getChannelsForDevice(device) {
  if (device.type === 'dimmer') return [device.channel];
  if (device.type === 'rgbww') return Object.values(device.channels || { r: 0, g: 1, b: 2 });
  if (device.type === 'warmwhite') return [device.channels?.w ?? 0];
  return [];
}

// Build the status object shape expected by the UI, from the cache
function buildStatusFromCache() {
  const cfg = config.get();
  return cfg.devices.map(device => {
    const cached = statusCache[device.ip];
    if (!cached || !cached.online) {
      return { id: device.id, online: false, channels: {}, error: cached?.error };
    }
    const status = { id: device.id, online: true, channels: {} };
    if (device.type === 'dimmer') {
      const ch = device.channel;
      const chData = cached.channels[ch];
      if (chData) status.channels[ch] = chData;
    } else if (device.type === 'warmwhite') {
      const ch = device.channels?.w ?? 0;
      const chData = cached.channels[ch];
      if (chData) status.channels[ch] = chData;
    } else if (device.type === 'rgbww') {
      const channels = device.channels || { r: 0, g: 1, b: 2 };
      for (const [label, ch] of Object.entries(channels)) {
        const chData = cached.channels[ch];
        if (chData) status.channels[label] = { ch, ...chData };
      }
    }
    return status;
  });
}

// --- Handle incoming webhook GET from a Shelly device ---
function handleWebhook(query) {
  const ip = query.ip;
  const ch = parseInt(query.ch, 10);
  const event = query.event; // 'on' or 'off'
  const brightness = query.bri !== undefined ? parseInt(query.bri, 10) : undefined;

  if (!ip || isNaN(ch)) return;

  // Ensure cache entry exists
  if (!statusCache[ip]) statusCache[ip] = { online: true, channels: {}, lastSeen: Date.now() };
  const cached = statusCache[ip];
  cached.online = true;
  cached.lastSeen = Date.now();

  // If this channel has a recent optimistic update, skip the webhook brightness —
  // the Shelly fires light.on at transition START with interpolated (wrong) brightness.
  const existing = cached.channels[ch];
  if (existing && existing._optimisticUntil && Date.now() < existing._optimisticUntil) {
    // Only update the on/off state if it matches the optimistic target
    // (don't let a mid-transition "on" event override our target brightness)
    return;
  }

  cached.channels[ch] = {
    on: event === 'on',
    brightness: event === 'on' ? (brightness ?? 100) : 0,
    transitioning: false,
  };

  // Enforce maxBrightness: if a device reports brightness above its limit, correct it
  if (event === 'on' && brightness !== undefined) {
    const cfg = config.get();
    const device = cfg.devices.find(d => d.ip === ip);
    if (device && device.maxBrightness && brightness > device.maxBrightness) {
      console.log(`[maxBrightness] ${device.name} ch${ch} webhook reported ${brightness}% — clamping to ${device.maxBrightness}%`);
      shellyHTTP(ip, ch, { turn: 'on', brightness: device.maxBrightness }).catch(() => {});
      cached.channels[ch].brightness = device.maxBrightness;
    }
  }

  // Broadcast updated status to all SSE clients immediately
  sse.broadcast('status', buildStatusFromCache());
}

// --- Optimistic cache update after a control action ---
// Sets the cache to the expected target state immediately so the UI
// reflects the intent, not the mid-transition hardware state.
function optimisticUpdate(deviceId, action, params) {
  const device = config.getDeviceById(deviceId);
  if (!device) return;

  const cfg = config.get();
  const ip = device.ip;
  if (!statusCache[ip]) statusCache[ip] = { online: true, channels: {}, lastSeen: Date.now() };
  const cached = statusCache[ip];
  cached.online = true;
  cached.lastSeen = Date.now();

  // On-device transition is ~3s; protect optimistic values for 5s
  const guard = Date.now() + 5000;

  if (device.type === 'dimmer') {
    const on = action === 'on';
    const bri = on ? (params?.brightness ?? 100) : 0;
    cached.channels[device.channel] = { on, brightness: bri, transitioning: on, _optimisticUntil: guard };
  } else if (device.type === 'warmwhite') {
    const ch = device.channels?.w ?? 0;
    const on = action === 'on';
    const bri = on ? (params?.brightness ?? 100) : 0;
    cached.channels[ch] = { on, brightness: bri, transitioning: on, _optimisticUntil: guard };
  } else if (device.type === 'rgbww') {
    const channels = device.channels || { r: 0, g: 1, b: 2 };
    if (action === 'scene') {
      const scene = cfg.scenes?.[params?.scene];
      if (!scene) return;
      for (const [label, ch] of Object.entries(channels)) {
        const bri = scene[label] ?? 0;
        cached.channels[ch] = { on: bri > 0, brightness: bri, transitioning: true, _optimisticUntil: guard };
      }
    } else if (action === 'channel') {
      const ch = channels[params?.channel];
      if (ch === undefined) return;
      const bri = params?.brightness ?? 0;
      cached.channels[ch] = { on: bri > 0, brightness: bri, transitioning: true, _optimisticUntil: guard };
    } else if (action === 'on') {
      const scene = cfg.scenes?.white;
      if (scene) {
        for (const [label, ch] of Object.entries(channels)) {
          const bri = scene[label] ?? 0;
          cached.channels[ch] = { on: bri > 0, brightness: bri, transitioning: true, _optimisticUntil: guard };
        }
      }
    } else if (action === 'off') {
      for (const [, ch] of Object.entries(channels)) {
        cached.channels[ch] = { on: false, brightness: 0, transitioning: true, _optimisticUntil: guard };
      }
    }
  }

  sse.broadcast('status', buildStatusFromCache());
}

// --- Register webhooks on a single device ---
async function registerOnDevice(device, serverBase) {
  const channels = getChannelsForDevice(device);
  if (channels.length === 0) return;

  // Clear existing webhooks first
  await shellyRPCPost(device.ip, 'Webhook.DeleteAll', {});

  for (const ch of channels) {
    // light.on webhook — includes brightness via URL token replacement
    const onUrl = `${serverBase}/api/webhook?ip=${device.ip}&ch=${ch}&event=on&bri=\${status["light:${ch}"].brightness}`;
    await shellyRPCPost(device.ip, 'Webhook.Create', {
      cid: ch,
      enable: true,
      event: 'light.on',
      name: `hub-on-${ch}`,
      urls: [onUrl],
    });

    // light.off webhook
    const offUrl = `${serverBase}/api/webhook?ip=${device.ip}&ch=${ch}&event=off`;
    await shellyRPCPost(device.ip, 'Webhook.Create', {
      cid: ch,
      enable: true,
      event: 'light.off',
      name: `hub-off-${ch}`,
      urls: [offUrl],
    });
  }
}

// --- Register webhooks on all configured devices ---
async function registerAll(serverPort) {
  const cfg = config.get();
  const serverIP = getLocalIP();
  const serverBase = `http://${serverIP}:${serverPort}`;
  console.log(`║  Registering webhooks → ${serverBase}/api/webhook`);

  for (const device of cfg.devices) {
    try {
      await registerOnDevice(device, serverBase);
      console.log(`║    ✓ ${device.id.padEnd(16)} ${device.ip} (${getChannelsForDevice(device).length * 2} hooks)`);
    } catch (e) {
      console.log(`║    ✗ ${device.id.padEnd(16)} ${device.ip} — ${e.message}`);
    }
  }
}

// --- Slow fallback poll: full status refresh + online/offline detection ---
async function fullStatusPoll() {
  const cfg = config.get();
  const { shellyRPC: rpc } = require('./shelly');

  const results = await Promise.allSettled(cfg.devices.map(async (device) => {
    const channels = getChannelsForDevice(device);
    const channelData = {};

    // Try to get status for all channels in parallel
    const chResults = await Promise.allSettled(
      channels.map(ch => rpc(device.ip, 'Light.GetStatus', { id: ch }).then(data => ({ ch, data })))
    );

    let anyOk = false;
    for (const r of chResults) {
      if (r.status === 'fulfilled') {
        anyOk = true;
        const { ch, data } = r.value;
        channelData[ch] = {
          on: data.output,
          brightness: data.brightness,
          transitioning: !!data.transition,
        };
      }
    }

    if (anyOk) {
      if (!statusCache[device.ip]) statusCache[device.ip] = { online: false, channels: {} };
      statusCache[device.ip].online = true;
      statusCache[device.ip].lastSeen = Date.now();
      // Merge channel data, but don't overwrite optimistic values that haven't expired
      for (const [ch, data] of Object.entries(channelData)) {
        const existing = statusCache[device.ip].channels[ch];
        if (existing && existing._optimisticUntil && Date.now() < existing._optimisticUntil) {
          continue; // skip — optimistic value still valid
        }
        statusCache[device.ip].channels[ch] = data;
      }

      // Enforce maxBrightness: if any channel exceeds the limit, correct it on the device
      if (device.maxBrightness) {
        for (const [ch, data] of Object.entries(channelData)) {
          if (data.on && data.brightness > device.maxBrightness) {
            console.log(`[maxBrightness] ${device.name} ch${ch} at ${data.brightness}% — clamping to ${device.maxBrightness}%`);
            shellyHTTP(device.ip, parseInt(ch, 10), { turn: 'on', brightness: device.maxBrightness }).catch(() => {});
            statusCache[device.ip].channels[ch].brightness = device.maxBrightness;
          }
        }
      }
    } else {
      statusCache[device.ip] = { online: false, channels: {}, error: 'Timeout' };
    }
  }));

  // Broadcast the full status
  sse.broadcast('status', buildStatusFromCache());
}

module.exports = { registerAll, handleWebhook, fullStatusPoll, optimisticUpdate, buildStatusFromCache, statusCache };
