const http = require('http');
const config = require('./lib/config');
const { handleRequest } = require('./lib/api');
const udp = require('./lib/udp');
const { restoreState, getAllStatus } = require('./lib/devices');
const { getLocalIP } = require('./lib/utils');
const sse = require('./lib/sse');
const webhooks = require('./lib/webhooks');

const HTTP_PORT = 3000;
const UDP_PORT = 5001;

// --- Crash protection: log and keep running ---
process.on('uncaughtException', (err) => {
  console.error('UNCAUGHT EXCEPTION:', err.stack || err.message || err);
});
process.on('unhandledRejection', (reason) => {
  console.error('UNHANDLED REJECTION:', reason?.stack || reason);
});

// --- Load config ---
config.load();

// --- Start UDP server ---
udp.start(UDP_PORT);

// --- Start HTTP server ---
const server = http.createServer(handleRequest);

server.listen(HTTP_PORT, () => {
  const ip = getLocalIP();
  const cfg = config.get();
  console.log('');
  console.log('╔══════════════════════════════════════════════╗');
  console.log('║   EuroCucina Quooker Lighting Control Hub    ║');
  console.log('╠══════════════════════════════════════════════╣');
  console.log(`║  Web UI:  http://${ip}:${HTTP_PORT}`);
  console.log(`║  UDP:     ${ip}:${UDP_PORT}`);
  console.log('╠══════════════════════════════════════════════╣');
  console.log('║  Devices:');
  for (const d of cfg.devices) {
    console.log(`║    ${d.name.padEnd(20)} ${d.ip.padEnd(16)} [${d.type}]`);
  }
  console.log('╠══════════════════════════════════════════════╣');
  console.log(`║  UDP Commands: ${Object.keys(cfg.udpCommands).length} mapped`);
  console.log('╚══════════════════════════════════════════════╝');
  console.log('');

  // State restore disabled for now
  // restoreState().catch(e => console.error('State restore error:', e.message));

  // --- Initial full poll to populate cache ---
  webhooks.fullStatusPoll().catch(() => {});

  // --- Register webhooks on all Shelly devices ---
  webhooks.registerAll(HTTP_PORT).then(() => {
    console.log('║  Webhook registration complete');
    console.log('╚══════════════════════════════════════════════╝');
  }).catch(e => {
    console.error('Webhook registration error:', e.message);
  });

  // --- Slow fallback poll (30s) for online/offline detection ---
  const fallbackMs = 30000;
  setInterval(() => {
    webhooks.fullStatusPoll().catch(() => {});
  }, fallbackMs);
  console.log(`║  Fallback status poll every ${fallbackMs / 1000}s`);
});
