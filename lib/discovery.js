const http = require('http');
const os = require('os');
const { log } = require('./utils');

let scanning = false;
let lastResults = [];

// --- Get local subnet info ---
function getSubnets() {
  const subnets = [];
  const ifaces = os.networkInterfaces();
  for (const addrs of Object.values(ifaces)) {
    for (const a of addrs) {
      if (a.family === 'IPv4' && !a.internal && a.netmask === '255.255.255.0') {
        const parts = a.address.split('.');
        subnets.push(parts.slice(0, 3).join('.'));
      }
    }
  }
  return subnets;
}

// --- Probe a single IP for /shelly endpoint ---
function probeIP(ip, timeoutMs) {
  return new Promise(resolve => {
    const req = http.get(`http://${ip}/shelly`, { timeout: timeoutMs }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          const info = JSON.parse(data);
          resolve({ ip, ...info, online: true });
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

// --- Scan subnet in batches ---
async function scanSubnet(subnet, onProgress) {
  const BATCH_SIZE = 30;
  const TIMEOUT_MS = 1500;
  const found = [];

  for (let start = 1; start < 255; start += BATCH_SIZE) {
    const batch = [];
    for (let i = start; i < Math.min(start + BATCH_SIZE, 255); i++) {
      batch.push(probeIP(`${subnet}.${i}`, TIMEOUT_MS));
    }
    const results = await Promise.all(batch);
    for (const r of results) {
      if (r) found.push(r);
    }
    if (onProgress) onProgress(Math.min(start + BATCH_SIZE, 254), 254, found.length);
  }

  return found;
}

// --- Full network scan ---
async function scan() {
  if (scanning) return { scanning: true, results: lastResults };
  scanning = true;

  const subnets = getSubnets();
  if (subnets.length === 0) {
    scanning = false;
    return { error: 'No local subnets found', results: [] };
  }

  log(`[Discovery] Scanning ${subnets.length} subnet(s): ${subnets.join(', ')}`);
  const allFound = [];

  for (const subnet of subnets) {
    const found = await scanSubnet(subnet, (current, total, count) => {
      if (current % 60 === 0 || current >= total) {
        log(`[Discovery] ${subnet}.* — ${current}/${total} scanned, ${count} found`);
      }
    });
    allFound.push(...found);
  }

  lastResults = allFound;
  scanning = false;
  log(`[Discovery] Complete — ${allFound.length} Shelly device(s) found`);
  return { scanning: false, results: allFound };
}

function isScanning() { return scanning; }
function getLastResults() { return lastResults; }

module.exports = { scan, isScanning, getLastResults, getSubnets };
