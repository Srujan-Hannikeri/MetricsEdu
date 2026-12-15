const jwt = require('jsonwebtoken');
const User = require('../models/User');

const requireAuth = async (req, res, next) => {
  const authorization = req.headers.authorization || '';
  const [scheme, token] = authorization.split(' ');
  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({
      success: false,
      message: 'Unauthorized: Valid authentication token required.'
    });
  }

  if (!process.env.JWT_SECRET) {
    return next(new Error('JWT_SECRET is required to authenticate requests.'));
  }

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(payload.id)
      .select('-password -profileImage -faceDescriptor -faceDescriptorVariants -humanFaceDescriptor -humanFaceDescriptorVariants -faceppToken -profilePhotoOtpHash -profilePhotoOtpExpires -profilePhotoOtpVerifiedAt -resetPasswordOTP -resetPasswordExpires')
      .lean();
    if (!user || !user.isActive) {
      return res.status(401).json({ success: false, message: 'Invalid or inactive account.' });
    }

    // Single active session enforcement / concurrent login prevention
    const sessionMismatch = user.currentSessionId
      ? payload.sessionId !== user.currentSessionId
      : Boolean(payload.sessionId);

    if (sessionMismatch) {
      return res.status(401).json({
        success: false,
        concurrentLogin: true,
        sessionExpired: true,
        message: 'This account was logged in from another device. Please logout from old device and login here.'
      });
    }

    // 15-day inactivity auto-logout enforcement
    const INACTIVITY_LIMIT_MS = 15 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const lastActiveMs = user.lastActiveAt ? new Date(user.lastActiveAt).getTime() : now;
    if (now - lastActiveMs > INACTIVITY_LIMIT_MS) {
      await User.updateOne(
        { _id: user._id, currentSessionId: payload.sessionId || null },
        { $set: { currentSessionId: null } }
      );
      return res.status(401).json({
        success: false,
        sessionExpired: true,
        message: 'Session expired due to 15 days of inactivity. Please login again.'
      });
    }

    // Refresh lastActiveAt at most once per minute for accurate active-user tracking
    if (!user.lastActiveAt || now - lastActiveMs > 60 * 1000) {
      const heartbeat = await User.updateOne(
        { _id: user._id, currentSessionId: payload.sessionId || null },
        { $set: { lastActiveAt: new Date(now) } }
      );
      if (!heartbeat.matchedCount) {
        return res.status(401).json({
          success: false,
          concurrentLogin: true,
          sessionExpired: true,
          message: 'Your session was ended because this account was signed in on another device. Sign in again here and choose "End other session and log in here" to move access back.'
        });
      }
    }

    req.user = user;
    return next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, message: 'Invalid or expired authentication token.' });
    }
    return next(error);
  }
};

// Role-based authorization middleware
const authorizeRoles = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `Forbidden: Access denied for role '${req.user.role}'. Required: ${roles.join(', ')}`
      });
    }
    next();
  };
};

module.exports = {
  requireAuth,
  authorizeRoles,
  isAdmin: authorizeRoles('admin'),
  isTeacher: authorizeRoles('teacher', 'admin'),
  isStudent: authorizeRoles('student')
};
