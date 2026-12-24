const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Please provide a name'],
  },
  email: {
    type: String,
    required: [true, 'Please provide an email or username'],
    unique: true,
  },
  password: {
    type: String,
    required: [true, 'Please provide a password'],
    minlength: 6,
    select: false,
  },
  role: {
    type: String,
    enum: ['user', 'admin'],
    default: 'user',
  },
  whatsappAlerts: {
    enabled: {
      type: Boolean,
      default: false,
    },
    apiUrl: {
      type: String,
      default: 'https://wawhatsapp.meharetech.com/api/messages/send',
      trim: true,
    },
    apiKey: {
      type: String,
      default: '',
      trim: true,
      select: false,
    },
    sessionId: {
      type: String,
      default: '',
      trim: true,
    },
    phones: {
      type: [String],
      default: [],
    },
  },
  limits: {
    useCustom: {
      type: Boolean,
      default: false,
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
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

// Encrypt password using bcrypt
userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) {
    return next();
  }

  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

// Match user-entered password to hashed password in database
userSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

module.exports = mongoose.model('User', userSchema);
