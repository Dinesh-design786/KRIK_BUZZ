'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Store } = require('../../src/db/store');
const { createDemoMatch } = require('../../src/cricket/teams');
const { AIService } = require('../../src/ai/aiService');
const { PubSub } = require('../../src/ws/pubsub');
const { MatchSimulator } = require('../../src/cricket/simulator');
const { createApp } = require('../../src/app');

async function startTestServer() {
  const store = new Store({ inMemoryOnly: true });
  store.ensureAdmin({ email: 'admin@test.live', password: 'password123', name: 'Test Admin' });
  store.upsertMatch(createDemoMatch(5));

  const pubsub = new PubSub();
  const aiService = new AIService({});
  const simulator = new MatchSimulator({ store, pubsub, aiService });
  const app = createApp({ store, pubsub, simulator, aiService });
  const server = http.createServer(app);

  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    store,
    close: async () => {
      simulator.stop();
      await pubsub.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function reqJson(baseUrl, path, { method = 'GET', token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

test('full Krikbuzz Live API contract', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());

  // 1. Health check
  const health = await reqJson(ctx.baseUrl, '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.status, 'ok');

  // 2. Signup ignores client-supplied role and enforces 'fan'
  const fanSignup = await reqJson(ctx.baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email: 'fan1@test.live', password: 'secret123', name: 'Fan One', role: 'admin' },
  });
  assert.equal(fanSignup.status, 201);
  assert.ok(fanSignup.json.token);
  assert.equal(fanSignup.json.user.role, 'fan');
  const fanToken = fanSignup.json.token;

  // 3. Admin login
  const adminLogin = await reqJson(ctx.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { email: 'admin@test.live', password: 'password123' },
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.json.user.role, 'admin');
  const adminToken = adminLogin.json.token;

  // 4. Simulate is ADMIN ONLY
  const unauthSim = await reqJson(ctx.baseUrl, '/api/matches/demo/simulate', { method: 'POST', body: {} });
  assert.equal(unauthSim.status, 401);

  const fanSim = await reqJson(ctx.baseUrl, '/api/matches/demo/simulate', {
    method: 'POST',
    token: fanToken,
    body: {},
  });
  assert.equal(fanSim.status, 403);

  // 5. Prediction before over 1 starts (exact match for 6-10 runs -> 10 pts)
  const pred1 = await reqJson(ctx.baseUrl, '/api/matches/demo/predictions', {
    method: 'POST',
    token: fanToken,
    body: { innings: 1, over: 1, bucket: '6-10' },
  });
  assert.equal(pred1.status, 201);

  // Duplicate prediction blocked (409)
  const dupPred = await reqJson(ctx.baseUrl, '/api/matches/demo/predictions', {
    method: 'POST',
    token: fanToken,
    body: { innings: 1, over: 1, bucket: '0-5' },
  });
  assert.equal(dupPred.status, 409);

  // Bowl 6 legal deliveries totalling 8 runs (bucket 6-10)
  for (const r of [1, 1, 2, 0, 4, 0]) {
    const sim = await reqJson(ctx.baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      token: adminToken,
      body: { runs: r },
    });
    assert.equal(sim.status, 200);
  }

  // Over 1 is now locked for a second fan
  const fan2 = await reqJson(ctx.baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email: 'fan2@test.live', password: 'secret123', name: 'Fan Two' },
  });
  const lockedPred = await reqJson(ctx.baseUrl, '/api/matches/demo/predictions', {
    method: 'POST',
    token: fan2.json.token,
    body: { innings: 1, over: 1, bucket: '6-10' },
  });
  assert.equal(lockedPred.status, 409);

  // Leaderboard reflects 10 points for exact prediction
  const lb = await reqJson(ctx.baseUrl, '/api/matches/demo/leaderboard');
  assert.equal(lb.status, 200);
  assert.equal(lb.json.leaderboard[0].name, 'Fan One');
  assert.equal(lb.json.leaderboard[0].points, 10);

  // Balls replay endpoint ?since=3 returns seq 4, 5, 6
  const replay = await reqJson(ctx.baseUrl, '/api/matches/demo/balls?since=3');
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.json.balls.map((b) => b.seq), [4, 5, 6]);

  // Ask the match (grounded)
  const ask = await reqJson(ctx.baseUrl, '/api/matches/demo/ask', {
    method: 'POST',
    body: { question: 'Who is the top scorer?' },
  });
  assert.equal(ask.status, 200);
  assert.ok(ask.json.answer.length > 0);

  // Chat moderation returns 422
  const abuse = await reqJson(ctx.baseUrl, '/api/matches/demo/chat', {
    method: 'POST',
    token: fanToken,
    body: { text: 'shut up asshole' },
  });
  assert.equal(abuse.status, 422);

  // Chat rate limit: 5 allowed, 6th returns 429
  for (let i = 1; i <= 5; i += 1) {
    const okMsg = await reqJson(ctx.baseUrl, '/api/matches/demo/chat', {
      method: 'POST',
      token: fanToken,
      body: { text: `Great shot number ${i}!` },
    });
    assert.equal(okMsg.status, 201);
  }
  const limited = await reqJson(ctx.baseUrl, '/api/matches/demo/chat', {
    method: 'POST',
    token: fanToken,
    body: { text: 'One more message!' },
  });
  assert.equal(limited.status, 429);
});
