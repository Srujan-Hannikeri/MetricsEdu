const testingModeService = require('../services/testingModeService');

exports.getTestingMode = async (req, res) => {
  try {
    return res.json({ success: true, ...(await testingModeService.getTestingMode()) });
  } catch (error) {
    console.error('Could not load testing mode:', error.message);
    return res.status(500).json({ success: false, message: 'Could not load testing mode.' });
  }
};

exports.setTestingMode = async (req, res) => {
  try {
    if (typeof req.body.enabled !== 'boolean') {
      return res.status(400).json({ success: false, message: 'Testing mode must be enabled or disabled.' });
    }

    const mode = await testingModeService.setTestingMode(req.body.enabled);
    return res.json({
      success: true,
      ...mode,
      message: `Testing mode ${mode.enabled ? 'enabled' : 'disabled'}.`
    });
  } catch (error) {
    if (error.status === 403) {
      return res.status(403).json({ success: false, message: error.message });
    }
    console.error('Could not update testing mode:', error.message);
    return res.status(500).json({ success: false, message: 'Could not update testing mode.' });
  }
};
