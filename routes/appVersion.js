const express = require('express');
const controller = require('../controllers/appVersionController');

const router = express.Router();
router.get('/version', controller.getPublicConfig);

module.exports = router;
