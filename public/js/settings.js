// --- Settings panel with autosave ---

let saveTimeout = null;
let saving = false;
let lastSavedConfig = null;

function snapshotConfig() {
  return JSON.parse(JSON.stringify(config));
}

function detectChanges(before, after) {
  const changes = [];
  if (!before || !after) return changes;
  // Device changes
  for (const dev of (after.devices || [])) {
    const old = (before.devices || []).find(d => d.id === dev.id);
    if (!old) { changes.push({ type: 'added', device: dev.name }); continue; }
    if (old.ip !== dev.ip) changes.push({ type: 'ip', device: dev.name, from: old.ip, to: dev.ip });
    if (old.name !== dev.name) changes.push({ type: 'name', device: old.name, to: dev.name });
    if (old.group !== dev.group) changes.push({ type: 'group', device: dev.name, to: dev.group });
    if (old.fadeDuration !== dev.fadeDuration) changes.push({ type: 'fade', device: dev.name, to: dev.fadeDuration });
  }
  for (const old of (before.devices || [])) {
    if (!(after.devices || []).find(d => d.id === old.id)) changes.push({ type: 'removed', device: old.name });
  }
  // Settings changes
  if (before.settings && after.settings) {
    for (const key of Object.keys(after.settings)) {
      if (before.settings[key] !== after.settings[key]) changes.push({ type: 'setting', key, to: after.settings[key] });
    }
  }
  return changes;
}

function formatChanges(changes) {
  if (!changes.length) return '';
  const msgs = changes.slice(0, 3).map(c => {
    if (c.type === 'ip') return `${c.device}: IP → ${c.to}`;
    if (c.type === 'name') return `Renamed ${c.device} → ${c.to}`;
    if (c.type === 'group') return `${c.device}: group → ${c.to}`;
    if (c.type === 'fade') return `${c.device}: fade → ${c.to}ms`;
    if (c.type === 'added') return `Added ${c.device}`;
    if (c.type === 'removed') return `Removed ${c.device}`;
    if (c.type === 'setting') return `${c.key} → ${c.to}`;
    return '';
  }).filter(Boolean);
  if (changes.length > 3) msgs.push(`+${changes.length - 3} more`);
  return msgs.join('\n');
}

function autosave() {
  clearTimeout(saveTimeout);
  showSaveStatus('pending');
  saveTimeout = setTimeout(async () => {
    if (saving) return;
    saving = true;
    const before = lastSavedConfig;
    const changes = detectChanges(before, config);
    showSaveStatus('saving');
    try {
      const result = await api('PUT', '/api/config', config);
      if (result.ok) {
        // Verify server has the new config
        const serverConfig = await api('GET', '/api/config');
        const verified = serverConfig && serverConfig.devices;
        lastSavedConfig = snapshotConfig();
        if (verified) {
          showSaveStatus('verified');
          const detail = formatChanges(changes);
          toast(detail ? 'Saved & active on server:\n' + detail : 'Config saved & verified on server', 'success');
        } else {
          showSaveStatus('saved');
          toast('Saved, but could not verify server state', 'info');
        }
      } else {
        showSaveStatus('error');
        toast('Save failed: ' + (result.error || 'unknown'), 'error');
      }
    } catch (e) {
      showSaveStatus('error');
      toast('Save error: ' + e.message, 'error');
    }
    saving = false;
  }, 800);
}

function showSaveStatus(state) {
  const el = document.getElementById('saveStatus');
  if (!el) return;
  const labels = {
    pending: '● Unsaved changes',
    saving: '⟳ Saving…',
    saved: '✓ Saved',
    verified: '✓ Saved & verified — server is using new config',
    error: '✕ Save failed — changes not applied'
  };
  const classes = { pending: 'pending', saving: 'saving', saved: 'saved', verified: 'verified', error: 'error' };
  el.textContent = labels[state] || '';
  el.className = 'save-status ' + (classes[state] || '');
  if (state === 'saved' || state === 'verified') setTimeout(() => {
    if (el.textContent === labels[state]) { el.textContent = ''; el.className = 'save-status'; }
  }, 4000);
}

function renderSettings() {
  if (!config) return;
  renderGlobalSettings();
  renderDeviceSettings();
  renderSceneSettings();
  renderUdpSettings();
  loadConfigToEditor();
}

// --- Global settings ---
function renderGlobalSettings() {
  const container = document.getElementById('globalSettings');
  if (!container) return;
  const s = config.settings || {};
  container.innerHTML = `
    <div class="settings-grid">
      <div class="settings-row">
        <label>Default Fade (ms)</label>
        <input type="number" value="${s.defaultFadeDuration ?? 2000}" min="0" step="100"
          oninput="config.settings.defaultFadeDuration = parseInt(this.value)||0; autosave();" />
      </div>
      <div class="settings-row">
        <label>Poll Interval (ms)</label>
        <input type="number" value="${s.pollInterval ?? 3000}" min="100" step="100"
          oninput="config.settings.pollInterval = parseInt(this.value)||500; autosave();" />
      </div>
    </div>
  `;
}

// --- Device settings ---
function renderDeviceSettings() {
  const container = document.getElementById('deviceSettings');
  container.innerHTML = '';

  const groups = {};
  for (const device of config.devices) {
    const g = device.group || 'Other';
    if (!groups[g]) groups[g] = [];
    groups[g].push(device);
  }

  for (const [groupName, devices] of Object.entries(groups)) {
    const section = document.createElement('div');
    section.className = 'device-group';
    section.innerHTML = `<div class="device-group-header">${esc(groupName)} <span class="badge">${devices.length}</span></div>`;
    const list = document.createElement('div');
    list.className = 'device-group-list';

    for (const device of devices) {
      const card = document.createElement('div');
      card.className = 'device-edit-card';
      card.innerHTML = `
        <div class="device-edit-header">
          <strong>${esc(device.name)}</strong>
          <div class="device-edit-actions">
            <span class="badge badge-type">${esc(device.type)}</span>
            <button class="btn btn-sm btn-danger" onclick="removeDevice('${device.id}')" title="Remove">✕</button>
          </div>
        </div>
        <div class="settings-grid">
          <div class="settings-row"><label>Name</label><input type="text" value="${esc(device.name)}" data-device="${device.id}" data-field="name" oninput="updateDeviceField(this)" /></div>
          <div class="settings-row"><label>IP Address</label><input type="text" value="${esc(device.ip)}" data-device="${device.id}" data-field="ip" oninput="updateDeviceField(this)" /></div>
          <div class="settings-row"><label>Group</label><input type="text" value="${esc(device.group)}" data-device="${device.id}" data-field="group" oninput="updateDeviceField(this)" /></div>
          <div class="settings-row"><label>Fade (ms)</label><input type="number" value="${device.fadeDuration}" data-device="${device.id}" data-field="fadeDuration" oninput="updateDeviceField(this)" /></div>
        </div>
      `;
      list.appendChild(card);
    }
    section.appendChild(list);
    container.appendChild(section);
  }

  const addRow = document.createElement('div');
  addRow.className = 'btn-row';
  addRow.innerHTML = '<button class="btn" onclick="addDevice()">+ Add Device</button>';
  container.appendChild(addRow);
}

function addDevice() {
  const id = 'device-' + Date.now();
  config.devices.push({
    id, name: 'New Device', group: 'NEW', type: 'dimmer',
    ip: '192.168.1.1', channel: 0, fadeDuration: config.settings?.defaultFadeDuration || 0
  });
  renderSettings();
  renderDashboard();
  autosave();
}

function removeDevice(deviceId) {
  if (!confirm('Remove this device?')) return;
  config.devices = config.devices.filter(d => d.id !== deviceId);
  renderSettings();
  renderDashboard();
  autosave();
}

// --- Scene settings ---
function renderSceneSettings() {
  const container = document.getElementById('sceneSettings');
  if (!config.scenes) { container.innerHTML = '<p>No scenes defined</p>'; return; }

  let html = '<div class="scene-grid">';
  for (const [name, scene] of Object.entries(config.scenes)) {
    const color = `rgb(${Math.round(scene.r * 2.55)},${Math.round(scene.g * 2.55)},${Math.round(scene.b * 2.55)})`;
    html += `<div class="scene-edit-card">
      <div class="scene-edit-header">
        <div class="scene-preview" style="background:${color}"></div>
        <strong>${esc(name)}</strong>
        <button class="btn btn-sm btn-danger" onclick="removeScene('${esc(name)}')" title="Remove">✕</button>
      </div>
      <div class="scene-sliders">
        <div class="scene-slider"><span class="scene-label r">R</span>
          <input type="range" min="0" max="100" value="${scene.r}" class="slider slider-r" oninput="updateScene('${esc(name)}','r',this.value); this.nextElementSibling.textContent=this.value" />
          <span class="scene-val">${scene.r}</span></div>
        <div class="scene-slider"><span class="scene-label g">G</span>
          <input type="range" min="0" max="100" value="${scene.g}" class="slider slider-g" oninput="updateScene('${esc(name)}','g',this.value); this.nextElementSibling.textContent=this.value" />
          <span class="scene-val">${scene.g}</span></div>
        <div class="scene-slider"><span class="scene-label b">B</span>
          <input type="range" min="0" max="100" value="${scene.b}" class="slider slider-b" oninput="updateScene('${esc(name)}','b',this.value); this.nextElementSibling.textContent=this.value" />
          <span class="scene-val">${scene.b}</span></div>
      </div>
    </div>`;
  }
  html += '</div>';
  html += '<div class="btn-row"><button class="btn" onclick="addScene()">+ Add Scene</button></div>';
  container.innerHTML = html;
}

function updateScene(name, ch, val) {
  if (!config.scenes[name]) return;
  config.scenes[name][ch] = parseInt(val) || 0;
  const scene = config.scenes[name];
  const cards = document.querySelectorAll('.scene-edit-card');
  for (const card of cards) {
    if (card.querySelector('strong')?.textContent === name) {
      card.querySelector('.scene-preview').style.background =
        `rgb(${Math.round(scene.r*2.55)},${Math.round(scene.g*2.55)},${Math.round(scene.b*2.55)})`;
    }
  }
  autosave();
}

function addScene() {
  const name = prompt('Scene name:');
  if (!name || config.scenes[name]) return;
  config.scenes[name] = { r: 0, g: 0, b: 0 };
  renderSceneSettings();
  autosave();
}

function removeScene(name) {
  if (!confirm('Remove scene "' + name + '"?')) return;
  delete config.scenes[name];
  renderSceneSettings();
  autosave();
}

// --- UDP command settings ---
function renderUdpSettings() {
  const container = document.getElementById('udpSettings');
  if (!config.udpCommands) { container.innerHTML = '<p>No commands defined</p>'; return; }
  const cmds = Object.entries(config.udpCommands);

  let html = `<div class="udp-count">${cmds.length} commands mapped</div>`;
  html += '<div class="udp-list">';
  for (const [cmd, mapping] of cmds) {
    const devId = Array.isArray(mapping.deviceId) ? mapping.deviceId.join(', ') : mapping.deviceId;
    html += `<div class="udp-edit-row">
      <input type="text" class="udp-cmd-input" value="${esc(cmd)}" data-orig-cmd="${esc(cmd)}" onchange="renameUdpCmd(this)" title="Command name" />
      <span class="udp-arrow">→</span>
      <span class="udp-target">${esc(devId)}</span>
      <span class="badge badge-type">${esc(mapping.action)}${mapping.scene ? ':' + esc(mapping.scene) : ''}</span>
      <button class="btn btn-sm btn-danger" onclick="removeUdpCmd('${esc(cmd)}')" title="Remove">✕</button>
    </div>`;
  }
  html += '</div>';
  html += '<div class="btn-row"><button class="btn" onclick="addUdpCmd()">+ Add Command</button></div>';
  container.innerHTML = html;
}

function renameUdpCmd(input) {
  const origCmd = input.dataset.origCmd;
  const newCmd = input.value.trim().toLowerCase();
  if (!newCmd || newCmd === origCmd) { input.value = origCmd; return; }
  if (config.udpCommands[newCmd]) { toast('Command already exists', 'error'); input.value = origCmd; return; }
  config.udpCommands[newCmd] = config.udpCommands[origCmd];
  delete config.udpCommands[origCmd];
  input.dataset.origCmd = newCmd;
  autosave();
}

function addUdpCmd() {
  const cmd = prompt('UDP command name:');
  if (!cmd) return;
  const key = cmd.trim().toLowerCase();
  if (config.udpCommands[key]) { toast('Already exists', 'error'); return; }
  const firstDevice = config.devices[0]?.id || 'unknown';
  config.udpCommands[key] = { deviceId: firstDevice, action: 'on' };
  renderUdpSettings();
  autosave();
}

function removeUdpCmd(cmd) {
  delete config.udpCommands[cmd];
  renderUdpSettings();
  autosave();
}

// --- Device field updates ---
function updateDeviceField(input) {
  const deviceId = input.dataset.device;
  const field = input.dataset.field;
  const device = config.devices.find(d => d.id === deviceId);
  if (!device) return;
  if (field === 'fadeDuration') {
    device[field] = parseInt(input.value, 10) || 0;
  } else {
    device[field] = input.value;
  }
  autosave();
}

// --- Manual save (for raw JSON) ---
async function saveSettings() {
  try {
    const result = await api('PUT', '/api/config', config);
    if (result.ok) {
      toast('Configuration saved', 'success');
      showSaveStatus('saved');
      await loadConfig();
    } else {
      toast('Save failed: ' + (result.error || 'unknown'), 'error');
    }
  } catch (e) {
    toast('Save error: ' + e.message, 'error');
  }
}

function loadConfigToEditor() {
  const el = document.getElementById('configJson');
  if (el) el.value = JSON.stringify(config, null, 2);
}

async function saveRawConfig() {
  try {
    const raw = document.getElementById('configJson').value;
    const parsed = JSON.parse(raw);
    const result = await api('PUT', '/api/config', parsed);
    if (result.ok) {
      toast('Configuration saved from JSON', 'success');
      showSaveStatus('saved');
      await loadConfig();
    } else {
      toast('Save failed: ' + (result.error || 'unknown'), 'error');
    }
  } catch (e) {
    toast('Invalid JSON: ' + e.message, 'error');
  }
}

async function resetConfig() {
  if (!confirm('Reset all configuration to defaults? This cannot be undone.')) return;
  try {
    await api('POST', '/api/config/reset');
    toast('Configuration reset to defaults', 'success');
    await loadConfig();
  } catch (e) {
    toast('Reset failed: ' + e.message, 'error');
  }
}
