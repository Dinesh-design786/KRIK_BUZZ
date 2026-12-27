'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');

const VALID_BUCKETS = ['0-5', '6-10', '11+'];

function bucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

function scorePrediction(predictedBucket, actualRuns) {
  const actualBucket = bucketForRuns(actualRuns);
  const pIdx = VALID_BUCKETS.indexOf(predictedBucket);
  const aIdx = VALID_BUCKETS.indexOf(actualBucket);
  if (pIdx === -1 || aIdx === -1) return { points: 0, outcome: 'invalid', actualBucket };
  const diff = Math.abs(pIdx - aIdx);
  if (diff === 0) return { points: 10, outcome: 'exact', actualBucket };
  if (diff === 1) return { points: 3, outcome: 'adjacent', actualBucket };
  return { points: 0, outcome: 'miss', actualBucket };
}

class Store {
  constructor(options = {}) {
    this.filePath = options.filePath || null;
    this.inMemoryOnly = Boolean(options.inMemoryOnly || !this.filePath);
    this._saveTimer = null;
    this._dirty = false;
    this.data = this._emptyState();

    if (!this.inMemoryOnly) {
      this._load();
    }
  }

  _emptyState() {
    return {
      users: [],          // { id, email, passwordHash, name, role, createdAt }
      matches: {},        // { [matchId]: match }
      balls: {},          // { [matchId]: Ball[] sorted by seq asc }
      predictions: {},    // { [matchId]: Prediction[] }
      chat: {},           // { [matchId]: ChatMessage[] }
      summaries: {},      // { [matchId]: InningsSummary[] }
    };
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        this.data = { ...this._emptyState(), ...parsed };
      }
    } catch (err) {
      console.error('[store] Failed to load DB file, starting fresh:', err.message);
      this.data = this._emptyState();
    }
  }

  _scheduleSave() {
    if (this.inMemoryOnly) return;
    this._dirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flush();
    }, 150);
    if (this._saveTimer.unref) this._saveTimer.unref();
  }

  flush() {
    if (this.inMemoryOnly || !this._dirty) return;
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.data), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
      this._dirty = false;
    } catch (err) {
      console.error('[store] Failed to flush DB file:', err.message);
    }
  }

  // ---------- Users ----------
  ensureAdmin({ email, password, name }) {
    const normalized = email.toLowerCase().trim();
    const existing = this.data.users.find((u) => u.email === normalized);
    if (existing) return this.sanitizeUser(existing);
    const user = {
      id: crypto.randomUUID(),
      email: normalized,
      passwordHash: bcrypt.hashSync(password, 10),
      name: name || 'Match Admin',
      role: 'admin',
      createdAt: new Date().toISOString(),
    };
    this.data.users.push(user);
    this._scheduleSave();
    return this.sanitizeUser(user);
  }

  createUser({ email, password, name, role = 'fan' }) {
    const normalized = String(email || '').toLowerCase().trim();
    if (this.data.users.some((u) => u.email === normalized)) {
      const err = new Error('An account with this email already exists');
      err.code = 'EMAIL_EXISTS';
      throw err;
    }
    const user = {
      id: crypto.randomUUID(),
      email: normalized,
      passwordHash: bcrypt.hashSync(String(password), 10),
      name: String(name || '').trim(),
      role: role === 'admin' ? 'admin' : 'fan',
      createdAt: new Date().toISOString(),
    };
    this.data.users.push(user);
    this._scheduleSave();
    return this.sanitizeUser(user);
  }

  findUserByEmail(email) {
    const normalized = String(email || '').toLowerCase().trim();
    return this.data.users.find((u) => u.email === normalized) || null;
  }

  findUserById(id) {
    return this.data.users.find((u) => u.id === id) || null;
  }

  sanitizeUser(user) {
    if (!user) return null;
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      createdAt: user.createdAt,
    };
  }

  // ---------- Matches ----------
  upsertMatch(match) {
    this.data.matches[match.id] = match;
    if (!this.data.balls[match.id]) this.data.balls[match.id] = [];
    if (!this.data.predictions[match.id]) this.data.predictions[match.id] = [];
    if (!this.data.chat[match.id]) this.data.chat[match.id] = [];
    if (!this.data.summaries[match.id]) this.data.summaries[match.id] = [];
    this._scheduleSave();
    return match;
  }

  getMatch(matchId) {
    return this.data.matches[matchId] || null;
  }

  listMatches() {
    return Object.values(this.data.matches);
  }

  // ---------- Balls ----------
  getBalls(matchId, since = 0) {
    const all = this.data.balls[matchId] || [];
    const s = Number.isFinite(Number(since)) ? Number(since) : 0;
    if (s <= 0) return all.slice();
    // Binary search for first index where seq > s (balls are strictly ascending)
    let lo = 0;
    let hi = all.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (all[mid].seq <= s) lo = mid + 1;
      else hi = mid;
    }
    return all.slice(lo);
  }

  getBallsForCycle(matchId, cycle) {
    const all = this.data.balls[matchId] || [];
    if (cycle == null) return all.slice();
    return all.filter((b) => (b.cycle || 1) === cycle);
  }

  getLatestSeq(matchId) {
    const all = this.data.balls[matchId] || [];
    return all.length ? all[all.length - 1].seq : 0;
  }

  appendBall(matchId, ballPayload) {
    const match = this.getMatch(matchId);
    if (!match) {
      const err = new Error(`Match not found: ${matchId}`);
      err.code = 'MATCH_NOT_FOUND';
      throw err;
    }
    if (!this.data.balls[matchId]) this.data.balls[matchId] = [];
    const nextSeq = this.getLatestSeq(matchId) + 1;
    const ball = {
      ...ballPayload,
      matchId,
      seq: nextSeq,
      timestamp: ballPayload.timestamp || new Date().toISOString(),
    };
    this.data.balls[matchId].push(ball);
    match.latestSeq = nextSeq;
    match.updatedAt = ball.timestamp;
    this._scheduleSave();
    return ball;
  }

  updateBallCommentary(matchId, seq, commentary, source = 'ai') {
    const all = this.data.balls[matchId] || [];
    // Search from the end since commentary updates almost always target recent balls
    for (let i = all.length - 1; i >= 0; i -= 1) {
      if (all[i].seq === seq) {
        all[i].commentary = commentary;
        all[i].commentarySource = source;
        this._scheduleSave();
        return all[i];
      }
      if (all[i].seq < seq) break;
    }
    return null;
  }

  // ---------- Predictions ----------
  createPrediction({ matchId, userId, userName, innings, over, bucket, cycle = 1 }) {
    if (!this.data.predictions[matchId]) this.data.predictions[matchId] = [];
    const list = this.data.predictions[matchId];
    const duplicate = list.find(
      (p) =>
        p.userId === userId &&
        (p.cycle || 1) === cycle &&
        p.innings === innings &&
        p.over === over
    );
    if (duplicate) {
      const err = new Error(`You already submitted a prediction for innings ${innings}, over ${over}`);
      err.code = 'DUPLICATE_PREDICTION';
      throw err;
    }
    const prediction = {
      id: crypto.randomUUID(),
      matchId,
      userId,
      userName,
      cycle,
      innings,
      over,
      bucket,
      status: 'pending', // 'pending' | 'scored'
      actualRuns: null,
      actualBucket: null,
      points: null,
      outcome: null,
      createdAt: new Date().toISOString(),
      scoredAt: null,
    };
    list.push(prediction);
    this._scheduleSave();
    return prediction;
  }

  getPredictions(matchId, { userId, cycle } = {}) {
    let list = this.data.predictions[matchId] || [];
    if (cycle != null) list = list.filter((p) => (p.cycle || 1) === cycle);
    if (userId) list = list.filter((p) => p.userId === userId);
    return list.slice();
  }

  scoreOverPredictions(matchId, { cycle = 1, innings, over, actualRuns }) {
    const list = this.data.predictions[matchId] || [];
    const scored = [];
    const now = new Date().toISOString();
    for (const p of list) {
      if (
        p.status === 'pending' &&
        (p.cycle || 1) === cycle &&
        p.innings === innings &&
        p.over === over
      ) {
        const res = scorePrediction(p.bucket, actualRuns);
        p.status = 'scored';
        p.actualRuns = actualRuns;
        p.actualBucket = res.actualBucket;
        p.points = res.points;
        p.outcome = res.outcome;
        p.scoredAt = now;
        scored.push(p);
      }
    }
    if (scored.length > 0) this._scheduleSave();
    return scored;
  }

  getLeaderboard(matchId) {
    const list = this.data.predictions[matchId] || [];
    const byUser = new Map();

    for (const p of list) {
      if (!byUser.has(p.userId)) {
        const user = this.findUserById(p.userId);
        byUser.set(p.userId, {
          userId: p.userId,
          name: (user && user.name) || p.userName || 'Fan',
          points: 0,
          exactHits: 0,
          adjacentHits: 0,
          scoredPredictions: 0,
          totalPredictions: 0,
        });
      }
      const entry = byUser.get(p.userId);
      entry.totalPredictions += 1;
      if (p.status === 'scored') {
        entry.scoredPredictions += 1;
        entry.points += p.points || 0;
        if (p.outcome === 'exact') entry.exactHits += 1;
        if (p.outcome === 'adjacent') entry.adjacentHits += 1;
      }
    }

    const sorted = Array.from(byUser.values()).sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      if (b.exactHits !== a.exactHits) return b.exactHits - a.exactHits;
      return a.name.localeCompare(b.name);
    });

    return sorted.map((row, idx) => ({ rank: idx + 1, ...row }));
  }

  // ---------- Chat ----------
  addChatMessage(matchId, { userId, userName, role, text }) {
    if (!this.data.chat[matchId]) this.data.chat[matchId] = [];
    const msg = {
      id: crypto.randomUUID(),
      matchId,
      userId,
      userName,
      role: role || 'fan',
      text,
      createdAt: new Date().toISOString(),
    };
    this.data.chat[matchId].push(msg);
    // Cap stored chat history per match to keep memory bounded
    if (this.data.chat[matchId].length > 500) {
      this.data.chat[matchId] = this.data.chat[matchId].slice(-500);
    }
    this._scheduleSave();
    return msg;
  }

  getChatMessages(matchId, limit = 50) {
    const list = this.data.chat[matchId] || [];
    const lim = Math.max(1, Math.min(200, Number(limit) || 50));
    return list.slice(-lim);
  }

  // ---------- Innings Summaries (G2) ----------
  saveInningsSummary(matchId, summary) {
    if (!this.data.summaries[matchId]) this.data.summaries[matchId] = [];
    const record = {
      id: crypto.randomUUID(),
      matchId,
      createdAt: new Date().toISOString(),
      ...summary,
    };
    this.data.summaries[matchId].push(record);
    this._scheduleSave();
    return record;
  }

  getInningsSummaries(matchId) {
    return (this.data.summaries[matchId] || []).slice();
  }
}

module.exports = {
  Store,
  VALID_BUCKETS,
  bucketForRuns,
  scorePrediction,
};
