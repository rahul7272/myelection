const express = require('express');
const multer = require('multer');
const path = require('path');
const {
  getCandidatePages,
  createCandidatePage,
  updateCandidatePage,
  setMainCandidatePage,
  deleteCandidatePage,
  clearCandidatePages,
  uploadCandidatePagesFile,
  fetchPageMetadata,
  refreshCandidatePageFollowers,
} = require('../controllers/candidatePageController');
const { protect, authorize } = require('../middleware/auth');

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, path.join(__dirname, '../../uploads'));
  },
  filename: function (req, file, cb) {
    cb(null, `cp-${Date.now()}${path.extname(file.originalname)}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
});

const router = express.Router();

router.get('/', protect, getCandidatePages);
router.post('/', protect, createCandidatePage);
router.post('/upload', protect, authorize('admin'), upload.single('file'), uploadCandidatePagesFile);
router.post('/fetch-metadata', protect, authorize('admin'), fetchPageMetadata);
router.put('/:id/set-main', protect, authorize('admin'), setMainCandidatePage);
router.post('/:id/refresh-followers', protect, authorize('admin'), refreshCandidatePageFollowers);
router.put('/:id', protect, updateCandidatePage);
router.delete('/:id', protect, deleteCandidatePage);
router.delete('/', protect, authorize('admin'), clearCandidatePages);

module.exports = router;
