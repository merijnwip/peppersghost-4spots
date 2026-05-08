const os = require('os');

// --- Buffered console logging (non-blocking) ---
let logBuffer = '';
let logScheduled = false;

function log(msg) {
  logBuffer += msg + '\n';
  if (!logScheduled) {
    logScheduled = true;
    setTimeout(() => {
      process.stdout.write(logBuffer);
      logBuffer = '';
      logScheduled = false;
    }, 100);
  }
}

// --- Get local network IP ---
function getLocalIP() {
  const ifaces = os.networkInterfaces();
  for (const addrs of Object.values(ifaces)) {
    for (const a of addrs) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return 'localhost';
}

// --- Read HTTP request body with size limit ---
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1e6) { req.destroy(); reject(new Error('Body too large')); }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

// --- JSON response helper ---
function jsonResponse(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

module.exports = { log, getLocalIP, readBody, jsonResponse };
