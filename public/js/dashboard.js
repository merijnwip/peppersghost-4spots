// --- Dashboard rendering & device UI updates ---

let chaseState = { running: false };

function renderDashboard() {
  const container = document.getElementById('deviceZones');
  container.innerHTML = '';
  if (!config) return;

  // Group by zone
  const groups = {};
  for (const device of config.devices) {
    const g = device.group || 'Other';
    if (!groups[g]) groups[g] = [];
    groups[g].push(device);
  }

  for (const [groupName, devices] of Object.entries(groups)) {
    const zone = document.createElement('div');
    zone.className = 'zone';

    const hasRGBWW = devices.some(d => d.type === 'rgbww');
    let chaseHTML = '';
    if (hasRGBWW) {
      const scenes = config.scenes ? Object.keys(config.scenes).filter(s => s !== 'off') : ['red','blue','purple','green','white'];
      const sceneOptions = scenes.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
      const defaults = config.settings?.chase || {};
      const defaultSpeed = defaults.defaultSpeed || 1000;
      const defaultFade = defaults.defaultFade || 500;
      chaseHTML = `
        <div class="chase-controls" id="chase-${esc(groupName)}">
          <div class="chase-header">
            <span class="chase-label">Chase</span>
            <span class="chase-indicator" id="chase-indicator-${esc(groupName)}"></span>
          </div>
          <div class="chase-row">
            <select class="chase-select" id="chase-scene-${esc(groupName)}">
              ${sceneOptions}
            </select>
            <div class="chase-slider-group">
              <label>Speed</label>
              <input type="range" class="slider" min="200" max="3000" step="100" value="${defaultSpeed}" id="chase-speed-${esc(groupName)}" oninput="document.getElementById('chase-speed-val-${esc(groupName)}').textContent=this.value+'ms'">
              <span class="chase-val" id="chase-speed-val-${esc(groupName)}">${defaultSpeed}ms</span>
            </div>
            <div class="chase-slider-group">
              <label>Fade</label>
              <input type="range" class="slider" min="0" max="2000" step="500" value="${defaultFade}" id="chase-fade-${esc(groupName)}" oninput="document.getElementById('chase-fade-val-${esc(groupName)}').textContent=this.value == 0 ? 'instant' : this.value+'ms'">
              <span class="chase-val" id="chase-fade-val-${esc(groupName)}">${defaultFade === 0 ? 'instant' : defaultFade + 'ms'}</span>
            </div>
            <button class="btn chase-btn" id="chase-btn-${esc(groupName)}" onclick="toggleChase('${esc(groupName)}')">Start</button>
          </div>
        </div>
      `;
    }

    zone.innerHTML = `
      <div class="zone-header">
        <h2>${esc(groupName)}</h2>
        <span class="badge">${devices.length} device${devices.length > 1 ? 's' : ''}</span>
      </div>
      ${chaseHTML}
      <div class="zone-devices" id="zone-${esc(groupName)}"></div>
    `;
    container.appendChild(zone);

    const devContainer = zone.querySelector('.zone-devices');
    for (const device of devices) {
      devContainer.appendChild(createDeviceCard(device));
    }

    // Load saved chase settings for this group
    if (hasRGBWW) {
      loadSavedChaseSettings(groupName);
    }
  }
}

function createDeviceCard(device) {
  const card = document.createElement('div');
  card.className = 'device-card';
  card.id = 'card-' + device.id;
  card.dataset.deviceId = device.id;

  let controlsHTML = '';

  if (device.type === 'dimmer') {
    controlsHTML = `
      <div class="dimmer-controls">
        <button class="dimmer-toggle" data-action="on" onclick="controlDevice('${device.id}','on')">ON</button>
        <button class="dimmer-toggle" data-action="off" onclick="controlDevice('${device.id}','off')">OFF</button>
      </div>
      <div class="brightness-bar"><div class="brightness-fill" style="width:0%"></div></div>
    `;
  } else if (device.type === 'rgbww') {
    const scenes = config.scenes ? Object.keys(config.scenes) : ['red','blue','purple','off'];
    const sceneBtns = scenes.map(s =>
      `<button class="scene-btn" data-scene="${esc(s)}" onclick="controlDevice('${device.id}','scene',{scene:'${esc(s)}'})">${esc(s)}</button>`
    ).join('');
    controlsHTML = `
      <div class="scene-buttons">${sceneBtns}</div>
      <div class="channel-bars">
        <div class="channel-bar r"><div class="label">R</div><div class="bar"><div class="bar-fill" style="width:0%"></div></div></div>
        <div class="channel-bar g"><div class="label">G</div><div class="bar"><div class="bar-fill" style="width:0%"></div></div></div>
        <div class="channel-bar b"><div class="label">B</div><div class="bar"><div class="bar-fill" style="width:0%"></div></div></div>
      </div>
    `;
  } else if (device.type === 'warmwhite') {
    controlsHTML = `
      <div class="warmwhite-controls">
        <button class="dimmer-toggle" data-action="on" onclick="controlDevice('${device.id}','on')">ON</button>
        <button class="dimmer-toggle" data-action="off" onclick="controlDevice('${device.id}','off')">OFF</button>
      </div>
      <div class="channel-bars">
        <div class="channel-bar w"><div class="label">Warm White</div><div class="bar"><div class="bar-fill" style="width:0%"></div></div></div>
      </div>
    `;
  }

  card.innerHTML = `
    <div class="device-header">
      <div>
        <div class="device-name">${esc(device.name)}</div>
        <div class="device-ip">${esc(device.ip)} &middot; ${esc(device.type)}</div>
      </div>
      <div class="status-dot loading" title="Loading…"></div>
    </div>
    <div class="device-loading">Connecting…</div>
    <div class="device-controls" style="display:none">
    ${controlsHTML}
    </div>
  `;
  return card;
}

// --- Device control ---
async function controlDevice(deviceId, action, params) {
  try {
    const body = { deviceId, action, params: params || {} };
    const result = await api('POST', '/api/control', body);
    if (result.ok) {
      // SSE will push the update; poll once as fallback
      setTimeout(pollStatus, 500);
    } else {
      toast(`Control failed: ${result.errors?.join(', ') || 'unknown'}`, 'error');
    }
  } catch (e) {
    toast(`Control error: ${e.message}`, 'error');
  }
}

// --- Status UI update ---
function updateDeviceUI(status) {
  const card = document.getElementById('card-' + status.id);
  if (!card) return;

  const device = config.devices.find(d => d.id === status.id);
  if (!device) return;

  // Hide loading, show controls
  const loadingEl = card.querySelector('.device-loading');
  const controlsEl = card.querySelector('.device-controls');
  if (loadingEl) loadingEl.style.display = 'none';
  if (controlsEl) controlsEl.style.display = '';

  const dot = card.querySelector('.status-dot');
  dot.className = 'status-dot' + (status.online ? ' online' : '');
  dot.title = status.online ? 'Online' : (status.error ? status.error : 'Offline');
  card.classList.toggle('offline', !status.online);

  const anyTransitioning = Object.values(status.channels || {}).some(ch => ch.transitioning);
  if (anyTransitioning) dot.classList.add('transitioning');

  if (device.type === 'dimmer') {
    const ch = status.channels?.[device.channel];
    const isOn = ch?.on && ch?.brightness > 0;
    card.querySelectorAll('.dimmer-toggle').forEach(btn => {
      const isOnBtn = btn.dataset.action === 'on';
      btn.classList.toggle('on', isOnBtn ? isOn : !isOn && status.online);
    });
    const fill = card.querySelector('.brightness-fill');
    if (fill) fill.style.width = (ch?.brightness || 0) + '%';
  } else if (device.type === 'rgbww') {
    const channels = status.channels || {};
    for (const [label, info] of Object.entries(channels)) {
      const bar = card.querySelector(`.channel-bar.${label} .bar-fill`);
      if (bar) bar.style.width = (info.brightness || 0) + '%';
    }
    const activeScene = detectActiveScene(channels);
    card.querySelectorAll('.scene-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.scene === activeScene);
    });
  } else if (device.type === 'warmwhite') {
    const ch = Object.values(status.channels || {})[0];
    const isOn = ch?.on && ch?.brightness > 0;
    card.querySelectorAll('.dimmer-toggle').forEach(btn => {
      const isOnBtn = btn.dataset.action === 'on';
      btn.classList.toggle('on', isOnBtn ? isOn : !isOn && status.online);
    });
    const fill = card.querySelector('.channel-bar.w .bar-fill');
    if (fill) fill.style.width = (ch?.brightness || 0) + '%';
  }
}

function detectActiveScene(channels) {
  if (!config.scenes) return null;
  const r = channels.r?.brightness ?? 0;
  const g = channels.g?.brightness ?? 0;
  const b = channels.b?.brightness ?? 0;

  for (const [name, scene] of Object.entries(config.scenes)) {
    if (scene.r === r && scene.g === g && scene.b === b) return name;
  }
  return null;
}

// --- Chase controls ---
async function loadSavedChaseSettings(group) {
  try {
    const saved = await api('GET', '/api/chase/settings/' + encodeURIComponent(group));
    if (saved && saved.scene) {
      const sel = document.getElementById('chase-scene-' + group);
      if (sel) sel.value = saved.scene;
    }
    if (saved && saved.speed != null) {
      const sl = document.getElementById('chase-speed-' + group);
      const val = document.getElementById('chase-speed-val-' + group);
      if (sl) { sl.value = saved.speed; if (val) val.textContent = saved.speed + 'ms'; }
    }
    if (saved && saved.fade != null) {
      const sl = document.getElementById('chase-fade-' + group);
      const val = document.getElementById('chase-fade-val-' + group);
      if (sl) { sl.value = saved.fade; if (val) val.textContent = saved.fade == 0 ? 'instant' : saved.fade + 'ms'; }
    }
  } catch (e) {
    // No saved settings, use defaults — that's fine
  }
}

async function toggleChase(group) {
  console.log('toggleChase called', group, 'chaseState:', JSON.stringify(chaseState));
  if (chaseState.running && chaseState.group === group) {
    // Stop
    try {
      const r = await api('DELETE', '/api/chase');
      console.log('Chase stop response:', JSON.stringify(r));
    } catch (e) {
      console.error('Chase stop error:', e);
      toast('Chase stop failed: ' + e.message, 'error');
    }
  } else {
    // Start
    const scene = document.getElementById('chase-scene-' + group)?.value || 'red';
    const speed = parseInt(document.getElementById('chase-speed-' + group)?.value) || 1000;
    const fade = parseInt(document.getElementById('chase-fade-' + group)?.value) || 500;
    console.log('Starting chase:', { group, scene, speed, fade });
    try {
      const r = await api('POST', '/api/chase', { group, scene, speed, fade });
      console.log('Chase start response:', JSON.stringify(r));
    } catch (e) {
      console.error('Chase start error:', e);
      toast('Chase start failed: ' + e.message, 'error');
    }
  }
}

function updateChaseUI(state) {
  chaseState = state;
  const group = state.group;

  // Update all chase panels — only the active group should show "running"
  document.querySelectorAll('.chase-controls').forEach(el => {
    const elGroup = el.id.replace('chase-', '');
    const isActive = state.running && elGroup === group;
    const btn = document.getElementById('chase-btn-' + elGroup);
    const indicator = document.getElementById('chase-indicator-' + elGroup);

    if (btn) {
      btn.textContent = isActive ? 'Stop' : 'Start';
      btn.classList.toggle('chase-active', isActive);
    }
    if (indicator) {
      indicator.textContent = isActive ? 'Running' : '';
      indicator.classList.toggle('active', isActive);
    }

    // When chase is active, update the UI controls to match the current settings
    if (isActive) {
      const sceneSelect = document.getElementById('chase-scene-' + elGroup);
      if (sceneSelect && sceneSelect.value !== state.scene) sceneSelect.value = state.scene;
    }
  });
}
