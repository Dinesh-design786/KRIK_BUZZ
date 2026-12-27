'use strict';

const path = require('node:path');
const express = require('express');
const cors = require('cors');
const { createAuthMiddleware } = require('./auth/auth');
const { createAuthRouter } = require('./routes/auth');
const { createMatchesRouter } = require('./routes/matches');

function createApp({ store, pubsub, simulator, aiService, getWsStats }) {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  // Basic security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Required contract: GET /api/health -> { "status": "ok" }
  app.get('/api/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
      pubsubMode: pubsub ? pubsub.mode : 'local',
      ws: getWsStats ? getWsStats() : { totalClients: 0, byMatch: {} },
    });
  });

  const { requireAuth, optionalAuth, requireRole } = createAuthMiddleware(store);

  app.use('/api/auth', createAuthRouter({ store, requireAuth }));
  app.use(
    '/api/matches',
    createMatchesRouter({
      store,
      pubsub,
      simulator,
      aiService,
      requireAuth,
      optionalAuth,
      requireRole,
    })
  );

  // Serve static PWA frontend
  const publicDir = path.resolve(__dirname, '../public');
  app.use(express.static(publicDir));

  // SPA fallback for non-API routes
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API route not found.' });
    }
    return res.sendFile(path.join(publicDir, 'index.html'));
  });

  // Global error handler
  app.use((err, _req, res, _next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON request body.' });
    }
    console.error('[api] Unhandled error:', err);
    return res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

module.exports = { createApp };
