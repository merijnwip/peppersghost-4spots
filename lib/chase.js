// --- Chase effect engine ---
// Runs server-side: sequentially lights up RGBWW devices in a group
// one at a time using a configurable scene color, speed, and fade.

const fs = require('fs');
const path = require('path');
const config = require('./config');
const { executeAction } = require('./devices');
const webhooks = require('./webhooks');
const sse = require('./sse');

const SETTINGS_PATH = path.join(__dirname, '..', 'chase-settings.json');

// Persisted settings per group (loaded on startup, saved on change)
let savedSettings = {};

function loadSettings() {
  try {
    savedSettings = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf-8'));
  } catch {
    savedSettings = {};
  }
}

function saveSettings() {
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(savedSettings, null, 2), 'utf-8');
}

loadSettings();

const state = {
  running: false,
  group: null,
  scene: null,
  speed: 1000,
  fade: 500,
  currentIndex: 0,
  devices: [],
  timer: null,
  fadeTimer: null,
  previousDevice: null,
};

function getDevicesForGroup(group) {
  const cfg = config.get();
  return cfg.devices.filter(d => d.group === group && d.type === 'rgbww');
}

function broadcastState() {
  sse.broadcast('chase', getStatus());
}

function getStatus() {
  return {
    running: state.running,
    group: state.group,
    scene: state.scene,
    speed: state.speed,
    fade: state.fade,
    currentIndex: state.running ? state.currentIndex : -1,
    currentDevice: state.running ? state.devices[state.currentIndex]?.id : null,
  };
}

function isRunning(group) {
  if (group) return state.running && state.group === group;
  return state.running;
}

async function step() {
  if (!state.running || state.devices.length === 0) return;

  const current = state.devices[state.currentIndex];
  const prev = state.previousDevice;

  // Phase 1: Turn off only the previous device (first step: turn off all others)
  try {
    if (prev) {
      console.log(`Chase step: ${prev.id} OFF → ${current.id} ON (${state.scene})`);
      webhooks.optimisticUpdate(prev.id, 'scene', { scene: 'off' });
      executeAction(prev.id, 'scene', { scene: 'off', transition: state.fade })
        .then(() => console.log(`  ✓ ${prev.id} off done`))
        .catch(e => console.error(`  ✗ ${prev.id} off failed:`, e.message));
    } else {
      console.log(`Chase step: ALL OFF → ${current.id} ON (${state.scene})`);
      for (const dev of state.devices) {
        if (dev.id === current.id) continue;
        webhooks.optimisticUpdate(dev.id, 'scene', { scene: 'off' });
        executeAction(dev.id, 'scene', { scene: 'off', transition: state.fade })
          .then(() => console.log(`  ✓ ${dev.id} off done`))
          .catch(e => console.error(`  ✗ ${dev.id} off failed:`, e.message));
      }
    }
  } catch (e) {
    console.error('Chase step off-phase error:', e.message);
  }

  // Phase 2: After fade completes, turn on the current device
  const delay = state.fade >= 500 ? state.fade : 100;
  state.fadeTimer = setTimeout(() => {
    if (!state.running) return;
    try {
      webhooks.optimisticUpdate(current.id, 'scene', { scene: state.scene });
      executeAction(current.id, 'scene', { scene: state.scene, transition: state.fade })
        .then(() => console.log(`  ✓ ${current.id} on done`))
        .catch(e => console.error(`  ✗ ${current.id} on failed:`, e.message));
    } catch (e) {
      console.error('Chase step on-phase error:', e.message);
    }
  }, delay);

  // Track current as previous, advance index
  state.previousDevice = current;
  state.currentIndex = (state.currentIndex + 1) % state.devices.length;
  broadcastState();
}

function start(group, scene, speed, fade) {
  const cfg = config.get();

  // Get devices for group
  const devices = getDevicesForGroup(group);
  if (devices.length === 0) throw new Error(`No RGBWW devices in group: ${group}`);

  // Stop any existing chase
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
  if (state.fadeTimer) {
    clearTimeout(state.fadeTimer);
    state.fadeTimer = null;
  }

  // Apply defaults: explicit params → saved settings → config defaults
  const saved = savedSettings[group] || {};
  const chaseDefaults = cfg.settings?.chase || {};
  const effectiveSpeed = speed ?? saved.speed ?? chaseDefaults.defaultSpeed ?? 1000;
  const effectiveFade = fade ?? saved.fade ?? chaseDefaults.defaultFade ?? 500;
  const effectiveScene = scene ?? saved.scene ?? 'red';

  // Validate scene
  if (!cfg.scenes[effectiveScene]) throw new Error(`Unknown scene: ${effectiveScene}`);

  // Persist settings for this group
  savedSettings[group] = { scene: effectiveScene, speed: effectiveSpeed, fade: effectiveFade };
  saveSettings();

  state.running = true;
  state.group = group;
  state.scene = effectiveScene;
  state.speed = effectiveSpeed;
  state.fade = effectiveFade;
  state.devices = devices;
  state.currentIndex = 0;
  state.previousDevice = null;

  console.log(`Chase started: ${group} / ${scene} @ ${effectiveSpeed}ms speed, ${effectiveFade}ms fade`);
  broadcastState();

  // Run first step immediately, then repeat
  step();
  state.timer = setInterval(step, effectiveSpeed);
}

function stop() {
  if (!state.running) return;

  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
  if (state.fadeTimer) {
    clearTimeout(state.fadeTimer);
    state.fadeTimer = null;
  }

  // Turn off only the currently lit device (chase keeps only one on at a time)
  // currentIndex was already advanced in step(), so the lit device is the previous one
  if (state.devices.length > 0) {
    const litIndex = (state.currentIndex - 1 + state.devices.length) % state.devices.length;
    const litDevice = state.devices[litIndex];
    webhooks.optimisticUpdate(litDevice.id, 'scene', { scene: 'off' });
    executeAction(litDevice.id, 'scene', { scene: 'off', transition: state.fade }).catch(() => {});
  }

  console.log(`Chase stopped: ${state.group}`);
  state.running = false;
  broadcastState();
}

// Check if a device belongs to the currently chasing group
function shouldAutoStop(deviceId) {
  if (!state.running) return false;
  const device = config.getDeviceById(deviceId);
  if (!device) return false;
  return device.group === state.group;
}

function getSavedSettings(group) {
  return savedSettings[group] || null;
}

module.exports = { start, stop, getStatus, isRunning, shouldAutoStop, getSavedSettings };
