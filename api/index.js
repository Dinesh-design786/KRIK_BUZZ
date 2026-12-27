'use strict';

const path = require('node:path');
const config = require('../src/config');
const { Store } = require('../src/db/store');
const { createDemoMatch } = require('../src/cricket/teams');
const { AIService } = require('../src/ai/aiService');
const { PubSub } = require('../src/ws/pubsub');
const { MatchSimulator } = require('../src/cricket/simulator');
const { createApp } = require('../src/app');

// Vercel serverless functions only allow writes inside /tmp
const dataFile = process.env.VERCEL
  ? path.join('/tmp', 'krikbuzz-db.json')
  : config.dataFile;

const store = new Store({ filePath: dataFile });
store.ensureAdmin({
  email: config.adminEmail,
  password: config.adminPassword,
  name: config.adminName,
});

if (!store.getMatch('demo')) {
  store.upsertMatch(createDemoMatch(config.demoOversPerInnings));
}

const pubsub = new PubSub();
const aiService = new AIService(config.ai);
const simulator = new MatchSimulator({
  store,
  pubsub,
  aiService,
  intervalMs: config.simulatorIntervalMs,
});

// Seed initial deliveries on cold start so the match centre is immediately populated
if (store.getLatestSeq('demo') === 0) {
  for (let i = 0; i < 8; i += 1) {
    simulator.step('demo');
  }
}

const app = createApp({
  store,
  pubsub,
  simulator,
  aiService,
  getWsStats: () => ({ totalClients: 0, byMatch: {}, mode: 'serverless' }),
});

module.exports = app;
