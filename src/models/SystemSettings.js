const mongoose = require('mongoose');

const systemSettingsSchema = new mongoose.Schema({
  key: {
    type: String,
    unique: true,
    default: 'global',
  },
  overallDailyLimit: {
    type: Number,
    default: 0,
    min: 0,
  },
  options: {
    type: mongoose.Schema.Types.Mixed,
    default: {},
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

module.exports = mongoose.model('SystemSettings', systemSettingsSchema);
