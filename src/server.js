'use strict';

const http = require('node:http');
const config = require('./config');
const { Store } = require('./db/store');
const { createDemoMatch } = require('./cricket/teams');
const { AIService } = require('./ai/aiService');
const { PubSub } = require('./ws/pubsub');
const { WsHub } = require('./ws/hub');
const { MatchSimulator } = require('./cricket/simulator');
const { createApp } = require('./app');

async function startServer() {
  const store = new Store({ filePath: config.dataFile });
  store.ensureAdmin({
    email: config.adminEmail,
    password: config.adminPassword,
    name: config.adminName,
  });

  // Ensure always-live demo match exists
  if (!store.getMatch('demo')) {
    store.upsertMatch(createDemoMatch(config.demoOversPerInnings));
  }

  const pubsub = new PubSub({ redisUrl: config.redisUrl });
  await pubsub.init();

  const aiService = new AIService(config.ai);
  const simulator = new MatchSimulator({
    store,
    pubsub,
    aiService,
    intervalMs: config.simulatorIntervalMs,
  });

  let wsHub = null;
  const app = createApp({
    store,
    pubsub,
    simulator,
    aiService,
    getWsStats: () => (wsHub ? wsHub.getStats() : { totalClients: 0, byMatch: {} }),
  });

  const server = http.createServer(app);
  wsHub = new WsHub({ server, store, pubsub });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n[server] Port ${config.port} is already in use.`);
      console.error(`         Free it or start on another port:`);
      console.error(`           cmd:        set PORT=3001 && npm start`);
      console.error(`           PowerShell: $env:PORT=3001; npm start\n`);
      process.exit(1);
    }
    console.error('[server] HTTP server error:', err.message);
    process.exit(1);
  });

  server.listen(config.port, () => {
    console.log(`\n🏏 Krikbuzz Live server running on http://localhost:${config.port}`);
    console.log(`   WebSocket hub:  ws://localhost:${config.port}/ws?matchId=demo&since=0`);
    console.log(`   Pub/Sub mode:   ${pubsub.mode}`);
    console.log(`   Admin login:    ${config.adminEmail} / ${config.adminPassword}`);
    console.log(`   Simulator:      ${config.simulatorEnabled ? `running (${config.simulatorIntervalMs}ms/ball)` : 'disabled'}\n`);

    if (config.simulatorEnabled) {
      // Emit an initial ball immediately if the match is brand new
      if (store.getLatestSeq('demo') === 0) {
        simulator.step('demo');
      }
      simulator.start('demo');
    }
  });

  const shutdown = async (signal) => {
    console.log(`\n[server] Received ${signal}, shutting down gracefully...`);
    simulator.stop();
    wsHub.close();
    await pubsub.close();
    store.flush();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});
