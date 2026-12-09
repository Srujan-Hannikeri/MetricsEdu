const User = require('../models/User');
const { isTestingModeEnabled } = require('./testingModeService');

exports.consumeVerifiedProfilePhotoOtp = async (userId) => {
  if (await isTestingModeEnabled()) {
    return User.findById(userId);
  }

  const verifiedAfter = new Date(Date.now() - 10 * 60 * 1000);
  const user = await User.findOneAndUpdate(
    {
      _id: userId,
      profilePhotoOtpVerifiedAt: { $gt: verifiedAfter }
    },
    { $set: { profilePhotoOtpVerifiedAt: null } },
    { new: true }
  );
  return user;
};
