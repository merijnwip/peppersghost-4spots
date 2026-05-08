const http = require('http');

// Keep-alive agent: reuses TCP connections to Shelly devices
const keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 4, keepAliveMsecs: 30000 });

// --- Shelly HTTP light endpoint ---
function shellyHTTP(ip, ch, params) {
  const qs = new URLSearchParams(params).toString();
  const url = `http://${ip}/light/${ch}?${qs}`;
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 2000, agent: keepAliveAgent }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode >= 400) {
          return reject(new Error(`Shelly ${ip}/ch${ch}: HTTP ${res.statusCode} - ${data.trim()}`));
        }
        try {
          const parsed = JSON.parse(data);
          resolve(parsed);
        } catch {
          // Non-JSON response is usually an error message from Shelly
          const msg = data.trim();
          if (msg && !msg.startsWith('{')) {
            reject(new Error(`Shelly ${ip}/ch${ch}: ${msg}`));
          } else {
            resolve(data);
          }
        }
      });
    });
    req.on('error', (e) => reject(new Error(`Shelly ${ip}/ch${ch}: ${e.message}`)));
    req.on('timeout', () => { req.destroy(); reject(new Error(`Shelly ${ip}/ch${ch}: Timeout`)); });
  });
}

// --- Shelly RPC endpoint ---
function shellyRPC(ip, method, params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    qs.set(k, typeof v === 'object' ? JSON.stringify(v) : v);
  }
  const url = `http://${ip}/rpc/${method}?${qs}`;
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 2000 }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch { resolve(data); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
  });
}

// --- Per-device command queue (serializes HTTP calls to the same Shelly) ---
const deviceQueues = {};

function queueCommand(ip, fn) {
  if (!deviceQueues[ip]) deviceQueues[ip] = Promise.resolve();
  const p = deviceQueues[ip].then(fn);
  deviceQueues[ip] = p.catch(() => {});
  return p;
}

// --- Shelly RPC via POST (for complex params like webhook URLs) ---
function shellyRPCPost(ip, method, params) {
  const body = JSON.stringify(params || {});
  const url = `http://${ip}/rpc/${method}`;
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const req = http.request({
      hostname: urlObj.hostname,
      port: urlObj.port || 80,
      path: urlObj.pathname,
      method: 'POST',
      timeout: 5000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch { resolve(data); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    req.write(body);
    req.end();
  });
}

module.exports = { shellyHTTP, shellyRPC, shellyRPCPost, queueCommand };
