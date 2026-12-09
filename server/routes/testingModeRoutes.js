const express = require('express');
const testingModeController = require('../controllers/testingModeController');

const router = express.Router();

router.get('/', testingModeController.getTestingMode);
router.put('/', testingModeController.setTestingMode);

module.exports = router;
