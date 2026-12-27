'use strict';

const express = require('express');
const { signToken, verifyPassword } = require('../auth/auth');

function createAuthRouter({ store, requireAuth }) {
  const router = express.Router();

  // POST /api/auth/signup { email, password, name } -> 201 { token, user }
  router.post('/signup', (req, res) => {
    const { email, password, name } = req.body || {};

    if (!email || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return res.status(400).json({ error: 'A valid email address is required.' });
    }
    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }
    if (!name || typeof name !== 'string' || name.trim().length < 2) {
      return res.status(400).json({ error: 'Name must be at least 2 characters long.' });
    }

    try {
      // Role is strictly enforced as 'fan' on signup (never trust client-supplied role!)
      const user = store.createUser({
        email: email.trim().toLowerCase(),
        password,
        name: name.trim(),
        role: 'fan',
      });
      const token = signToken(user);
      return res.status(201).json({ token, user });
    } catch (err) {
      if (err.code === 'EMAIL_EXISTS') {
        return res.status(409).json({ error: err.message });
      }
      return res.status(500).json({ error: 'Failed to create account.' });
    }
  });

  // POST /api/auth/login { email, password } -> 200 { token, user }
  router.post('/login', (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const found = store.findUserByEmail(email);
    if (!found || !verifyPassword(password, found.passwordHash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = store.sanitizeUser(found);
    const token = signToken(user);
    return res.status(200).json({ token, user });
  });

  // GET /api/auth/me -> current authenticated user
  router.get('/me', requireAuth, (req, res) => {
    return res.status(200).json({ user: req.user });
  });

  return router;
}

module.exports = { createAuthRouter };
