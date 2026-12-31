const mongoose = require('mongoose');

const oppositionEntrySchema = new mongoose.Schema(
  {
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Please assign an owner account'],
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    party: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'OppositionParty',
      default: null,
      index: true,
    },
    partyName: {
      type: String,
      required: [true, 'Please select or enter a party name'],
      trim: true,
      index: true,
    },
    partyColor: {
      type: String,
      default: '#64748b',
      trim: true,
    },
    entryType: {
      type: String,
      enum: ['page', 'post'],
      default: 'page',
      index: true,
    },
    platform: {
      type: String,
      enum: ['facebook', 'instagram', 'whatsapp', 'youtube', 'other'],
      default: 'facebook',
      index: true,
    },
    title: {
      type: String,
      required: [true, 'Please provide a title or page name'],
      trim: true,
    },
    url: {
      type: String,
      required: [true, 'Please provide a valid URL'],
      trim: true,
    },
    leaderName: {
      type: String,
      default: '',
      trim: true,
    },
    constituency: {
      type: String,
      default: '',
      trim: true,
    },
    stance: {
      type: String,
      enum: ['neutral', 'attack', 'promotion', 'rumor', 'issue'],
      default: 'neutral',
    },
    notes: {
      type: String,
      default: '',
      trim: true,
    },
    status: {
      type: String,
      enum: ['active', 'monitoring', 'responded', 'archived'],
      default: 'active',
    },
    observedAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    // Followers tracking (used when entryType === 'page')
    followers: {
      type: String,
      default: '',
      trim: true,
    },
    followerCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    initialFollowerCount: {
      type: Number,
      default: null,
      min: 0,
    },
    initialFollowersAt: {
      type: Date,
      default: null,
    },
    followersUpdatedAt: {
      type: Date,
      default: null,
    },
    // Engagement tracking (used when entryType === 'post')
    initialEngagement: {
      reactions: { type: Number, default: null },
      comments: { type: Number, default: null },
      shares: { type: Number, default: null },
      views: { type: Number, default: null },
      recordedAt: { type: Date, default: null },
    },
    engagement: {
      reactions: { type: Number, default: null },
      comments: { type: Number, default: null },
      shares: { type: Number, default: null },
      views: { type: Number, default: null },
      updatedAt: { type: Date, default: null },
    },
  },
  {
    timestamps: true,
  }
);

oppositionEntrySchema.index({ owner: 1, partyName: 1, entryType: 1 });
oppositionEntrySchema.index({ observedAt: -1, createdAt: -1 });

module.exports = mongoose.model('OppositionEntry', oppositionEntrySchema);
