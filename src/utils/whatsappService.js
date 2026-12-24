const axios = require('axios');
const User = require('../models/User');

const DEFAULT_WHATSAPP_API_URL = 'https://wawhatsapp.meharetech.com/api/messages/send';

const isValidHttpUrl = (value) => {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
};

const splitPhoneInput = (raw) => {
  const str = String(raw || '').trim();
  if (!str) return [];
  if (/[,;|\n]/.test(str)) {
    return str.split(/[,;|\n]+/);
  }
  const spaceParts = str.split(/\s+/).filter(Boolean);
  if (spaceParts.length > 1 && spaceParts.every((p) => {
    const d = p.replace(/\D/g, '');
    return d.length >= 7 && d.length <= 15;
  })) {
    return spaceParts;
  }
  return [str];
};

const normalizePhones = (input) => {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? splitPhoneInput(input)
      : [];

  const valid = [];
  const invalid = [];
  const seen = new Set();

  for (const item of rawList) {
    const trimmed = String(item || '').trim();
    if (!trimmed) continue;

    const digits = trimmed.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) {
      invalid.push(trimmed);
      continue;
    }

    if (!seen.has(digits)) {
      seen.add(digits);
      valid.push(digits);
    }
  }

  return { valid, invalid };
};

const maskApiKey = (apiKey) => {
  if (!apiKey || typeof apiKey !== 'string') return '';
  if (apiKey.length <= 8) return '••••••••';
  return `${apiKey.slice(0, 6)}••••${apiKey.slice(-4)}`;
};

const formatWhatsAppAlertSettings = (wa = {}) => ({
  enabled: Boolean(wa.enabled),
  apiUrl: wa.apiUrl || DEFAULT_WHATSAPP_API_URL,
  sessionId: wa.sessionId || '',
  phones: Array.isArray(wa.phones) ? wa.phones : [],
  hasApiKey: Boolean(wa.apiKey),
  apiKeyMasked: maskApiKey(wa.apiKey),
});

const sendSingleWhatsAppMessage = async ({ apiUrl, apiKey, sessionId, to, message }) => {
  const response = await axios.post(
    apiUrl,
    { sessionId, to, message },
    {
      headers: {
        'X-Api-Key': apiKey,
        'Content-Type': 'application/json',
      },
      timeout: 15000,
    }
  );
  return response.data;
};

const sendWhatsAppToMany = async ({ apiUrl, apiKey, sessionId, phones, message }) => {
  const settled = await Promise.allSettled(
    phones.map((phone) =>
      sendSingleWhatsAppMessage({ apiUrl, apiKey, sessionId, to: phone, message })
    )
  );

  const results = settled.map((item, idx) => {
    const phone = phones[idx];
    if (item.status === 'fulfilled') {
      return { phone, success: true, data: item.value };
    }
    const errMsg =
      item.reason?.response?.data?.message ||
      item.reason?.response?.data?.error ||
      item.reason?.message ||
      'Failed to send message';
    return { phone, success: false, error: errMsg };
  });

  const sentCount = results.filter((r) => r.success).length;
  const failedCount = results.length - sentCount;

  return { sentCount, failedCount, results };
};

const formatAlertMessage = ({ title, user, fileName, details = {} }) => {
  const lines = [
    `*Election Portal Alert*`,
    `*Event:* ${title}`,
    `*User:* ${user?.name || 'Unknown'} (${user?.email || 'N/A'})`,
  ];

  for (const [label, value] of Object.entries(details)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      lines.push(`*${label}:* ${String(value).trim()}`);
    }
  }

  if (fileName) {
    lines.push(`*File:* ${fileName}`);
  }

  lines.push(`*Time:* ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`);
  return lines.join('\n');
};

const sendSubmissionWhatsAppAlert = async ({ targetUserId, title, user, fileName, details }) => {
  try {
    if (!targetUserId) {
      return { skipped: true, reason: 'missing_user_id' };
    }

    const targetUser = await User.findById(targetUserId).select(
      'name email whatsappAlerts.enabled whatsappAlerts.apiUrl whatsappAlerts.sessionId whatsappAlerts.phones +whatsappAlerts.apiKey'
    );
    const wa = targetUser?.whatsappAlerts;

    if (!wa || !wa.enabled) {
      return { skipped: true, reason: 'disabled' };
    }

    const apiUrl = (wa.apiUrl || DEFAULT_WHATSAPP_API_URL).trim();
    const apiKey = (wa.apiKey || '').trim();
    const sessionId = (wa.sessionId || '').trim();
    const { valid: phones } = normalizePhones(wa.phones || []);

    if (!isValidHttpUrl(apiUrl) || !apiKey || !sessionId || phones.length === 0) {
      console.warn(`[WHATSAPP_ALERT] Incomplete settings for user ${targetUserId}; skipping alert.`);
      return { skipped: true, reason: 'incomplete_config' };
    }

    const message = formatAlertMessage({
      title,
      user: user || targetUser,
      fileName,
      details,
    });

    const summary = await sendWhatsAppToMany({ apiUrl, apiKey, sessionId, phones, message });
    console.log(
      `[WHATSAPP_ALERT] Event "${title}" -> sent: ${summary.sentCount}, failed: ${summary.failedCount}`
    );
    return { skipped: false, ...summary };
  } catch (error) {
    console.error('[WHATSAPP_ALERT] Dispatch error:', error.message);
    return { skipped: false, sentCount: 0, failedCount: 0, error: error.message };
  }
};

module.exports = {
  DEFAULT_WHATSAPP_API_URL,
  isValidHttpUrl,
  normalizePhones,
  maskApiKey,
  formatWhatsAppAlertSettings,
  sendWhatsAppToMany,
  sendSubmissionWhatsAppAlert,
};
