const mongoose = require('mongoose');
const Campaign = require('../models/Campaign');
const SystemSettings = require('../models/SystemSettings');

const MENU_OPTIONS = [
  // Facebook
  { key: 'post', platform: 'facebook', label: 'Facebook Post', path: '/panel/do-post' },
  { key: 'story', platform: 'facebook', label: 'Story Share', path: '/panel/post-story' },
  { key: 'group', platform: 'facebook', label: 'Group Outreach', path: '/panel/group-posting' },
  { key: 'comment', platform: 'facebook', label: 'Comments', path: '/panel/post-comment' },
  { key: 'bulk', platform: 'facebook', label: 'Bulk Sender', path: '/panel/bulk-sender' },
  { key: 'invite', platform: 'facebook', label: 'Page Invites', path: '/panel/invite-on-page' },
  // Instagram
  { key: 'insta-story', platform: 'instagram', label: 'Instagram Story', path: '/panel/insta/post-story' },
  { key: 'insta-message', platform: 'instagram', label: 'Direct Message', path: '/panel/insta/message' },
  { key: 'insta-share', platform: 'instagram', label: 'Share Link', path: '/panel/insta/share' },
  { key: 'insta-comment', platform: 'instagram', label: 'Instagram Comments', path: '/panel/insta/comment' },
  { key: 'insta-like', platform: 'instagram', label: 'Instagram Likes', path: '/panel/insta/like' },
  { key: 'insta-group-msg', platform: 'instagram', label: 'Group Message', path: '/panel/insta/group-msg' },
  // WhatsApp
  { key: 'whatsapp-bulk', platform: 'whatsapp', label: 'Bulk Broadcast', path: '/panel/whatsapp/bulk' },
  { key: 'whatsapp-message', platform: 'whatsapp', label: 'WhatsApp Message', path: '/panel/whatsapp/message' },
  { key: 'whatsapp-status', platform: 'whatsapp', label: 'WhatsApp Status', path: '/panel/whatsapp/status' },
];

const MENU_OPTION_MAP = Object.fromEntries(MENU_OPTIONS.map((o) => [o.key, o]));

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const getIstDayRange = (now = new Date()) => {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  const start = new Date(shifted.getTime() - IST_OFFSET_MS);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
};

const toNonNegInt = (val, fallback = 0) => {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.floor(num);
};

const buildDefaultOptions = () => {
  const options = {};
  for (const item of MENU_OPTIONS) {
    options[item.key] = { enabled: true, dailyLimit: 0 };
  }
  return options;
};

const normalizeOptions = (input = {}, base = null) => {
  const defaults = base || buildDefaultOptions();
  const result = {};
  for (const item of MENU_OPTIONS) {
    const baseEntry = defaults[item.key] || { enabled: true, dailyLimit: 0 };
    const rawEntry = input && typeof input === 'object' ? input[item.key] : undefined;
    result[item.key] = {
      enabled: rawEntry && typeof rawEntry.enabled === 'boolean'
        ? rawEntry.enabled
        : (typeof baseEntry.enabled === 'boolean' ? baseEntry.enabled : true),
      dailyLimit: rawEntry && rawEntry.dailyLimit !== undefined
        ? toNonNegInt(rawEntry.dailyLimit, 0)
        : toNonNegInt(baseEntry.dailyLimit, 0),
    };
  }
  return result;
};

const getSystemSettings = async () => {
  let doc = await SystemSettings.findOne({ key: 'global' }).lean();
  if (!doc) {
    const created = await SystemSettings.create({
      key: 'global',
      overallDailyLimit: 0,
      options: buildDefaultOptions(),
    });
    doc = created.toObject();
  }
  return {
    overallDailyLimit: toNonNegInt(doc.overallDailyLimit, 0),
    options: normalizeOptions(doc.options),
    updatedAt: doc.updatedAt,
  };
};

const resolveEffectiveLimits = (userLimits, systemSettings) => {
  const useCustom = Boolean(userLimits && userLimits.useCustom);
  if (!useCustom) {
    return {
      useCustom: false,
      overallDailyLimit: toNonNegInt(systemSettings.overallDailyLimit, 0),
      options: normalizeOptions(systemSettings.options),
    };
  }

  return {
    useCustom: true,
    overallDailyLimit: toNonNegInt(userLimits.overallDailyLimit, systemSettings.overallDailyLimit || 0),
    options: normalizeOptions(userLimits.options, systemSettings.options),
  };
};

const getUsersTodayUsageMap = async (userIds = null) => {
  const { start, end } = getIstDayRange();
  const match = { createdAt: { $gte: start, $lt: end } };

  if (Array.isArray(userIds) && userIds.length > 0) {
    match.user = {
      $in: userIds
        .filter(Boolean)
        .map((id) => (id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(id))),
    };
  }

  const rows = await Campaign.aggregate([
    { $match: match },
    {
      $group: {
        _id: { user: '$user', type: '$type' },
        count: { $sum: 1 },
      },
    },
  ]);

  const map = {};
  for (const row of rows) {
    const uid = String(row._id.user);
    const type = row._id.type;
    if (!map[uid]) {
      map[uid] = { totalToday: 0, byType: {} };
    }
    map[uid].totalToday += row.count;
    map[uid].byType[type] = (map[uid].byType[type] || 0) + row.count;
  }
  return map;
};

const getUserTodayUsage = async (userId) => {
  const map = await getUsersTodayUsageMap([userId]);
  return map[String(userId)] || { totalToday: 0, byType: {} };
};

const checkUserSubmissionLimit = async (user, type) => {
  if (!user || user.role === 'admin') {
    return { allowed: true };
  }

  const optionMeta = MENU_OPTION_MAP[type];
  const label = optionMeta ? optionMeta.label : type;
  const systemSettings = await getSystemSettings();
  const effective = resolveEffectiveLimits(user.limits, systemSettings);
  const usage = await getUserTodayUsage(user._id || user.id);

  const optionRule = effective.options[type] || { enabled: true, dailyLimit: 0 };

  if (!optionRule.enabled) {
    return {
      allowed: false,
      status: 403,
      code: 'OPTION_DISABLED',
      message: `${label} is disabled for your account by the administrator.`,
      usage,
      effectiveLimits: effective,
    };
  }

  const usedForType = usage.byType[type] || 0;
  if (optionRule.dailyLimit > 0 && usedForType >= optionRule.dailyLimit) {
    return {
      allowed: false,
      status: 429,
      code: 'OPTION_DAILY_LIMIT',
      message: `Daily limit reached for ${label} (${usedForType}/${optionRule.dailyLimit} today). Resets at 12:00 AM IST.`,
      usage,
      effectiveLimits: effective,
    };
  }

  if (effective.overallDailyLimit > 0 && usage.totalToday >= effective.overallDailyLimit) {
    return {
      allowed: false,
      status: 429,
      code: 'OVERALL_DAILY_LIMIT',
      message: `Overall daily upload limit reached (${usage.totalToday}/${effective.overallDailyLimit} today). Resets at 12:00 AM IST.`,
      usage,
      effectiveLimits: effective,
    };
  }

  return {
    allowed: true,
    usage: {
      totalToday: usage.totalToday + 1,
      byType: { ...usage.byType, [type]: usedForType + 1 },
    },
    effectiveLimits: effective,
  };
};

module.exports = {
  MENU_OPTIONS,
  MENU_OPTION_MAP,
  getIstDayRange,
  toNonNegInt,
  buildDefaultOptions,
  normalizeOptions,
  getSystemSettings,
  resolveEffectiveLimits,
  getUsersTodayUsageMap,
  getUserTodayUsage,
  checkUserSubmissionLimit,
};
