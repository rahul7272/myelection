const mongoose = require('mongoose');

const profileScraperSchema = new mongoose.Schema({
  url: {
    type: String,
    required: [true, 'Please provide a profile URL']
  },
  profileChrome: {
    type: String,
    default: ''
  },
  profileName: {
    type: String,
    default: ''
  },
  friendCount: {
    type: String,
    default: ''
  },
  friendCountNum: {
    type: Number,
    default: 0
  },
  highlightedDetails: {
    type: String,
    default: ''
  },
  totalPages: {
    type: String,
    default: ''
  },
  totalGroups: {
    type: String,
    default: ''
  },
  totalJoinedGroups: {
    type: String,
    default: ''
  },
  contactInfo: {
    type: String,
    default: ''
  },
  notes: {
    type: String,
    default: ''
  },
  uploadedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('ProfileScraper', profileScraperSchema);
