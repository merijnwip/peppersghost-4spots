// --- UDP Monitor ---
let lastLogTotal = 0;

function renderLogEntry(entry) {
  const time = new Date(entry.ts).toLocaleTimeString();
  const resultClass = entry.result === 'OK' ? 'ok' : (entry.matched ? 'fail' : 'unknown');
  return `<div class="log-entry">
    <span class="log-time">${esc(time)}</span>
    <span class="log-cmd">${esc(entry.cmd)}</span>
    <span class="log-action">${esc(entry.action || '—')}</span>
    <span class="log-result ${resultClass}">${esc(entry.result)}</span>
  </div>`;
}

function prependLogEntry(entry) {
  const container = document.getElementById('logEntries');
  const empty = container.querySelector('.log-empty');
  if (empty) empty.remove();
  container.insertAdjacentHTML('afterbegin', renderLogEntry(entry));
  document.getElementById('logCount').textContent = `${entry.n} total`;
  lastLogTotal = entry.n;
}

async function pollLog() {
  try {
    const data = await api('GET', '/api/log');
    document.getElementById('logCount').textContent = `${data.total} total`;

    const container = document.getElementById('logEntries');
    if (!data.log || data.log.length === 0) {
      container.innerHTML = '<div class="log-empty">No UDP commands received yet</div>';
      return;
    }

    if (data.total !== lastLogTotal) {
      lastLogTotal = data.total;
      container.innerHTML = data.log.map(renderLogEntry).reverse().join('');
    }
  } catch (e) {
    // Silent
  }
}

async function sendTestUdp() {
  const input = document.getElementById('udpTestInput');
  const cmd = input.value.trim();
  if (!cmd) return;
  try {
    await api('POST', '/api/test-udp', { command: cmd });
    toast(`Sent: "${cmd}"`, 'info');
    input.value = '';
    setTimeout(pollLog, 300);
    setTimeout(pollStatus, 800);
  } catch (e) {
    toast(`Test send failed: ${e.message}`, 'error');
  }
}
