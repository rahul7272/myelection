const express = require('express');
const {
  createCampaign,
  getCampaigns,
  getAllCampaignsAdmin,
  updateCampaignStatus,
  getUserStats,
  getAdminStats,
  deleteCampaign,
  fetchPostEngagement,
  updateCampaignEngagement,
  refreshCampaignEngagement,
  updateCampaignDetailsAdmin
} = require('../controllers/campaignController');
const { protect, authorize } = require('../middleware/auth');

const multer = require('multer');
const path = require('path');

// Multer Config
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, path.join(__dirname, '../../uploads'));
  },
  filename: function (req, file, cb) {
    cb(null, Date.now() + path.extname(file.originalname));
  }
});
const upload = multer({
  storage: storage,
  limits: { fileSize: 50 * 1024 * 1024 } // 50 MB Limit
});

const router = express.Router();

router.post('/', protect, upload.single('file'), createCampaign);
router.post('/fetch-engagement', protect, fetchPostEngagement);
router.get('/', protect, getCampaigns);
router.put('/:id/engagement', protect, updateCampaignEngagement);
router.post('/:id/refresh-engagement', protect, refreshCampaignEngagement);
router.delete('/:id', protect, deleteCampaign);
router.get('/user/stats', protect, getUserStats);

// Admin Routes
router.get('/admin/all', protect, authorize('admin'), getAllCampaignsAdmin);
router.get('/admin/stats', protect, authorize('admin'), getAdminStats);
router.put('/:id/status', protect, authorize('admin'), upload.single('file'), updateCampaignStatus);
router.put('/:id', protect, authorize('admin'), updateCampaignDetailsAdmin);

module.exports = router;
