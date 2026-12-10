const express = require('express');
const { authRouter, setAuthUser } = require('./routes/authRouter.js');
const orderRouter = require('./routes/orderRouter.js');
const franchiseRouter = require('./routes/franchiseRouter.js');
const userRouter = require('./routes/userRouter.js');
const { Role } = require('./database/database.js');
const version = require('./version.json');
const metrics = require('./metrics.js');
const logger = require('./logger.js');

const DEFAULT_ALLOWED_ORIGINS = [
  'https://pizza.smhulme.click',
  'http://localhost:5173',
  'http://localhost:3000',
];

function getAllowedOrigins() {
  if (process.env.ALLOWED_ORIGINS) {
    return process.env.ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean);
  }
  if (process.env.NODE_ENV === 'production') {
    return ['https://pizza.smhulme.click'];
  }
  return DEFAULT_ALLOWED_ORIGINS;
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(metrics.requestTracker);
app.use(express.json());
app.use(logger.httpLogger);
app.use(setAuthUser);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (origin && getAllowedOrigins().includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  next();
});

const apiRouter = express.Router();
app.use('/api', apiRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/user', userRouter);
apiRouter.use('/order', orderRouter);
apiRouter.use('/franchise', franchiseRouter);

apiRouter.get(
  '/docs',
  (req, res, next) => {
    if (process.env.NODE_ENV === 'production' && process.env.ENABLE_API_DOCS !== 'true') {
      return res.status(404).json({ message: 'unknown endpoint' });
    }
    next();
  },
  authRouter.authenticateToken,
  (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      return res.status(403).json({ message: 'unauthorized' });
    }
    res.json({
      version: version.version,
      endpoints: [...authRouter.docs, ...userRouter.docs, ...orderRouter.docs, ...franchiseRouter.docs],
    });
  }
);

app.get('/', (req, res) => {
  res.json({
    message: 'welcome to JWT Pizza',
    version: version.version,
  });
});

app.use('*', (req, res) => {
  res.status(404).json({
    message: 'unknown endpoint',
  });
});

// Default error handler for all exceptions and errors.
app.use((err, req, res, next) => {
  logger.unhandledErrorLogger(err, req);
  res.status(err.statusCode ?? 500).json({ message: err.statusCode ? err.message : 'internal server error' });
  void next;
});

module.exports = app;
