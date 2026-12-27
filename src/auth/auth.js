'use strict';

const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const config = require('../config');

function signToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  );
}

function verifyPassword(plain, hash) {
  return bcrypt.compareSync(String(plain || ''), String(hash || ''));
}

function extractBearerToken(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
}

function createAuthMiddleware(store) {
  function requireAuth(req, res, next) {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required. Provide Authorization: Bearer <token>.' });
    }
    try {
      const payload = jwt.verify(token, config.jwtSecret);
      const user = store.findUserById(payload.sub);
      if (!user) {
        return res.status(401).json({ error: 'Invalid or expired session token.' });
      }
      req.user = store.sanitizeUser(user);
      return next();
    } catch {
      return res.status(401).json({ error: 'Invalid or expired session token.' });
    }
  }

  function optionalAuth(req, res, next) {
    const token = extractBearerToken(req);
    if (!token) {
      req.user = null;
      return next();
    }
    try {
      const payload = jwt.verify(token, config.jwtSecret);
      const user = store.findUserById(payload.sub);
      req.user = user ? store.sanitizeUser(user) : null;
    } catch {
      req.user = null;
    }
    return next();
  }

  function requireRole(...roles) {
    return (req, res, next) => {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required.' });
      }
      if (!roles.includes(req.user.role)) {
        return res.status(403).json({
          error: `Forbidden. Requires role: ${roles.join(' or ')}.`,
        });
      }
      return next();
    };
  }

  return { requireAuth, optionalAuth, requireRole };
}

module.exports = {
  signToken,
  verifyPassword,
  extractBearerToken,
  createAuthMiddleware,
};
