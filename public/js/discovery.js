// --- Shelly Network Discovery ---

let discoveryResults = [];
let discoveryScanning = false;
let discoveryPollTimer = null;

async function startDiscovery() {
  const btn = document.getElementById('discoverBtn');
  btn.disabled = true;
  btn.textContent = 'Scanning...';
  document.getElementById('discoverStatus').textContent = 'Scanning network for Shelly devices...';
  document.getElementById('discoverResults').innerHTML = '<div class="log-empty">Scanning...</div>';
  discoveryScanning = true;

  try {
    await api('POST', '/api/discover');
  } catch (e) {
    toast('Discovery failed: ' + e.message, 'error');
  }

  // Poll for results
  if (discoveryPollTimer) clearInterval(discoveryPollTimer);
  discoveryPollTimer = setInterval(pollDiscovery, 1000);
}

async function pollDiscovery() {
  try {
    const data = await api('GET', '/api/discover');
    discoveryResults = data.results || [];
    discoveryScanning = data.scanning;
    renderDiscoveryResults();

    if (!discoveryScanning) {
      clearInterval(discoveryPollTimer);
      discoveryPollTimer = null;
      const btn = document.getElementById('discoverBtn');
      btn.disabled = false;
      btn.textContent = 'Scan Network';
      document.getElementById('discoverStatus').textContent =
        discoveryResults.length > 0
          ? `Found ${discoveryResults.length} Shelly device(s)`
          : 'No Shelly devices found on the network';
    }
  } catch (e) {
    // silent retry
  }
}

function renderDiscoveryResults() {
  const container = document.getElementById('discoverResults');
  if (!discoveryResults.length) {
    if (discoveryScanning) {
      container.innerHTML = '<div class="log-empty">Scanning...</div>';
    } else {
      container.innerHTML = '<div class="log-empty">No devices found. Make sure Shellys are on the same network.</div>';
    }
    return;
  }

  // Build a set of currently assigned IPs for quick lookup
  const assignedIPs = new Set((config?.devices || []).map(d => d.ip));

  let html = '<table class="discover-table"><tr><th>IP Address</th><th>Model</th><th>MAC</th><th>Firmware</th><th>Status</th><th>Assign</th></tr>';
  for (const dev of discoveryResults) {
    const model = dev.type || dev.app || '—';
    const mac = dev.mac || '—';
    const fw = dev.fw_id || dev.fw || '—';
    const isAssigned = assignedIPs.has(dev.ip);
    const statusBadge = isAssigned
      ? '<span class="badge badge-green">Assigned</span>'
      : '<span class="badge badge-dim">Unassigned</span>';

    // Build assign dropdown
    const options = (config?.devices || []).map(d =>
      `<option value="${esc(d.id)}" ${d.ip === dev.ip ? 'selected' : ''}>${esc(d.name)}</option>`
    ).join('');

    html += `<tr>
      <td class="discover-ip">${esc(dev.ip)}</td>
      <td>${esc(model)}</td>
      <td class="discover-mac">${esc(mac)}</td>
      <td class="discover-fw">${esc(fw)}</td>
      <td>${statusBadge}</td>
      <td>
        <div class="discover-assign-row">
          <select class="discover-select" id="assign-${esc(dev.ip.replace(/\./g, '-'))}">
            <option value="">— Select device —</option>
            ${options}
          </select>
          <button class="btn btn-sm btn-primary" onclick="assignDevice('${esc(dev.ip)}')">Assign</button>
        </div>
      </td>
    </tr>`;
  }
  html += '</table>';
  container.innerHTML = html;
}

async function assignDevice(ip) {
  const selectId = 'assign-' + ip.replace(/\./g, '-');
  const select = document.getElementById(selectId);
  if (!select || !select.value) {
    toast('Select a device to assign this IP to', 'error');
    return;
  }
  const deviceId = select.value;
  try {
    const result = await api('POST', '/api/discover/assign', { deviceId, ip });
    if (result.ok) {
      toast(`Assigned ${ip} → ${result.device}`, 'success');
      await loadConfig();
      renderDiscoveryResults();
    } else {
      toast('Assign failed: ' + (result.error || 'unknown'), 'error');
    }
  } catch (e) {
    toast('Assign error: ' + e.message, 'error');
  }
}
