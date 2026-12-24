const express = require('express');
const {
  register,
  login,
  getMe,
  getAllUsers,
  createUserAdmin,
  updateUserLimitsAdmin,
  getSystemSettingsAdmin,
  updateSystemSettingsAdmin,
  getMyLimits,
  deleteUser,
  changeUserPassword,
  getWhatsAppSettings,
  updateWhatsAppSettings,
  testWhatsAppSettings,
} = require('../controllers/authController');
const { protect, authorize } = require('../middleware/auth');

const router = express.Router();

router.post('/register', register);
router.post('/login', login);
router.get('/me', protect, getMe);
router.get('/my-limits', protect, getMyLimits);
router.get('/whatsapp-settings', protect, getWhatsAppSettings);
router.put('/whatsapp-settings', protect, updateWhatsAppSettings);
router.post('/whatsapp-settings/test', protect, testWhatsAppSettings);
router.get('/system-settings', protect, authorize('admin'), getSystemSettingsAdmin);
router.put('/system-settings', protect, authorize('admin'), updateSystemSettingsAdmin);
router.get('/users', protect, authorize('admin'), getAllUsers);
router.post('/users', protect, authorize('admin'), createUserAdmin);
router.put('/users/:id/limits', protect, authorize('admin'), updateUserLimitsAdmin);
router.delete('/users/:id', protect, authorize('admin'), deleteUser);
router.put('/users/:id/password', protect, authorize('admin'), changeUserPassword);

module.exports = router;
