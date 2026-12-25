const mongoose = require('mongoose');

const candidatePageSchema = new mongoose.Schema(
  {
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Please assign an owner account'],
      index: true,
    },
    isMain: {
      type: Boolean,
      default: false,
      index: true,
    },
    platform: {
      type: String,
      enum: ['facebook', 'instagram', 'whatsapp', 'other'],
      default: 'facebook',
      index: true,
    },
    pageName: {
      type: String,
      required: [true, 'Please provide a page name'],
      trim: true,
    },
    pageUrl: {
      type: String,
      required: [true, 'Please provide a page URL'],
      trim: true,
    },
    pageType: {
      type: String,
      default: 'Official',
      trim: true,
    },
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
    following: {
      type: String,
      default: '',
      trim: true,
    },
    followingCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    category: {
      type: String,
      default: '',
      trim: true,
    },
    email: {
      type: String,
      default: '',
      trim: true,
    },
    followersUrl: {
      type: String,
      default: '',
      trim: true,
    },
    description: {
      type: String,
      default: '',
      trim: true,
    },
    status: {
      type: String,
      enum: ['active', 'paused', 'archived'],
      default: 'active',
    },
    verified: {
      type: Boolean,
      default: false,
    },
    notes: {
      type: String,
      default: '',
      trim: true,
    },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

candidatePageSchema.index({ owner: 1, platform: 1, isMain: -1 });

module.exports = mongoose.model('CandidatePage', candidatePageSchema);
