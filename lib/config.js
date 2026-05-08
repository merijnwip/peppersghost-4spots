const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'config.json');

let config;

function defaultConfig() {
  return {
    settings: {
      defaultFadeDuration: 2000,
      pollInterval: 3000,
    },
    devices: [
      // 2x Shelly Pro Dimmer 2PM — BASEMENT (4 spots across 2 devices)
      { id: 'basement-spot1', name: 'BASEMENT Spot 1', group: 'BASEMENT', type: 'dimmer', ip: '192.168.1.10', channel: 0, fadeDuration: 2000 },
      { id: 'basement-spot2', name: 'BASEMENT Spot 2', group: 'BASEMENT', type: 'dimmer', ip: '192.168.1.10', channel: 1, fadeDuration: 2000 },
      { id: 'basement-spot3', name: 'BASEMENT Spot 3', group: 'BASEMENT', type: 'dimmer', ip: '192.168.1.11', channel: 0, fadeDuration: 2000 },
      { id: 'basement-spot4', name: 'BASEMENT Spot 4', group: 'BASEMENT', type: 'dimmer', ip: '192.168.1.11', channel: 1, fadeDuration: 2000 },
      // 6x Shelly Pro RGBWW PM — SUMMARY (RGB LED strips)
      { id: 'summary-1', name: 'SUMMARY-1', group: 'SUMMARY', type: 'rgbww', ip: '192.160.170.217', channels: { r: 0, g: 1, b: 2 }, fadeDuration: 2000 },
      { id: 'summary-2', name: 'SUMMARY-2', group: 'SUMMARY', type: 'rgbww', ip: '192.160.170.203', channels: { r: 0, g: 1, b: 2 }, fadeDuration: 2000 },
      { id: 'summary-3', name: 'SUMMARY-3', group: 'SUMMARY', type: 'rgbww', ip: '192.168.1.22', channels: { r: 0, g: 1, b: 2 }, fadeDuration: 2000 },
      { id: 'summary-4', name: 'SUMMARY-4', group: 'SUMMARY', type: 'rgbww', ip: '192.160.170.219', channels: { r: 0, g: 1, b: 2 }, fadeDuration: 2000 },
      { id: 'summary-5', name: 'SUMMARY-5', group: 'SUMMARY', type: 'rgbww', ip: '192.160.170.172', channels: { r: 0, g: 1, b: 2 }, fadeDuration: 2000 },
      // 1x Shelly Pro RGBWW PM — TTTDIA (warm white roof)
      { id: 'tttdia', name: 'TTTDIA', group: 'TTTDIA', type: 'warmwhite', ip: '192.168.1.30', channels: { w: 0 }, fadeDuration: 2000 },
      // 1x Shelly Pro RGBWW PM — RAINCURTAIN (warm white)
      { id: 'raincurtain', name: 'RAINCURTAIN', group: 'RAINCURTAIN', type: 'warmwhite', ip: '192.168.1.31', channels: { w: 0 }, fadeDuration: 2000 },
    ],
    scenes: {
      red:    { r: 100, g: 0,   b: 0   },
      blue:   { r: 0,   g: 0,   b: 100 },
      purple: { r: 100, g: 0,   b: 100 },
      green:  { r: 0,   g: 100, b: 0   },
      white:  { r: 100, g: 100, b: 100 },
      off:    { r: 0,   g: 0,   b: 0   },
    },
    udpCommands: {
      'basement-spot1-on':  { deviceId: 'basement-spot1', action: 'on' },
      'basement-spot1-off': { deviceId: 'basement-spot1', action: 'off' },
      'basement-spot2-on':  { deviceId: 'basement-spot2', action: 'on' },
      'basement-spot2-off': { deviceId: 'basement-spot2', action: 'off' },
      'basement-spot3-on':  { deviceId: 'basement-spot3', action: 'on' },
      'basement-spot3-off': { deviceId: 'basement-spot3', action: 'off' },
      'basement-spot4-on':  { deviceId: 'basement-spot4', action: 'on' },
      'basement-spot4-off': { deviceId: 'basement-spot4', action: 'off' },
      'basement-all-on':    { deviceId: ['basement-spot1','basement-spot2','basement-spot3','basement-spot4'], action: 'on' },
      'basement-all-off':   { deviceId: ['basement-spot1','basement-spot2','basement-spot3','basement-spot4'], action: 'off' },
      'summary1-red':    { deviceId: 'summary-1', action: 'scene', scene: 'red' },
      'summary1-blue':   { deviceId: 'summary-1', action: 'scene', scene: 'blue' },
      'summary1-purple': { deviceId: 'summary-1', action: 'scene', scene: 'purple' },
      'summary1-off':    { deviceId: 'summary-1', action: 'scene', scene: 'off' },
      'summary2-red':    { deviceId: 'summary-2', action: 'scene', scene: 'red' },
      'summary2-blue':   { deviceId: 'summary-2', action: 'scene', scene: 'blue' },
      'summary2-purple': { deviceId: 'summary-2', action: 'scene', scene: 'purple' },
      'summary2-off':    { deviceId: 'summary-2', action: 'scene', scene: 'off' },
      'summary3-red':    { deviceId: 'summary-3', action: 'scene', scene: 'red' },
      'summary3-blue':   { deviceId: 'summary-3', action: 'scene', scene: 'blue' },
      'summary3-purple': { deviceId: 'summary-3', action: 'scene', scene: 'purple' },
      'summary3-off':    { deviceId: 'summary-3', action: 'scene', scene: 'off' },
      'summary4-red':    { deviceId: 'summary-4', action: 'scene', scene: 'red' },
      'summary4-blue':   { deviceId: 'summary-4', action: 'scene', scene: 'blue' },
      'summary4-purple': { deviceId: 'summary-4', action: 'scene', scene: 'purple' },
      'summary4-off':    { deviceId: 'summary-4', action: 'scene', scene: 'off' },
      'summary5-red':    { deviceId: 'summary-5', action: 'scene', scene: 'red' },
      'summary5-blue':   { deviceId: 'summary-5', action: 'scene', scene: 'blue' },
      'summary5-purple': { deviceId: 'summary-5', action: 'scene', scene: 'purple' },
      'summary5-off':    { deviceId: 'summary-5', action: 'scene', scene: 'off' },
      'tttdia-on':  { deviceId: 'tttdia', action: 'on' },
      'tttdia-off': { deviceId: 'tttdia', action: 'off' },
      'raincurtain-on':  { deviceId: 'raincurtain', action: 'on' },
      'raincurtain-off': { deviceId: 'raincurtain', action: 'off' },
    },
  };
}

function load() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
    config = JSON.parse(raw);
    console.log('Config loaded from config.json');
  } catch (e) {
    console.log('No config.json found, generating defaults...');
    config = defaultConfig();
    save();
  }
}

function save() {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8');
}

function get() {
  return config;
}

function set(newConfig) {
  config = newConfig;
  save();
}

function reset() {
  config = defaultConfig();
  save();
}

function getAllowedIPs() {
  const ips = new Set();
  for (const d of config.devices) {
    if (d.ip) ips.add(d.ip);
  }
  return ips;
}

function getDeviceById(id) {
  return config.devices.find(d => d.id === id);
}

module.exports = { load, save, get, set, reset, defaultConfig, getAllowedIPs, getDeviceById };
