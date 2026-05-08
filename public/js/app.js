// --- App init, state, SSE + fallback polling, tab switching ---

let config = null;
let statuses = {};
let pollTimer = null;
let logPollTimer = null;
let eventSource = null;

async function loadConfig() {
  config = await api('GET', '/api/config');
  lastSavedConfig = typeof snapshotConfig === 'function' ? snapshotConfig() : JSON.parse(JSON.stringify(config));
  renderDashboard();
  renderSettings();
  updateConnInfo();
}

function updateConnInfo() {
  const el = document.getElementById('connInfo');
  const nDevices = config?.devices?.length || 0;
  const nCommands = config?.udpCommands ? Object.keys(config.udpCommands).length : 0;
  const mode = eventSource && eventSource.readyState === EventSource.OPEN ? 'Live (SSE)' : 'Polling';
  el.innerHTML = `${nDevices} devices &middot; ${nCommands} UDP commands<br>${mode}`;
}

async function pollStatus() {
  try {
    const data = await api('GET', '/api/status');
    if (Array.isArray(data)) {
      for (const s of data) {
        statuses[s.id] = s;
        updateDeviceUI(s);
      }
    }
  } catch (e) {
    // Silently retry
  }
}

// --- Tabs ---
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('panel-' + tab.dataset.tab).classList.add('active');
    if (tab.dataset.tab === 'monitor') pollLog();
    if (tab.dataset.tab === 'settings') renderSettings();
  });
});

// Enter key support for UDP test input
document.getElementById('udpTestInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') sendTestUdp();
});

// --- SSE connection ---
function connectSSE() {
  if (eventSource) eventSource.close();
  eventSource = new EventSource('/api/events');

  eventSource.addEventListener('status', (e) => {
    try {
      const data = JSON.parse(e.data);
      if (Array.isArray(data)) {
        for (const s of data) {
          statuses[s.id] = s;
          updateDeviceUI(s);
        }
      }
    } catch {}
  });

  eventSource.addEventListener('udp', (e) => {
    try {
      const entry = JSON.parse(e.data);
      // Live-update monitor
      prependLogEntry(entry);
      // Show toast for UDP commands on dashboard
      if (entry.matched) {
        const resultClass = entry.result === 'OK' ? 'success' : 'error';
        toast(`UDP: ${entry.cmd} → ${entry.result}`, resultClass);
      } else {
        toast(`UDP: unknown command "${entry.cmd}"`, 'info');
      }
    } catch {}
  });

  eventSource.addEventListener('device-error', (e) => {
    try {
      const data = JSON.parse(e.data);
      const src = data.source === 'udp' ? `UDP "${data.command}"` : 'Control';
      const msgs = (data.errors || []).join(', ');
      toast(`${src} error: ${msgs}`, 'error');
    } catch {}
  });

  eventSource.addEventListener('chase', (e) => {
    try {
      const data = JSON.parse(e.data);
      updateChaseUI(data);
    } catch {}
  });

  eventSource.addEventListener('open', () => {
    updateConnInfo();
    // With SSE active, slow down fallback polling (hardware state drift only)
    clearInterval(pollTimer);
    pollTimer = setInterval(pollStatus, 10000);
  });

  eventSource.addEventListener('error', () => {
    updateConnInfo();
    // SSE lost — speed up polling as fallback
    clearInterval(pollTimer);
    pollTimer = setInterval(pollStatus, config?.settings?.pollInterval || 500);
    // Try to reconnect SSE after a delay (browser auto-reconnects but we update UI)
    setTimeout(updateConnInfo, 3000);
  });
}

// --- Init ---
async function init() {
  await loadConfig();
  await pollStatus();

  // Fetch initial chase state
  try {
    const cs = await api('GET', '/api/chase');
    updateChaseUI(cs);
  } catch {}

  // Start SSE for instant updates
  connectSSE();

  // Fallback poll (slow when SSE is active, fast when not)
  pollTimer = setInterval(pollStatus, 10000);

  logPollTimer = setInterval(() => {
    if (!eventSource || eventSource.readyState !== EventSource.OPEN) {
      if (document.querySelector('.tab[data-tab="monitor"]').classList.contains('active')) {
        pollLog();
      }
    }
  }, 2000);
}

init();
