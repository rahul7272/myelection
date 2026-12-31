const mongoose = require('mongoose');

const oppositionPartySchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Please provide a party name'],
      trim: true,
      unique: true,
    },
    fullName: {
      type: String,
      default: '',
      trim: true,
    },
    shortCode: {
      type: String,
      default: '',
      trim: true,
      uppercase: true,
    },
    color: {
      type: String,
      default: '#64748b',
      trim: true,
    },
    leaderName: {
      type: String,
      default: '',
      trim: true,
    },
    status: {
      type: String,
      enum: ['active', 'archived'],
      default: 'active',
    },
    isDefault: {
      type: Boolean,
      default: false,
    },
    sortOrder: {
      type: Number,
      default: 50,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

oppositionPartySchema.index({ status: 1, sortOrder: 1, name: 1 });

module.exports = mongoose.model('OppositionParty', oppositionPartySchema);
