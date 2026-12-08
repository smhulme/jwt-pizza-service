const express = require('express');
const jwt = require('jsonwebtoken');
const config = require('../config.js');
const { asyncHandler } = require('../endpointHelper.js');
const { DB, Role } = require('../database/database.js');
const metrics = require('../metrics.js');

const authRouter = express.Router();

authRouter.docs = [
  {
    method: 'POST',
    path: '/api/auth',
    description: 'Register a new user',
    example: `curl -X POST localhost:3000/api/auth -d '{"name":"pizza diner", "email":"d@jwt.com", "password":"diner"}' -H 'Content-Type: application/json'`,
    response: { user: { id: 2, name: 'pizza diner', email: 'd@jwt.com', roles: [{ role: 'diner' }] }, token: 'tttttt' },
  },
  {
    method: 'PUT',
    path: '/api/auth',
    description: 'Login existing user',
    example: `curl -X PUT localhost:3000/api/auth -d '{"email":"a@jwt.com", "password":"admin"}' -H 'Content-Type: application/json'`,
    response: { user: { id: 1, name: '常用名字', email: 'a@jwt.com', roles: [{ role: 'admin' }] }, token: 'tttttt' },
  },
  {
    method: 'DELETE',
    path: '/api/auth',
    requiresAuth: true,
    description: 'Logout a user',
    example: `curl -X DELETE localhost:3000/api/auth -H 'Authorization: Bearer tttttt'`,
    response: { message: 'logout successful' },
  },
];

async function setAuthUser(req, res, next) {
  const token = readAuthToken(req);
  if (token) {
    try {
      if (await DB.isLoggedIn(token)) {
        // Check the database to make sure the token is valid.
        req.user = jwt.verify(token, config.jwtSecret);
        req.user.isRole = (role) => !!req.user.roles.find((r) => r.role === role);
      }
    } catch {
      req.user = null;
    }
  }
  next();
}

// Authenticate token
authRouter.authenticateToken = (req, res, next) => {
  if (!req.user) {
    return res.status(401).send({ message: 'unauthorized' });
  }
  next();
};

// register
authRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const { name, email, password } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ message: 'name, email, and password are required' });
    }
    const user = await DB.addUser({ name, email, password, roles: [{ role: Role.Diner }] });
    const auth = await setAuth(user);
    res.json({ user: user, token: auth });
  })
);

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_PER_ACCOUNT = 5;
const MAX_FAILED_PER_IP = 15;
const failedByAccount = new Map();
const failedByIp = new Map();

function pruneAttempts(store, key, now) {
  const attempts = store.get(key);
  if (!attempts) return [];
  const recent = attempts.filter((ts) => now - ts < LOGIN_WINDOW_MS);
  if (recent.length > 0) {
    store.set(key, recent);
  } else {
    store.delete(key);
  }
  return recent;
}

function recordAttempt(store, key, now) {
  const recent = pruneAttempts(store, key, now);
  recent.push(now);
  store.set(key, recent);
}

function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function getAccountKey(req) {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  return email ? `${getClientIp(req)}:${email}` : null;
}

function loginRateLimiter(req, res, next) {
  const now = Date.now();
  const ip = getClientIp(req);
  const accountKey = getAccountKey(req);

  const ipAttempts = pruneAttempts(failedByIp, ip, now);
  const accountAttempts = accountKey ? pruneAttempts(failedByAccount, accountKey, now) : [];

  const ipBlocked = ipAttempts.length >= MAX_FAILED_PER_IP;
  const accountBlocked = accountAttempts.length >= MAX_FAILED_PER_ACCOUNT;

  if (ipBlocked || accountBlocked) {
    const oldestBlocking = Math.min(
      ...(ipBlocked ? [ipAttempts[0]] : []),
      ...(accountBlocked ? [accountAttempts[0]] : [])
    );
    const retryAfterSec = Math.max(1, Math.ceil((oldestBlocking + LOGIN_WINDOW_MS - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    return res.status(429).json({ message: 'too many login attempts, please try again later' });
  }
  next();
}

authRouter.resetLoginRateLimit = () => {
  failedByAccount.clear();
  failedByIp.clear();
};

// login
authRouter.put(
  '/',
  loginRateLimiter,
  asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    const accountKey = getAccountKey(req);
    try {
      const user = await DB.getUser(email, password);
      if (accountKey) {
        failedByAccount.delete(accountKey);
      }
      const auth = await setAuth(user);
      metrics.recordAuth(true);
      metrics.recordActiveUser(1);
      res.json({ user: user, token: auth });
    } catch (err) {
      const now = Date.now();
      recordAttempt(failedByIp, getClientIp(req), now);
      if (accountKey) {
        recordAttempt(failedByAccount, accountKey, now);
      }
      metrics.recordAuth(false);
      throw err;
    }
  })
);

// logout
authRouter.delete(
  '/',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    await clearAuth(req);
    metrics.recordActiveUser(-1);
    res.json({ message: 'logout successful' });
  })
);

async function setAuth(user) {
  const token = jwt.sign(user, config.jwtSecret);
  await DB.loginUser(user.id, token);
  return token;
}

async function clearAuth(req) {
  const token = readAuthToken(req);
  if (token) {
    await DB.logoutUser(token);
  }
}

function readAuthToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader) {
    return authHeader.split(' ')[1];
  }
  return null;
}

module.exports = { authRouter, setAuthUser, setAuth };
