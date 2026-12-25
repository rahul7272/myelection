const mongoose = require('mongoose');

const campaignSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  platform: {
    type: String,
    enum: ['facebook', 'instagram', 'whatsapp'],
    default: 'facebook'
  },
  type: {
    type: String,
    enum: [
      'post', 'story', 'group', 'comment', 'bulk', 'invite',
      'insta-story', 'insta-message', 'insta-share', 'insta-comment', 'insta-like', 'insta-group-msg',
      'whatsapp-message', 'whatsapp-bulk', 'whatsapp-status'
    ],
    required: true
  },
  campaignName: {
    type: String,
    required: [true, 'Please provide a campaign name']
  },
  caption: {
    type: String
  },
  commentsList: {
    type: [String],
    default: []
  },
  targetUrl: {
    type: String
  },
  nature: {
    type: String // for comments: positive, negative, neutral
  },
  messageText: {
    type: String // for bulk sender and whatsapp
  },
  fbPageUrl: {
    type: String // for invite on page
  },
  fileName: {
    type: String
  },
  status: {
    type: String,
    enum: ['pending', 'running', 'complete', 'active', 'expired', 'rejected', 'approved'],
    default: 'pending'
  },
  completionFile: {
    type: String // name/url of file attached on completion
  },
  startedAt: {
    type: Date
  },
  completedAt: {
    type: Date
  },
  durationHours: {
    type: Number,
    default: 3
  },
  initialEngagement: {
    reactions: { type: Number, default: null },
    comments: { type: Number, default: null },
    shares: { type: Number, default: null },
    views: { type: Number, default: null },
    recordedAt: { type: Date }
  },
  engagement: {
    reactions: { type: Number, default: null },
    comments: { type: Number, default: null },
    shares: { type: Number, default: null },
    views: { type: Number, default: null },
    updatedAt: { type: Date }
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('Campaign', campaignSchema);
