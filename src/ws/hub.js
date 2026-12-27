'use strict';

const { WebSocketServer, WebSocket } = require('ws');
const { computeScorecard } = require('../cricket/scorecard');

const MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MB backpressure cap

class WsHub {
  constructor({ server, store, pubsub }) {
    this.store = store;
    this.pubsub = pubsub;
    this.rooms = new Map(); // matchId -> Set<clientState>
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this._unsubscribe = this.pubsub.subscribe((event) => this._onPubSubEvent(event));

    this.wss.on('connection', (ws, req) => this._onConnection(ws, req));

    // Heartbeat ping/pong to reap dead connections
    this._heartbeat = setInterval(() => {
      for (const room of this.rooms.values()) {
        for (const client of room) {
          if (!client.isAlive) {
            client.ws.terminate();
            continue;
          }
          client.isAlive = false;
          try {
            client.ws.ping();
          } catch {
            // Socket closing
          }
        }
      }
    }, 30000);
    if (this._heartbeat.unref) this._heartbeat.unref();
  }

  _sendRaw(client, serialized) {
    if (client.ws.readyState !== WebSocket.OPEN) return false;
    if (client.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      return false;
    }
    try {
      client.ws.send(serialized);
      return true;
    } catch {
      return false;
    }
  }

  _onConnection(ws, req) {
    let url;
    try {
      url = new URL(req.url || '/ws', 'http://localhost');
    } catch {
      ws.close(1008, 'Invalid URL');
      return;
    }

    const matchId = (url.searchParams.get('matchId') || 'demo').trim();
    const rawSince = url.searchParams.get('since');
    const hasSince = rawSince !== null && rawSince !== '';
    const parsedSince = Number(rawSince);
    const since = hasSince && Number.isFinite(parsedSince) && parsedSince >= 0 ? Math.floor(parsedSince) : null;

    const match = this.store.getMatch(matchId);
    if (!match) {
      ws.send(JSON.stringify({ type: 'error', message: `Match not found: ${matchId}` }));
      ws.close(1008, 'Match not found');
      return;
    }

    const client = {
      ws,
      matchId,
      isAlive: true,
      replaying: true,
      replayQueue: [],
      lastSentSeq: since !== null ? since : this.store.getLatestSeq(matchId),
    };

    if (!this.rooms.has(matchId)) this.rooms.set(matchId, new Set());
    this.rooms.get(matchId).add(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (data) => {
      // Optional client ping/sync command
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === 'ping') {
          this._sendRaw(client, JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    const cleanup = () => {
      const room = this.rooms.get(matchId);
      if (room) {
        room.delete(client);
        if (room.size === 0) this.rooms.delete(matchId);
      }
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);

    // 1. Replay missed balls in ascending seq order BEFORE live events
    const allBalls = this.store.getBalls(matchId, 0);
    const latestScorecard = computeScorecard(match, allBalls);

    if (since !== null) {
      const missed = this.store.getBalls(matchId, since);
      for (const ball of missed) {
        if (ball.seq <= client.lastSentSeq) continue;
        const payload = JSON.stringify({
          type: 'ball',
          matchId,
          seq: ball.seq,
          replayed: true,
          ball,
        });
        this._sendRaw(client, payload);
        client.lastSentSeq = ball.seq;
      }
    }

    // 2. Flush any live balls that arrived while replaying (deduplicated by seq!)
    const queued = client.replayQueue;
    client.replayQueue = [];
    for (const event of queued) {
      if (event.type === 'ball') {
        if (event.seq <= client.lastSentSeq) continue;
        this._sendRaw(client, JSON.stringify(event));
        client.lastSentSeq = event.seq;
      } else {
        this._sendRaw(client, JSON.stringify(event));
      }
    }
    client.replaying = false;

    // 3. Send sync_complete snapshot so UI can immediately render the latest scorecard
    this._sendRaw(
      client,
      JSON.stringify({
        type: 'sync_complete',
        matchId,
        latestSeq: client.lastSentSeq,
        scorecard: latestScorecard,
        leaderboard: this.store.getLeaderboard(matchId),
        summaries: this.store.getInningsSummaries(matchId),
      })
    );
  }

  _onPubSubEvent(event) {
    if (!event || !event.matchId) return;
    const room = this.rooms.get(event.matchId);
    if (!room || room.size === 0) return;

    // Serialize ONCE for ultra-fast O(N) fan-out
    const serialized = JSON.stringify(event);

    for (const client of room) {
      if (client.replaying) {
        client.replayQueue.push(event);
        continue;
      }
      if (event.type === 'ball') {
        if (event.seq <= client.lastSentSeq) continue;
        if (this._sendRaw(client, serialized)) {
          client.lastSentSeq = event.seq;
        }
      } else {
        this._sendRaw(client, serialized);
      }
    }
  }

  getStats() {
    let totalClients = 0;
    const byMatch = {};
    for (const [matchId, room] of this.rooms.entries()) {
      byMatch[matchId] = room.size;
      totalClients += room.size;
    }
    return { totalClients, byMatch };
  }

  close() {
    clearInterval(this._heartbeat);
    if (this._unsubscribe) this._unsubscribe();
    for (const room of this.rooms.values()) {
      for (const client of room) {
        try {
          client.ws.close(1001, 'Server shutting down');
        } catch {
          client.ws.terminate();
        }
      }
    }
    this.rooms.clear();
    this.wss.close();
  }
}

module.exports = { WsHub };
