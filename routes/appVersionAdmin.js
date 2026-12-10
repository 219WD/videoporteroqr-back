const express = require('express');
const controller = require('../controllers/appVersionController');
const { authMiddleware, roleGuard } = require('../middleware/auth');

const router = express.Router();
router.use(authMiddleware, roleGuard('admin'));
router.get('/version', controller.getAdminConfig);
router.patch('/version', controller.patchAdminConfig);

module.exports = router;
