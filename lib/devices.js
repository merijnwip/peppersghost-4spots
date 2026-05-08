const fs = require('fs');
const path = require('path');
const config = require('./config');
const { shellyHTTP, shellyRPC, queueCommand } = require('./shelly');
const { statusCache } = require('./webhooks');

const STATE_PATH = path.join(__dirname, '..', 'state.json');
let savedState = {};

function loadState() {
  try {
    savedState = JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8'));
  } catch {
    savedState = {};
  }
}

function saveState() {
  fs.writeFileSync(STATE_PATH, JSON.stringify(savedState, null, 2), 'utf-8');
}

function recordState(deviceId, action, params) {
  savedState[deviceId] = { action, params: params || {} };
  saveState();
}

// --- Dimmer: on/off with fade ---
function dimmerAction(device, action, brightness) {
  const cfg = config.get();
  const turn = action === 'on' ? 'on' : 'off';
  const bri = action === 'on' ? (brightness ?? 100) : 0;
  const fade = device.fadeDuration ?? cfg.settings.defaultFadeDuration;
  const params = { turn, brightness: bri };
  if (fade > 0) params.transition = fade;
  return queueCommand(device.ip, () =>
    shellyHTTP(device.ip, device.channel, params)
  );
}

// --- Warm white: on/off with fade ---
function warmwhiteAction(device, action, brightness) {
  const cfg = config.get();
  const ch = device.channels.w ?? 0;
  const turn = action === 'on' ? 'on' : 'off';
  const bri = action === 'on' ? (brightness ?? 100) : 0;
  const fade = device.fadeDuration ?? cfg.settings.defaultFadeDuration;
  const params = { turn, brightness: bri };
  if (fade > 0) params.transition = fade;
  return queueCommand(device.ip, () =>
    shellyHTTP(device.ip, ch, params)
  );
}

// --- RGBWW scene: set each channel to the scene's brightness ---
// If the device is currently showing a color and a new color is requested,
// fade to off first, wait, then fade to the new color.
function rgbwwScene(device, sceneName, fadeOverride, wasLitOverride) {
  const cfg = config.get();
  const scene = cfg.scenes[sceneName];
  if (!scene) throw new Error(`Unknown scene: ${sceneName}`);

  const fade = fadeOverride !== undefined ? fadeOverride : (device.fadeDuration ?? cfg.settings.defaultFadeDuration);
  const channels = device.channels || { r: 0, g: 1, b: 2 };
  const trans = fade >= 500 ? { transition: fade } : {};

  // Clamp brightness to device maxBrightness if set
  const max = device.maxBrightness;
  const r = max ? Math.min(scene.r, max) : scene.r;
  const g = max ? Math.min(scene.g, max) : scene.g;
  const b = max ? Math.min(scene.b, max) : scene.b;

  const isNewColor = r > 0 || g > 0 || b > 0;

  // Use the pre-optimistic lit state if provided (API path), otherwise check cache (UDP/chase path)
  let isCurrentlyLit;
  if (wasLitOverride !== undefined) {
    isCurrentlyLit = wasLitOverride;
  } else {
    const cached = statusCache[device.ip];
    isCurrentlyLit = cached && [channels.r, channels.g, channels.b].some(ch => {
      const c = cached.channels?.[ch];
      return c && c.on && c.brightness > 0;
    });
  }

  // If switching between colors, fade to off first
  if (isNewColor && isCurrentlyLit) {
    const offParams = Object.assign({ turn: 'off', brightness: 0 }, trans);
    return queueCommand(device.ip, () =>
      Promise.all([
        shellyHTTP(device.ip, channels.r, offParams),
        shellyHTTP(device.ip, channels.g, offParams),
        shellyHTTP(device.ip, channels.b, offParams),
      ]).then(() => new Promise(resolve => {
        const delay = fade >= 500 ? fade : 100;
        setTimeout(() => {
          Promise.all([
            shellyHTTP(device.ip, channels.r, Object.assign({ turn: r > 0 ? 'on' : 'off', brightness: r || 0 }, trans)),
            shellyHTTP(device.ip, channels.g, Object.assign({ turn: g > 0 ? 'on' : 'off', brightness: g || 0 }, trans)),
            shellyHTTP(device.ip, channels.b, Object.assign({ turn: b > 0 ? 'on' : 'off', brightness: b || 0 }, trans)),
          ]).then(resolve).catch(resolve);
        }, delay);
      }))
    );
  }

  return queueCommand(device.ip, () => Promise.all([
    shellyHTTP(device.ip, channels.r, Object.assign({ turn: r > 0 ? 'on' : 'off', brightness: r || 0 }, trans)),
    shellyHTTP(device.ip, channels.g, Object.assign({ turn: g > 0 ? 'on' : 'off', brightness: g || 0 }, trans)),
    shellyHTTP(device.ip, channels.b, Object.assign({ turn: b > 0 ? 'on' : 'off', brightness: b || 0 }, trans)),
  ]));
}

// --- RGBWW raw channel control ---
function rgbwwChannelSet(device, channel, brightness) {
  const cfg = config.get();
  const fade = device.fadeDuration ?? cfg.settings.defaultFadeDuration;
  const ch = device.channels[channel];
  if (ch === undefined) throw new Error(`Unknown channel: ${channel}`);
  const bri = device.maxBrightness ? Math.min(brightness, device.maxBrightness) : brightness;
  const params = { turn: bri > 0 ? 'on' : 'off', brightness: bri };
  if (fade >= 500) params.transition = fade;
  return queueCommand(device.ip, () =>
    shellyHTTP(device.ip, ch, params)
  );
}

// --- Execute a configured action on a device ---
function executeAction(deviceId, action, params) {
  const device = config.getDeviceById(deviceId);
  if (!device) return Promise.reject(new Error(`Unknown device: ${deviceId}`));

  // Record the intended state
  recordState(deviceId, action, params);

  switch (device.type) {
    case 'dimmer':
      return dimmerAction(device, action, params?.brightness);
    case 'warmwhite':
      if (action === 'scene') throw new Error('Scenes not supported on warmwhite');
      return warmwhiteAction(device, action, params?.brightness);
    case 'rgbww':
      if (action === 'scene') return rgbwwScene(device, params?.scene, params?.transition, params?._wasLit);
      if (action === 'channel') return rgbwwChannelSet(device, params?.channel, params?.brightness ?? 0);
      if (action === 'on') return rgbwwScene(device, 'white', params?.transition, params?._wasLit);
      if (action === 'off') return rgbwwScene(device, 'off', params?.transition, params?._wasLit);
      throw new Error(`Unknown action: ${action}`);
    default:
      return Promise.reject(new Error(`Unknown device type: ${device.type}`));
  }
}

// --- Status polling ---
async function getDeviceStatus(device) {
  const status = { id: device.id, online: false, channels: {} };
  try {
    if (device.type === 'dimmer') {
      const data = await shellyRPC(device.ip, 'Light.GetStatus', { id: device.channel });
      status.online = true;
      status.channels[device.channel] = {
        on: data.output,
        brightness: data.brightness,
        transitioning: !!data.transition,
      };
    } else if (device.type === 'warmwhite') {
      const ch = device.channels.w ?? 0;
      const data = await shellyRPC(device.ip, 'Light.GetStatus', { id: ch });
      status.online = true;
      status.channels[ch] = {
        on: data.output,
        brightness: data.brightness,
        transitioning: !!data.transition,
      };
    } else if (device.type === 'rgbww') {
      const channels = device.channels || { r: 0, g: 1, b: 2 };
      const results = await Promise.all(
        Object.entries(channels).map(async ([label, ch]) => {
          const data = await shellyRPC(device.ip, 'Light.GetStatus', { id: ch });
          return [label, {
            ch,
            on: data.output,
            brightness: data.brightness,
            transitioning: !!data.transition,
          }];
        })
      );
      status.online = true;
      for (const [label, info] of results) {
        status.channels[label] = info;
      }
    }
  } catch (e) {
    status.online = false;
    status.error = e.message;
  }
  return status;
}

async function getAllStatus() {
  const cfg = config.get();
  const results = await Promise.allSettled(cfg.devices.map(d => getDeviceStatus(d)));
  return results.map(r => r.status === 'fulfilled' ? r.value : { id: 'unknown', online: false, error: r.reason?.message });
}

async function restoreState() {
  loadState();
  const entries = Object.entries(savedState);
  if (entries.length === 0) {
    console.log('No saved state to restore');
    return;
  }
  console.log(`Restoring state for ${entries.length} device(s)...`);
  const results = await Promise.allSettled(
    entries.map(([deviceId, { action, params }]) => {
      console.log(`  Restoring ${deviceId} → ${action}${params?.scene ? ':' + params.scene : ''}`);
      return executeAction(deviceId, action, params);
    })
  );
  const ok = results.filter(r => r.status === 'fulfilled').length;
  const fail = results.filter(r => r.status === 'rejected').length;
  console.log(`State restored: ${ok} OK, ${fail} failed`);
}

module.exports = { executeAction, getDeviceStatus, getAllStatus, restoreState };
