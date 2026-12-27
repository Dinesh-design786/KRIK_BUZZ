'use strict';

/**
 * Sliding-window per-user rate limiter (M5: 5 messages per 10 seconds).
 */
function createChatRateLimiter({ max = 5, windowMs = 10000 } = {}) {
  const buckets = new Map(); // key -> number[] (timestamps in ms)

  function prune(key, now = Date.now()) {
    const cutoff = now - windowMs;
    let timestamps = buckets.get(key);
    if (!timestamps) {
      timestamps = [];
      buckets.set(key, timestamps);
    }
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }
    return timestamps;
  }

  function checkAndConsume(key) {
    const now = Date.now();
    const timestamps = prune(key, now);
    if (timestamps.length >= max) {
      const oldest = timestamps[0];
      const retryAfterMs = Math.max(100, oldest + windowMs - now);
      return {
        allowed: false,
        retryAfterMs,
        retryAfterSec: Math.ceil(retryAfterMs / 1000),
      };
    }
    timestamps.push(now);
    return { allowed: true, timestamp: now };
  }

  function refund(key, timestamp) {
    const timestamps = buckets.get(key);
    if (!timestamps) return;
    const idx = timestamps.lastIndexOf(timestamp);
    if (idx !== -1) timestamps.splice(idx, 1);
  }

  function chatRateLimit(req, res, next) {
    const key = (req.user && req.user.id) || req.ip || 'anonymous';
    const result = checkAndConsume(key);
    if (!result.allowed) {
      res.set('Retry-After', String(result.retryAfterSec));
      return res.status(429).json({
        error: `Rate limit exceeded. Maximum ${max} chat messages per ${windowMs / 1000} seconds.`,
        retryAfterMs: result.retryAfterMs,
      });
    }
    req._rateLimitKey = key;
    req._rateLimitTs = result.timestamp;
    req._refundRateLimit = () => refund(key, result.timestamp);
    return next();
  }

  return chatRateLimit;
}

module.exports = { createChatRateLimiter };
