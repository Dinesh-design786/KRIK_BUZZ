'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');
const { Store } = require('../../src/db/store');
const { createDemoMatch } = require('../../src/cricket/teams');
const { AIService } = require('../../src/ai/aiService');
const { PubSub } = require('../../src/ws/pubsub');
const { WsHub } = require('../../src/ws/hub');
const { MatchSimulator } = require('../../src/cricket/simulator');
const { createApp } = require('../../src/app');

function connectClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const balls = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'ball') {
        balls.push({ seq: msg.seq, receivedAt: Date.now(), replayed: Boolean(msg.replayed) });
      }
    });
    ws.once('open', () => resolve({ ws, balls }));
    ws.once('error', reject);
  });
}

test('50 concurrent WS clients receive every ball within 1s + reconnect replay', async (t) => {
  const store = new Store({ inMemoryOnly: true });
  store.upsertMatch(createDemoMatch(5));
  const pubsub = new PubSub();
  const aiService = new AIService({});
  const simulator = new MatchSimulator({ store, pubsub, aiService });
  let wsHub;
  const app = createApp({ store, pubsub, simulator, aiService, getWsStats: () => wsHub.getStats() });
  const server = http.createServer(app);
  wsHub = new WsHub({ server, store, pubsub });

  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseWs = `ws://127.0.0.1:${port}/ws?matchId=demo`;

  t.after(async () => {
    simulator.stop();
    wsHub.close();
    await pubsub.close();
    await new Promise((resolve) => server.close(resolve));
  });

  // Connect 50 clients
  const clients = await Promise.all(
    Array.from({ length: 50 }, () => connectClient(`${baseWs}&since=0`))
  );

  // Emit 1 ball and measure fan-out latency across all 50 clients
  const emittedAt = Date.now();
  const { ball } = simulator.step('demo', { runs: 4 });
  assert.equal(ball.seq, 1);

  await new Promise((resolve) => setTimeout(resolve, 150));

  for (const c of clients) {
    const got = c.balls.find((b) => b.seq === 1);
    assert.ok(got, 'Every client must receive seq 1');
    assert.ok(got.receivedAt - emittedAt < 1000, `Expected fan-out < 1000ms, got ${got.receivedAt - emittedAt}ms`);
  }

  // Disconnect client 0, emit 3 balls while offline, then reconnect with since=1
  clients[0].ws.close();
  await new Promise((resolve) => setTimeout(resolve, 50));

  simulator.step('demo', { runs: 1 }); // seq 2
  simulator.step('demo', { runs: 6 }); // seq 3
  simulator.step('demo', { runs: 0 }); // seq 4

  const reconnected = await connectClient(`${baseWs}&since=1`);
  await new Promise((resolve) => setTimeout(resolve, 150));

  assert.deepEqual(
    reconnected.balls.map((b) => b.seq),
    [2, 3, 4],
    'Reconnecting client must receive exact missed balls in ascending order'
  );

  // Clean up sockets
  for (const c of clients.slice(1)) c.ws.close();
  reconnected.ws.close();
});
