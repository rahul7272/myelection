const mongoose = require('mongoose');

const groupScraperSchema = new mongoose.Schema({
  url: {
    type: String,
    required: [true, 'Please provide a URL']
  },
  groupName: {
    type: String,
    default: ''
  },
  privacy: {
    type: String,
    default: ''
  },
  members: {
    type: String,
    default: ''
  },
  memberCount: {
    type: Number,
    default: 0
  },
  posts: {
    type: String,
    default: ''
  },
  joinState: {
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

module.exports = mongoose.model('GroupScraper', groupScraperSchema);
