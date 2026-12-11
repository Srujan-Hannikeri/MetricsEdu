require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const mongoose = require('mongoose');

// Import Route handlers
const authRoutes = require('./routes/authRoutes');
const attendanceRoutes = require('./routes/attendanceRoutes');
const studentRoutes = require('./routes/studentRoutes');
const adminRoutes = require('./routes/adminRoutes');
const semesterRoutes = require('./routes/semesterRoutes');
const campusRoutes = require('./routes/campusRoutes');
const devRoutes = require('./routes/devRoutes');
const marksRoutes = require('./routes/marksRoutes');
const onlineClassRoutes = require('./routes/onlineClassRoutes');
const testingModeRoutes = require('./routes/testingModeRoutes');

const app = express();
const PORT = process.env.PORT || 5000;
const DATABASE_NAME = 'metricsedu';

// Middlewares
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Serve static uploaded files (Classroom photos & student faces) with 1-day cache
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), { maxAge: '1d' }));

// Health check / info
app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    platform: 'MetricsEdu',
    tagline: 'One Connected Platform. One Smart Classroom',
    timestamp: new Date().toISOString()
  });
});

let cachedMongoose = global._metricsedu_mongoose;
if (!cachedMongoose) {
  cachedMongoose = global._metricsedu_mongoose = { conn: null, promise: null };
}

const connectDatabase = async () => {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }
  const mongoUri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!mongoUri) throw new Error('MONGODB_URI or MONGO_URI is required to connect to the database.');

  if (!cachedMongoose.promise) {
    const opts = {
      dbName: DATABASE_NAME,
      // M0 free tier has a hard limit of 500 connections across ALL processes.
      // Vercel spawns many serverless instances — keep the pool very small.
      maxPoolSize: 5,        // max 5 connections per process (was 10)
      minPoolSize: 0,        // don't hold idle connections open between requests
      // Fail fast rather than queuing indefinitely
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS:          30000,
      connectTimeoutMS:         10000,
      // Don't buffer Mongoose operations — fail immediately if not connected
      bufferCommands: false,
      // Detect and drop stale connections quickly
      heartbeatFrequencyMS: 10000,
      // Reduce monitor connection overhead on Atlas M0
      maxIdleTimeMS: 10000,
    };
    cachedMongoose.promise = mongoose.connect(mongoUri, opts).then(conn => {
      // Log connection count changes to help debug future spikes
      mongoose.connection.on('connected', () =>
        console.log('[DB] MongoDB connected — pool size:', opts.maxPoolSize)
      );
      mongoose.connection.on('disconnected', () =>
        console.warn('[DB] MongoDB disconnected')
      );
      return conn;
    }).catch(error => {
      cachedMongoose.promise = null;
      throw error;
    });
  }
  await cachedMongoose.promise;
  cachedMongoose.conn = mongoose.connection;
  return mongoose.connection;
};

app.use('/api', async (req, res, next) => {
  try {
    await connectDatabase();
    next();
  } catch (error) {
    next(error);
  }
});

// Mount API routes
app.use('/api/test-mode', testingModeRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/student', studentRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/semesters', semesterRoutes);
app.use('/api/campus', campusRoutes);
app.use('/api/dev', devRoutes);
app.use('/api/marks', marksRoutes);
app.use('/api/online-class', onlineClassRoutes);

// Global Error Handler
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({
      success: false,
      message: 'Uploaded photo exceeds the 10 MB limit. Choose a smaller image.'
    });
  }
  if (err.status && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ success: false, message: err.message });
  }
  console.error('Unhandled Server Error:', err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal Server Error'
  });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`MetricsEdu Server running on http://localhost:${PORT}`);
  });
}

module.exports = app;
