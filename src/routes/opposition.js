const express = require('express');
const {
  getParties,
  createParty,
  updateParty,
  deleteParty,
  getEntries,
  getSummary,
  createEntry,
  updateEntry,
  deleteEntry,
  fetchDetails,
  refreshEntry,
  updateEntryStats,
  bulkChangeParty,
} = require('../controllers/oppositionController');
const { protect, authorize } = require('../middleware/auth');

const router = express.Router();

// Party registry
router.get('/parties', protect, getParties);
router.post('/parties', protect, authorize('admin'), createParty);
router.put('/parties/:id', protect, authorize('admin'), updateParty);
router.delete('/parties/:id', protect, authorize('admin'), deleteParty);

// Summary & utility routes (must come before /:id)
router.get('/summary', protect, getSummary);
router.post('/fetch-details', protect, fetchDetails);
router.post('/bulk-change-party', protect, authorize('admin'), bulkChangeParty);

// Entry CRUD & stats
router.get('/', protect, getEntries);
router.post('/', protect, createEntry);
router.post('/:id/refresh', protect, refreshEntry);
router.put('/:id/stats', protect, updateEntryStats);
router.put('/:id', protect, updateEntry);
router.delete('/:id', protect, deleteEntry);

module.exports = router;
