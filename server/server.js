require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const mongoose = require('mongoose');

// Load route groups on demand to reduce cold-start work for sign-in.
const lazyRoutes = load => (req, res, next) => load()(req, res, next);

const app = express();
const PORT = process.env.PORT || 5000;
const DATABASE_NAME = 'metricsedu';

// ─── Body size limits ─────────────────────────────────────────────────────────
// 50 MB only where actually needed (file uploads use multipart, not JSON).
// Most API routes need <1 MB. Keeping the global limit at 10 MB saves memory
// on Vercel serverless functions and reduces garbage-collection pressure.
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Serve static uploaded files with 1-day cache
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), { maxAge: '1d' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'online',
    platform: 'MetricsEdu',
    tagline: 'One Connected Platform. One Smart Classroom',
    timestamp: new Date().toISOString(),
    mongoState: mongoose.connection.readyState
  });
});

// ─── MongoDB connection — optimised for Vercel M0 ────────────────────────────
//
// Vercel runs each API route as an isolated serverless function.
// Every cold start creates a NEW Node.js process with its own memory — `global`
// is NOT shared across concurrent instances. This means:
//
//   concurrent instances × maxPoolSize = total Atlas connections
//
// MongoDB Atlas M0 hard limit = 500 connections.
// Vercel free plan can spawn up to 100 concurrent function instances.
// Therefore:  maxPoolSize MUST be ≤ 500 / 100 = 5
//
// We use maxPoolSize: 2 to give headroom for bursts and admin operations.
// minPoolSize: 0 — never keep idle connections open (critical for serverless).
// Keep warm connections available across short gaps between requests.
//
// The global cache on `global._metricsedu_mongoose` reuses the connection
// within the same warm function instance (same process lifetime), so
// subsequent requests in the same instance don't pay the connect overhead.

if (!global._metricsedu_mongoose) {
  global._metricsedu_mongoose = { conn: null, promise: null };
}
const mongoCache = global._metricsedu_mongoose;

// Disable Mongoose's internal command buffering — if the connection isn't ready,
// fail immediately rather than queuing operations and holding resources.
mongoose.set('bufferCommands', false);

const connectDatabase = async () => {
  const state = mongoose.connection.readyState;
  // Already connected in this process — reuse it
  if (mongoCache.conn && state === 1) {
    return mongoCache.conn;
  }

  // If a thawed serverless container has a disconnected/disconnecting socket, clear stale cache
  if (state === 0 || state === 3) {
    mongoCache.conn = null;
    if (state === 0 && !mongoCache.promise) {
      // normal fresh connect
    } else if (state === 3) {
      mongoCache.promise = null;
    }
  }

  const mongoUri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!mongoUri) throw new Error('MONGODB_URI env var is required.');

  // If a connection attempt is in progress, wait for it
  if (!mongoCache.promise) {
    mongoCache.promise = mongoose.connect(mongoUri, {
      dbName:                   DATABASE_NAME,
      // Provision schema indexes with db:performance-indexes before production deployment.
      autoIndex:                process.env.NODE_ENV !== 'production' || process.env.MONGOOSE_AUTO_INDEX === 'true',
      autoCreate:               process.env.NODE_ENV !== 'production',
      maxPoolSize:              5,      // ← enough concurrency for parallel dashboard calls
      minPoolSize:              0,      // ← never hold idle connections open
      serverSelectionTimeoutMS: 5000,   // fail fast if Atlas is unreachable
      socketTimeoutMS:          20000,
      connectTimeoutMS:         5000,
      heartbeatFrequencyMS:     30000,  // was 10 000 — reduces monitor traffic
      maxIdleTimeMS:            60000,
    }).then(m => {
      console.log('[DB] MongoDB connected — readyState:', mongoose.connection.readyState);
      mongoCache.conn = m.connection;

      if (!mongoose.connection._metricseduListenersAttached) {
        mongoose.connection._metricseduListenersAttached = true;
        mongoose.connection.on('error', err => {
          console.error('[DB] MongoDB connection error:', err.message);
          mongoCache.conn = null;
          mongoCache.promise = null;
        });
        mongoose.connection.on('disconnected', () => {
          console.warn('[DB] MongoDB disconnected — will reconnect on next request');
          mongoCache.conn    = null;
          mongoCache.promise = null;
        });
      }

      return m.connection;
    }).catch(err => {
      // Clear promise so the next request retries
      mongoCache.conn = null;
      mongoCache.promise = null;
      throw err;
    });
  }

  mongoCache.conn = await mongoCache.promise;
  return mongoCache.conn;
};

// Connect before every API request and prevent browser/proxy caching of dynamic API data
app.use('/api', async (req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  if (req.method === 'GET' && req.path === '/test-mode' && process.env.NODE_ENV !== 'development') return next();
  try {
    const started = performance.now();
    await connectDatabase();
    if (req.method === 'POST' && req.path === '/auth/login') {
      res.append('Server-Timing', `dbconnect;dur=${(performance.now() - started).toFixed(1)}`);
    }
    next();
  } catch (err) {
    console.error('[DB] Could not connect to MongoDB:', err.message);
    res.status(503).json({ success: false, message: 'Database temporarily unavailable. Please retry.' });
  }
});

// ─── API Routes ───────────────────────────────────────────────────────────────
app.use('/api/test-mode',    lazyRoutes(() => require('./routes/testingModeRoutes')));
app.use('/api/auth',         lazyRoutes(() => require('./routes/authRoutes')));
app.use('/api/attendance',   lazyRoutes(() => require('./routes/attendanceRoutes')));
app.use('/api/student',      lazyRoutes(() => require('./routes/studentRoutes')));
app.use('/api/admin',        lazyRoutes(() => require('./routes/adminRoutes')));
app.use('/api/semesters',    lazyRoutes(() => require('./routes/semesterRoutes')));
app.use('/api/campus',       lazyRoutes(() => require('./routes/campusRoutes')));
app.use('/api/dev',          lazyRoutes(() => require('./routes/devRoutes')));
app.use('/api/marks',        lazyRoutes(() => require('./routes/marksRoutes')));
app.use('/api/online-class', lazyRoutes(() => require('./routes/onlineClassRoutes')));

// ─── Global error handler ─────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({
      success: false,
      message: 'Uploaded file exceeds the size limit. Choose a smaller file.'
    });
  }
  if (err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ success: false, message: err.message });
  }
  console.error('Unhandled server error:', err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal Server Error'
  });
});

// ─── Local dev server ─────────────────────────────────────────────────────────
if (require.main === module) {
  app.listen(PORT, () =>
    console.log(`MetricsEdu Server running on http://localhost:${PORT}`)
  );
}

module.exports = app;
