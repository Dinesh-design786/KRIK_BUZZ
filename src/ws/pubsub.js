'use strict';

const EventEmitter = require('node:events');

const CHANNEL = 'krikbuzz:events';

/**
 * PubSub abstraction (G1).
 * - Uses in-process EventEmitter by default (zero external dependencies).
 * - When REDIS_URL is configured and `ioredis` is installed, publishes & subscribes
 *   across multiple server instances via Redis pub/sub seamlessly.
 */
class PubSub {
  constructor({ redisUrl = '' } = {}) {
    this.redisUrl = redisUrl;
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(0);
    this.mode = 'local';
    this.pubClient = null;
    this.subClient = null;
    this._closed = false;
  }

  async init() {
    if (!this.redisUrl) return this.mode;
    try {
      // Optional dependency loaded dynamically only when REDIS_URL is provided
      // eslint-disable-next-line global-require
      const Redis = require('ioredis');
      this.pubClient = new Redis(this.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
      this.subClient = new Redis(this.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
      await Promise.all([this.pubClient.connect(), this.subClient.connect()]);
      await this.subClient.subscribe(CHANNEL);
      this.subClient.on('message', (channel, raw) => {
        if (channel !== CHANNEL) return;
        try {
          const event = JSON.parse(raw);
          this.emitter.emit('event', event);
        } catch {
          // Ignore malformed event payload
        }
      });
      this.mode = 'redis';
      console.log('[pubsub] Connected to Redis pub/sub hub');
    } catch (err) {
      console.warn('[pubsub] Redis unavailable, falling back to local bus:', err.message);
      this.mode = 'local';
      await this._cleanupRedis();
    }
    return this.mode;
  }

  publish(event) {
    if (this._closed) return;
    if (this.mode === 'redis' && this.pubClient) {
      this.pubClient.publish(CHANNEL, JSON.stringify(event)).catch((err) => {
        console.error('[pubsub] Redis publish failed, emitting locally:', err.message);
        this.emitter.emit('event', event);
      });
      return;
    }
    this.emitter.emit('event', event);
  }

  subscribe(handler) {
    this.emitter.on('event', handler);
    return () => this.emitter.off('event', handler);
  }

  async _cleanupRedis() {
    const clients = [this.pubClient, this.subClient].filter(Boolean);
    this.pubClient = null;
    this.subClient = null;
    await Promise.all(
      clients.map(async (c) => {
        try {
          await c.quit();
        } catch {
          c.disconnect();
        }
      })
    );
  }

  async close() {
    this._closed = true;
    await this._cleanupRedis();
    this.emitter.removeAllListeners();
  }
}

module.exports = { PubSub, CHANNEL };
