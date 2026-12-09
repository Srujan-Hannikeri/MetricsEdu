const TestingMode = require('../models/TestingMode');

const isTestingModeAvailable = () => process.env.NODE_ENV === 'development';

exports.getTestingMode = async () => {
  const available = isTestingModeAvailable();
  if (!available) return { available: false, enabled: false };

  const settings = await TestingMode.findById('testing-mode').select('enabled').lean();
  return { available: true, enabled: Boolean(settings?.enabled) };
};

exports.isTestingModeEnabled = async () => {
  if (!isTestingModeAvailable()) return false;
  const settings = await TestingMode.findById('testing-mode').select('enabled').lean();
  return Boolean(settings?.enabled);
};

exports.setTestingMode = async enabled => {
  if (!isTestingModeAvailable()) {
    const error = new Error('Testing mode can only be changed in development.');
    error.status = 403;
    throw error;
  }

  const settings = await TestingMode.findByIdAndUpdate(
    'testing-mode',
    { $set: { enabled } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  ).select('enabled').lean();

  return { available: true, enabled: Boolean(settings.enabled) };
};
