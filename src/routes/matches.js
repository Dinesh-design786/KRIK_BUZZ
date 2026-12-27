'use strict';

const express = require('express');
const { VALID_BUCKETS } = require('../db/store');
const { computeScorecard, isOverLocked, extractMatchFacts } = require('../cricket/scorecard');
const { createChatRateLimiter } = require('../middleware/rateLimit');
const config = require('../config');

function createMatchesRouter({ store, pubsub, simulator, aiService, requireAuth, optionalAuth, requireRole }) {
  const router = express.Router();
  const chatRateLimit = createChatRateLimiter({
    max: config.chatRateLimitMax,
    windowMs: config.chatRateLimitWindowMs,
  });

  function ensureMatch(req, res) {
    const match = store.getMatch(req.params.id);
    if (!match) {
      res.status(404).json({ error: `Match not found: ${req.params.id}` });
      return null;
    }
    return match;
  }

  // GET /api/matches
  router.get('/', (_req, res) => {
    const matches = store.listMatches().map((m) => {
      const balls = store.getBalls(m.id, 0);
      const scorecard = computeScorecard(m, balls);
      return {
        ...m,
        scorecard,
      };
    });
    return res.status(200).json({ matches });
  });

  // GET /api/matches/:id
  router.get('/:id', (req, res) => {
    const match = ensureMatch(req, res);
    if (!match) return;
    const balls = store.getBalls(match.id, 0);
    const scorecard = computeScorecard(match, balls);
    const summaries = store.getInningsSummaries(match.id);
    return res.status(200).json({ match, scorecard, summaries });
  });

  // GET /api/matches/:id/balls?since=<seq> -> { "balls": [...] }
  router.get('/:id/balls', (req, res) => {
    const match = ensureMatch(req, res);
    if (!match) return;
    const since = req.query.since !== undefined ? Number(req.query.since) : 0;
    if (Number.isNaN(since) || since < 0) {
      return res.status(400).json({ error: 'Query parameter "since" must be a non-negative integer.' });
    }
    const balls = store.getBalls(match.id, Math.floor(since));
    return res.status(200).json({
      matchId: match.id,
      since: Math.floor(since),
      latestSeq: store.getLatestSeq(match.id),
      balls,
    });
  });

  // GET /api/matches/:id/predictions (user's own predictions)
  router.get('/:id/predictions', requireAuth, (req, res) => {
    const match = ensureMatch(req, res);
    if (!match) return;
    const predictions = store.getPredictions(match.id, { userId: req.user.id });
    return res.status(200).json({ predictions });
  });

  // POST /api/matches/:id/predictions { innings, over, bucket }
  router.post('/:id/predictions', requireAuth, (req, res) => {
    const match = ensureMatch(req, res);
    if (!match) return;

    const rawInnings = Number(req.body?.innings);
    const rawOver = Number(req.body?.over);
    const bucket = String(req.body?.bucket || '').trim();

    if (!Number.isInteger(rawInnings) || rawInnings < 1 || rawInnings > 2) {
      return res.status(400).json({ error: 'innings must be 1 or 2.' });
    }
    if (!Number.isInteger(rawOver) || rawOver < 1) {
      return res.status(400).json({ error: 'over must be a positive integer.' });
    }
    if (!VALID_BUCKETS.includes(bucket)) {
      return res.status(400).json({
        error: `bucket must be one of: ${VALID_BUCKETS.join(', ')}.`,
      });
    }

    const balls = store.getBalls(match.id, 0);
    const scorecard = computeScorecard(match, balls);
    const lock = isOverLocked(scorecard, rawInnings, rawOver);
    if (lock.locked) {
      return res.status(409).json({ error: `Prediction locked: ${lock.reason}` });
    }

    try {
      const prediction = store.createPrediction({
        matchId: match.id,
        userId: req.user.id,
        userName: req.user.name,
        cycle: match.cycle || 1,
        innings: rawInnings,
        over: rawOver,
        bucket,
      });
      return res.status(201).json({ prediction });
    } catch (err) {
      if (err.code === 'DUPLICATE_PREDICTION') {
        return res.status(409).json({ error: err.message });
      }
      return res.status(500).json({ error: 'Failed to save prediction.' });
    }
  });

  // GET /api/matches/:id/leaderboard
  router.get('/:id/leaderboard', (req, res) => {
    const match = ensureMatch(req, res);
    if (!match) return;
    const leaderboard = store.getLeaderboard(match.id);
    return res.status(200).json({ matchId: match.id, leaderboard });
  });

  // GET /api/matches/:id/chat
  router.get('/:id/chat', (req, res) => {
    const match = ensureMatch(req, res);
    if (!match) return;
    const limit = Number(req.query.limit) || 50;
    const messages = store.getChatMessages(match.id, limit);
    return res.status(200).json({ matchId: match.id, messages });
  });

  // POST /api/matches/:id/chat { text }
  router.post('/:id/chat', requireAuth, chatRateLimit, async (req, res) => {
    const match = ensureMatch(req, res);
    if (!match) return;

    const text = String(req.body?.text || '').trim();
    if (!text) {
      if (req._refundRateLimit) req._refundRateLimit();
      return res.status(400).json({ error: 'Chat message text is required.' });
    }
    if (text.length > 300) {
      if (req._refundRateLimit) req._refundRateLimit();
      return res.status(400).json({ error: 'Chat message must be 300 characters or fewer.' });
    }

    const moderation = await aiService.moderateChatMessage(text);
    if (!moderation.allowed) {
      if (req._refundRateLimit) req._refundRateLimit();
      return res.status(422).json({
        error: moderation.reason || 'Message blocked by AI moderation.',
        reason: moderation.reason,
        flagged: true,
        source: moderation.source,
      });
    }

    const message = store.addChatMessage(match.id, {
      userId: req.user.id,
      userName: req.user.name,
      role: req.user.role,
      text,
    });

    pubsub.publish({
      type: 'chat',
      matchId: match.id,
      message,
    });

    return res.status(201).json({ message });
  });

  // POST /api/matches/:id/ask { question } -> { "answer": "..." }
  router.post('/:id/ask', optionalAuth, async (req, res) => {
    const match = ensureMatch(req, res);
    if (!match) return;

    const question = String(req.body?.question || '').trim();
    if (!question) {
      return res.status(400).json({ error: 'Question text is required.' });
    }
    if (question.length > 300) {
      return res.status(400).json({ error: 'Question must be 300 characters or fewer.' });
    }

    const balls = store.getBalls(match.id, 0);
    const scorecard = computeScorecard(match, balls);
    const leaderboard = store.getLeaderboard(match.id);
    const facts = extractMatchFacts(scorecard, leaderboard);

    const result = await aiService.answerMatchQuestion(question, facts);
    return res.status(200).json({
      question,
      answer: result.answer,
      grounded: result.grounded,
      refused: result.refused,
      source: result.source,
    });
  });

  // GET /api/matches/:id/summaries (G2)
  router.get('/:id/summaries', (req, res) => {
    const match = ensureMatch(req, res);
    if (!match) return;
    return res.status(200).json({
      matchId: match.id,
      summaries: store.getInningsSummaries(match.id),
    });
  });

  // POST /api/matches/:id/simulate (ADMIN ONLY)
  router.post('/:id/simulate', requireAuth, requireRole('admin'), (req, res) => {
    const match = ensureMatch(req, res);
    if (!match) return;

    const body = req.body || {};
    const action = body.action || 'step';

    if (action === 'pause') {
      simulator.pause();
      return res.status(200).json({ status: 'paused' });
    }
    if (action === 'resume') {
      simulator.resume();
      return res.status(200).json({ status: 'running' });
    }
    if (action === 'burst') {
      const count = Math.max(1, Math.min(30, Number(body.count) || 6));
      const emitted = [];
      let lastResult = null;
      for (let i = 0; i < count; i += 1) {
        lastResult = simulator.step(match.id);
        if (lastResult) emitted.push(lastResult.ball);
      }
      return res.status(200).json({
        count: emitted.length,
        balls: emitted,
        scorecard: lastResult ? lastResult.scorecard : null,
      });
    }

    // Custom delivery fields supported for deterministic admin/contract testing
    const hasCustom =
      body.runs !== undefined ||
      body.isWicket !== undefined ||
      body.extraType !== undefined ||
      body.extras !== undefined;

    const result = simulator.step(match.id, hasCustom ? body : null);
    if (!result) {
      return res.status(500).json({ error: 'Simulator failed to emit ball.' });
    }
    return res.status(200).json({
      ball: result.ball,
      scorecard: result.scorecard,
    });
  });

  return router;
}

module.exports = { createMatchesRouter };
