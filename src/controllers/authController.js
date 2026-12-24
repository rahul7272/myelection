const User = require('../models/User');
const SystemSettings = require('../models/SystemSettings');
const jwt = require('jsonwebtoken');
const {
  DEFAULT_WHATSAPP_API_URL,
  isValidHttpUrl,
  normalizePhones,
  formatWhatsAppAlertSettings,
  sendWhatsAppToMany,
} = require('../utils/whatsappService');
const {
  MENU_OPTIONS,
  toNonNegInt,
  normalizeOptions,
  getSystemSettings,
  resolveEffectiveLimits,
  getUsersTodayUsageMap,
  getUserTodayUsage,
} = require('../utils/limitsService');

// Generate JWT token
const generateToken = (id) => {
  return jwt.sign({ id }, process.env.JWT_SECRET, {
    expiresIn: '30d',
  });
};

// @desc    Register a new user
// @route   POST /api/auth/register
// @access  Public
exports.register = async (req, res) => {
  try {
    const { name, email, password, role } = req.body;

    // Check if user exists
    const userExists = await User.findOne({ email });

    if (userExists) {
      return res.status(400).json({ success: false, message: 'User already exists' });
    }

    // Create user
    const user = await User.create({
      name,
      email,
      password,
      role: role || 'user',
    });

    if (user) {
      res.status(201).json({
        success: true,
        token: generateToken(user._id),
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      });
    }
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Login user
// @route   POST /api/auth/login
// @access  Public
exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;

    // Check for user
    const user = await User.findOne({ email }).select('+password');

    if (!user) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    // Check if password matches
    const isMatch = await user.matchPassword(password);

    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    res.json({
      success: true,
      token: generateToken(user._id),
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get current logged in user
// @route   GET /api/auth/me
// @access  Private
exports.getMe = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    res.status(200).json({
      success: true,
      data: user,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get all registered users (Admin)
// @route   GET /api/auth/users
// @access  Private/Admin
exports.getAllUsers = async (req, res) => {
  try {
    const [users, systemSettings] = await Promise.all([
      User.find({}).select('name email role limits createdAt').sort({ createdAt: -1 }).lean(),
      getSystemSettings(),
    ]);

    const usageMap = await getUsersTodayUsageMap(users.map((u) => u._id));

    const enriched = users.map((u) => {
      const effectiveLimits = resolveEffectiveLimits(u.limits, systemSettings);
      const todayUsage = usageMap[String(u._id)] || { totalToday: 0, byType: {} };
      return {
        ...u,
        effectiveLimits,
        todayUsage,
      };
    });

    res.status(200).json({
      success: true,
      data: enriched,
      systemSettings,
      menuOptions: MENU_OPTIONS,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Create a new candidate/operator account (Admin)
// @route   POST /api/auth/users
// @access  Private/Admin
exports.createUserAdmin = async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const role = req.body.role === 'admin' ? 'admin' : 'user';

    if (!name) {
      return res.status(400).json({ success: false, message: 'Please provide a full name.' });
    }
    if (!email) {
      return res.status(400).json({ success: false, message: 'Please provide an email or login ID.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters long.' });
    }

    const exists = await User.findOne({ email });
    if (exists) {
      return res.status(400).json({ success: false, message: 'An account with this email/ID already exists.' });
    }

    const systemSettings = await getSystemSettings();
    let limitsPayload = {
      useCustom: false,
      overallDailyLimit: systemSettings.overallDailyLimit,
      options: systemSettings.options,
    };

    if (req.body.limits && req.body.limits.useCustom) {
      limitsPayload = {
        useCustom: true,
        overallDailyLimit: toNonNegInt(req.body.limits.overallDailyLimit, 0),
        options: normalizeOptions(req.body.limits.options, systemSettings.options),
      };
    }

    const user = await User.create({
      name,
      email,
      password,
      role,
      limits: limitsPayload,
    });

    res.status(201).json({
      success: true,
      message: `${role === 'admin' ? 'Administrator' : 'Candidate / Operator'} "${user.name}" created successfully.`,
      data: {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        limits: user.limits,
        effectiveLimits: resolveEffectiveLimits(user.limits, systemSettings),
        todayUsage: { totalToday: 0, byType: {} },
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Update per-user daily limits and menu access (Admin)
// @route   PUT /api/auth/users/:id/limits
// @access  Private/Admin
exports.updateUserLimitsAdmin = async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select('name email role limits');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const systemSettings = await getSystemSettings();
    const useCustom = Boolean(req.body.useCustom);
    const overallDailyLimit = toNonNegInt(req.body.overallDailyLimit, 0);
    const options = normalizeOptions(req.body.options, systemSettings.options);

    const updated = await User.findByIdAndUpdate(
      req.params.id,
      {
        $set: {
          limits: {
            useCustom,
            overallDailyLimit,
            options,
          },
        },
      },
      { new: true, runValidators: true }
    ).select('name email role limits createdAt').lean();

    const todayUsage = await getUserTodayUsage(updated._id);

    res.status(200).json({
      success: true,
      message: useCustom
        ? `Custom daily limits saved for ${updated.name}.`
        : `${updated.name} switched to System Default limits.`,
      data: {
        ...updated,
        effectiveLimits: resolveEffectiveLimits(updated.limits, systemSettings),
        todayUsage,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get global system settings for daily upload limits (Admin)
// @route   GET /api/auth/system-settings
// @access  Private/Admin
exports.getSystemSettingsAdmin = async (req, res) => {
  try {
    const settings = await getSystemSettings();
    res.status(200).json({
      success: true,
      data: settings,
      menuOptions: MENU_OPTIONS,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Update global system settings for daily upload limits (Admin)
// @route   PUT /api/auth/system-settings
// @access  Private/Admin
exports.updateSystemSettingsAdmin = async (req, res) => {
  try {
    const current = await getSystemSettings();
    const overallDailyLimit = req.body.overallDailyLimit !== undefined
      ? toNonNegInt(req.body.overallDailyLimit, 0)
      : current.overallDailyLimit;
    const options = normalizeOptions(req.body.options, current.options);

    const updated = await SystemSettings.findOneAndUpdate(
      { key: 'global' },
      {
        $set: {
          overallDailyLimit,
          options,
          updatedAt: new Date(),
        },
      },
      { upsert: true, new: true, runValidators: true }
    ).lean();

    if (req.body.applyToAll === true) {
      await User.updateMany(
        { role: { $ne: 'admin' } },
        {
          $set: {
            'limits.useCustom': false,
            'limits.overallDailyLimit': overallDailyLimit,
            'limits.options': options,
          },
        }
      );
    }

    res.status(200).json({
      success: true,
      message: req.body.applyToAll
        ? 'System default limits saved and applied to all users.'
        : 'System default limits saved successfully.',
      data: {
        overallDailyLimit: updated.overallDailyLimit,
        options: normalizeOptions(updated.options),
        updatedAt: updated.updatedAt,
      },
      menuOptions: MENU_OPTIONS,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get current user's effective limits and today's usage
// @route   GET /api/auth/my-limits
// @access  Private
exports.getMyLimits = async (req, res) => {
  try {
    const [user, systemSettings, todayUsage] = await Promise.all([
      User.findById(req.user.id).select('role limits').lean(),
      getSystemSettings(),
      getUserTodayUsage(req.user.id),
    ]);

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const effectiveLimits = user.role === 'admin'
      ? {
          useCustom: false,
          isAdmin: true,
          overallDailyLimit: 0,
          options: normalizeOptions({}),
        }
      : {
          isAdmin: false,
          ...resolveEffectiveLimits(user.limits, systemSettings),
        };

    res.status(200).json({
      success: true,
      data: {
        effectiveLimits,
        todayUsage,
        menuOptions: MENU_OPTIONS,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Delete a user (Admin)
// @route   DELETE /api/auth/users/:id
// @access  Private/Admin
exports.deleteUser = async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    
    if (user.role === 'admin') {
      return res.status(400).json({ success: false, message: 'Cannot delete an administrator account' });
    }

    const Campaign = require('../models/Campaign');
    const RosterFile = require('../models/RosterFile');
    const UserScraped = require('../models/UserScraped');
    const ProfileScraper = require('../models/ProfileScraper');
    const GroupScraper = require('../models/GroupScraper');

    await Promise.all([
      Campaign.deleteMany({ user: req.params.id }),
      RosterFile.deleteMany({ uploadedBy: req.params.id }),
      UserScraped.deleteMany({ uploadedBy: req.params.id }),
      ProfileScraper.deleteMany({ uploadedBy: req.params.id }),
      GroupScraper.deleteMany({ uploadedBy: req.params.id }),
      User.findByIdAndDelete(req.params.id)
    ]);

    res.status(200).json({ success: true, message: 'User and all associated data deleted successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Change user password (Admin)
// @route   PUT /api/auth/users/:id/password
// @access  Private/Admin
exports.changeUserPassword = async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const bcrypt = require('bcryptjs');
    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(req.body.password, salt);
    await user.save();

    res.status(200).json({ success: true, message: 'Password updated successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get current user's WhatsApp alert settings
// @route   GET /api/auth/whatsapp-settings
// @access  Private
exports.getWhatsAppSettings = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select(
      'whatsappAlerts.enabled whatsappAlerts.apiUrl whatsappAlerts.sessionId whatsappAlerts.phones +whatsappAlerts.apiKey'
    );
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.status(200).json({
      success: true,
      data: formatWhatsAppAlertSettings(user.whatsappAlerts),
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Update current user's WhatsApp alert settings
// @route   PUT /api/auth/whatsapp-settings
// @access  Private
exports.updateWhatsAppSettings = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select(
      'whatsappAlerts.enabled whatsappAlerts.apiUrl whatsappAlerts.sessionId whatsappAlerts.phones +whatsappAlerts.apiKey'
    );
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const existing = user.whatsappAlerts || {};
    const enabled = typeof req.body.enabled === 'boolean' ? req.body.enabled : Boolean(existing.enabled);
    const apiUrl = (req.body.apiUrl !== undefined ? String(req.body.apiUrl) : existing.apiUrl || DEFAULT_WHATSAPP_API_URL).trim() || DEFAULT_WHATSAPP_API_URL;
    const sessionId = (req.body.sessionId !== undefined ? String(req.body.sessionId) : existing.sessionId || '').trim();

    let apiKey = existing.apiKey || '';
    if (req.body.clearApiKey === true) {
      apiKey = '';
    } else if (typeof req.body.apiKey === 'string' && req.body.apiKey.trim() !== '') {
      apiKey = req.body.apiKey.trim();
    }

    const phoneSource = req.body.phones !== undefined ? req.body.phones : existing.phones || [];
    const { valid: phones, invalid } = normalizePhones(phoneSource);

    if (invalid.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Invalid phone number(s): ${invalid.join(', ')}. Include country code (7–15 digits).`,
      });
    }

    if (!isValidHttpUrl(apiUrl)) {
      return res.status(400).json({
        success: false,
        message: 'Please enter a valid HTTP or HTTPS WhatsApp API URL.',
      });
    }

    if (enabled) {
      if (!apiKey) {
        return res.status(400).json({
          success: false,
          message: 'API Key (X-Api-Key) is required when WhatsApp alerts are enabled.',
        });
      }
      if (!sessionId) {
        return res.status(400).json({
          success: false,
          message: 'Session ID is required when WhatsApp alerts are enabled.',
        });
      }
      if (phones.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Add at least one phone number when WhatsApp alerts are enabled.',
        });
      }
    }

    const updated = await User.findByIdAndUpdate(
      req.user.id,
      {
        $set: {
          whatsappAlerts: {
            enabled,
            apiUrl,
            apiKey,
            sessionId,
            phones,
          },
        },
      },
      { new: true, runValidators: true }
    ).select(
      'whatsappAlerts.enabled whatsappAlerts.apiUrl whatsappAlerts.sessionId whatsappAlerts.phones +whatsappAlerts.apiKey'
    );

    res.status(200).json({
      success: true,
      message: 'WhatsApp alert settings saved successfully.',
      data: formatWhatsAppAlertSettings(updated.whatsappAlerts),
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Send a test WhatsApp alert using saved or provided settings
// @route   POST /api/auth/whatsapp-settings/test
// @access  Private
exports.testWhatsAppSettings = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select(
      'name email whatsappAlerts.enabled whatsappAlerts.apiUrl whatsappAlerts.sessionId whatsappAlerts.phones +whatsappAlerts.apiKey'
    );
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const existing = user.whatsappAlerts || {};
    const apiUrl = (req.body.apiUrl || existing.apiUrl || DEFAULT_WHATSAPP_API_URL).trim();
    const sessionId = (req.body.sessionId !== undefined && String(req.body.sessionId).trim() !== ''
      ? String(req.body.sessionId)
      : existing.sessionId || ''
    ).trim();
    const apiKey = (req.body.apiKey && String(req.body.apiKey).trim() !== ''
      ? String(req.body.apiKey)
      : existing.apiKey || ''
    ).trim();

    const phoneSource = req.body.phones !== undefined ? req.body.phones : existing.phones || [];
    const { valid: phones, invalid } = normalizePhones(phoneSource);

    if (invalid.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Invalid phone number(s): ${invalid.join(', ')}.`,
      });
    }
    if (!isValidHttpUrl(apiUrl)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid API URL.' });
    }
    if (!apiKey) {
      return res.status(400).json({ success: false, message: 'API Key (X-Api-Key) is required for testing.' });
    }
    if (!sessionId) {
      return res.status(400).json({ success: false, message: 'Session ID is required for testing.' });
    }
    if (phones.length === 0) {
      return res.status(400).json({ success: false, message: 'Add at least one phone number to send a test alert.' });
    }

    const message = (req.body.message && String(req.body.message).trim()) ||
      `*Election Portal Test Alert*\nYour WhatsApp submission notifications are configured properly.\n*User:* ${user.name || 'User'} (${user.email})\n*Time:* ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`;

    const summary = await sendWhatsAppToMany({ apiUrl, apiKey, sessionId, phones, message });

    res.status(200).json({
      success: summary.sentCount > 0,
      message: summary.failedCount === 0
        ? `Test alert sent to ${summary.sentCount} number(s).`
        : `Sent to ${summary.sentCount}, failed for ${summary.failedCount} number(s).`,
      ...summary,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
