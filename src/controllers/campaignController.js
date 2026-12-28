const fs = require('fs');
const axios = require('axios');
const Campaign = require('../models/Campaign');
const { sendNotificationEmail } = require('../utils/emailService');
const { sendSubmissionWhatsAppAlert } = require('../utils/whatsappService');
const { checkUserSubmissionLimit } = require('../utils/limitsService');
const { _testHelpers: urlHelpers } = require('./candidatePageController');

const parseCountOrNull = (val) => {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) && val >= 0 ? Math.round(val) : null;
  }
  const text = String(val).replace(/,/g, '').trim();
  if (!text || text.toLowerCase() === 'null') return null;
  const match = text.match(/([\d.]+)\s*([kmb])?/i);
  if (!match) return null;
  let num = parseFloat(match[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  const suffix = (match[2] || '').toLowerCase();
  if (suffix === 'k') num *= 1000;
  else if (suffix === 'm') num *= 1000000;
  else if (suffix === 'b') num *= 1000000000;
  return Math.round(num);
};

const normalizeEngagement = (raw) => {
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const normalized = {
    reactions: parseCountOrNull(obj.reactions),
    comments: parseCountOrNull(obj.comments),
    shares: parseCountOrNull(obj.shares),
    views: parseCountOrNull(obj.views),
  };
  const hasAny = Object.values(normalized).some((v) => v !== null);
  if (!hasAny) return null;
  return { ...normalized, updatedAt: new Date() };
};

const normalizeCommentsList = (raw) => {
  if (!raw) return [];
  let arr = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        arr = Array.isArray(parsed) ? parsed : [trimmed];
      } catch {
        arr = trimmed.split(/\r?\n/);
      }
    } else {
      arr = trimmed.split(/\r?\n/);
    }
  }
  if (!Array.isArray(arr)) return [];
  return arr
    .map((item) => String(item ?? '').trim().slice(0, 2000))
    .filter(Boolean)
    .slice(0, 500);
};

const extractCountAfterRoleServer = (html, roleName) => {
  const re = new RegExp(
    `data-ad-rendering-role=["']${roleName}["'][\\s\\S]{0,900}?<span[^>]*>\\s*([\\d.,]+\\s*[kmb]?)\\s*<\\/span>`,
    'i'
  );
  const m = html.match(re);
  if (!m) return null;
  const chunk = m[0].slice(20);
  if (/data-ad-rendering-role=["'](?:like|comment|share)_button["']/i.test(chunk)) return null;
  return parseCountOrNull(m[1]);
};

const extractReactionBreakdownSumServer = (html) => {
  const re = /aria-label=["'](?:like|love|care|haha|wow|sad|angry)\s*:\s*([\d.,]+\s*[kmb]?)\s*(?:people|person|others?)["']/gi;
  let total = 0;
  let found = false;
  let m;
  while ((m = re.exec(html)) !== null) {
    const n = parseCountOrNull(m[1]);
    if (n !== null) {
      total += n;
      found = true;
    }
  }
  return found ? total : null;
};

const extractCountAfterAriaServer = (html, ariaPattern) => {
  const re = new RegExp(
    `aria-label=["']${ariaPattern}[^"']*["'][\\s\\S]{0,2200}?<span[^>]*>\\s*([\\d.,]+\\s*[kmb]?)\\s*<\\/span>`,
    'i'
  );
  const m = html.match(re);
  if (!m) return null;
  const chunk = m[0].slice(10);
  if (/aria-label=["'](?:Comment|Share)\b/i.test(chunk)) return null;
  return parseCountOrNull(m[1]);
};

const extractEngagementFromHtml = (html) => {
  const result = { reactions: null, comments: null, shares: null, views: null };
  if (!html) return { data: result, isLoginWall: true };

  // 0. Facebook /posts/ layout buttons (exact totals via data-ad-rendering-role)
  result.reactions = extractCountAfterRoleServer(html, 'like_button');
  result.comments = extractCountAfterRoleServer(html, 'comment_button');
  result.shares = extractCountAfterRoleServer(html, 'share_button');

  // 1. aria-label counts (with or without comma, allows owner text before count)
  if (result.reactions === null) {
    const rxAria = html.match(/aria-label=["'][^"']*?([\d.,]+\s*[kmb]?)\s*(?:reactions?|likes?)["']/i);
    if (rxAria) result.reactions = parseCountOrNull(rxAria[1]);
  }
  if (result.comments === null) {
    const cmAria = html.match(/aria-label=["'][^"']*?([\d.,]+\s*[kmb]?)\s*comments?["']/i);
    if (cmAria) result.comments = parseCountOrNull(cmAria[1]);
  }
  if (result.shares === null) {
    const shAria = html.match(/aria-label=["'][^"']*?([\d.,]+\s*[kmb]?)\s*shares?["']/i);
    if (shAria) result.shares = parseCountOrNull(shAria[1]);
  }
  if (result.views === null) {
    const vwAria = html.match(/aria-label=["'][^"']*?([\d.,]+\s*[kmb]?)\s*(?:views?|plays?)["']/i);
    if (vwAria) result.views = parseCountOrNull(vwAria[1]);
  }

  // 2. Embedded Facebook <script> JSON keys
  if (result.reactions === null) {
    const m =
      html.match(/"reaction_count"\s*:\s*\{\s*"count"\s*:\s*(\d+)/i) ||
      html.match(/"likers"\s*:\s*\{\s*"count"\s*:\s*(\d+)/i);
    if (m) result.reactions = parseCountOrNull(m[1]);
  }
  if (result.comments === null) {
    const m =
      html.match(/"comment_count"\s*:\s*\{\s*"total_count"\s*:\s*(\d+)/i) ||
      html.match(/"total_comment_count"\s*:\s*(\d+)/i) ||
      html.match(/"comment_count"\s*:\s*\{\s*"count"\s*:\s*(\d+)/i);
    if (m) result.comments = parseCountOrNull(m[1]);
  }
  if (result.shares === null) {
    const m = html.match(/"share_count"\s*:\s*\{\s*"count"\s*:\s*(\d+)/i);
    if (m) result.shares = parseCountOrNull(m[1]);
  }
  if (result.views === null) {
    const m =
      html.match(/"video_view_count"\s*:\s*(\d+)/i) ||
      html.match(/"play_count"\s*:\s*(\d+)/i);
    if (m) result.views = parseCountOrNull(m[1]);
  }

  // 3. Sibling span fallback right after Like/Remove Like/React/Comment/Share button
  if (result.reactions === null) {
    result.reactions = extractCountAfterAriaServer(html, '(?:Remove\\s+|Un)?(?:Like|React|Love|Care|Haha|Wow|Sad|Angry)(?!\\s*:)');
  }
  if (result.comments === null) {
    result.comments = extractCountAfterAriaServer(html, 'Comment');
  }
  if (result.shares === null) {
    result.shares = extractCountAfterAriaServer(html, 'Share');
  }

  // 3b. Reaction breakdown toolbar sum fallback ("Like: 111 people" etc.)
  if (result.reactions === null) {
    result.reactions = extractReactionBreakdownSumServer(html);
  }

  // 4. Plain-text fallback
  if (result.reactions === null) {
    const m = html.match(/([\d.,]+\s*[kmb]?)\s*(?:reactions?|likes?)\b/i);
    if (m) result.reactions = parseCountOrNull(m[1]);
  }
  if (result.comments === null) {
    const m = html.match(/([\d.,]+\s*[kmb]?)\s*comments?\b/i);
    if (m) result.comments = parseCountOrNull(m[1]);
  }
  if (result.shares === null) {
    const m = html.match(/([\d.,]+\s*[kmb]?)\s*shares?\b/i);
    if (m) result.shares = parseCountOrNull(m[1]);
  }
  if (result.views === null) {
    const vwMatch = html.match(/([\d.,]+\s*[kmb]?)\s*(?:views?|plays?)\b/i);
    if (vwMatch) result.views = parseCountOrNull(vwMatch[1]);
  }

  const hasAny = Object.values(result).some((v) => v !== null);
  const lower = html.toLowerCase();
  const isLoginWall = !hasAny && /login_form|checkpoint|you must log in|log into facebook/i.test(lower);
  return { data: result, isLoginWall };
};

const CAMPAIGN_TYPE_LABELS = {
  post: 'Facebook Post',
  story: 'Facebook Story',
  group: 'Facebook Group Posting',
  comment: 'Facebook Comment',
  bulk: 'Facebook Bulk Sender',
  invite: 'Facebook Page Invite',
  'insta-story': 'Instagram Story',
  'insta-message': 'Instagram Direct Message',
  'insta-share': 'Instagram Share Link',
  'insta-comment': 'Instagram Comment',
  'insta-like': 'Instagram Like',
  'insta-group-msg': 'Instagram Group Message',
  'whatsapp-message': 'WhatsApp Message',
  'whatsapp-bulk': 'WhatsApp Bulk Broadcast',
  'whatsapp-status': 'WhatsApp Status',
};

const resolvePlatformAndLabel = (campaign) => {
  const type = campaign?.type || '';
  let platform = campaign?.platform;
  if (!platform || (platform === 'facebook' && (type.startsWith('insta-') || type.startsWith('whatsapp-')))) {
    platform = type.startsWith('insta-') ? 'instagram' : type.startsWith('whatsapp-') ? 'whatsapp' : 'facebook';
  }
  const platformName = platform === 'instagram' ? 'Instagram' : platform === 'whatsapp' ? 'WhatsApp' : 'Facebook';
  const typeLabel = CAMPAIGN_TYPE_LABELS[type] || type || `${platformName} Campaign`;
  return { platform, platformName, typeLabel };
};

const truncatePreview = (text, max = 140) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
};

// @desc    Create a new campaign
// @route   POST /api/campaigns
// @access  Private
exports.createCampaign = async (req, res) => {
  try {
    const requestedType = req.body.type;
    const limitCheck = await checkUserSubmissionLimit(req.user, requestedType);
    if (!limitCheck.allowed) {
      if (req.file && req.file.path && fs.existsSync(req.file.path)) {
        try {
          fs.unlinkSync(req.file.path);
        } catch (unlinkErr) {
          console.error('Error removing rejected upload file:', unlinkErr);
        }
      }
      return res.status(limitCheck.status).json({
        success: false,
        code: limitCheck.code,
        message: limitCheck.message,
      });
    }

    req.body.user = req.user.id;
    if (req.file) {
      req.body.fileName = req.file.filename;
    }
    if (req.body.targetUrl) {
      req.body.targetUrl = urlHelpers.stripTrackingParams(req.body.targetUrl);
    }
    const parsedEngagement = normalizeEngagement(req.body.engagement);
    if (parsedEngagement) {
      // Save submission counts permanently as Initial snapshot AND latest snapshot
      req.body.initialEngagement = {
        reactions: parsedEngagement.reactions,
        comments: parsedEngagement.comments,
        shares: parsedEngagement.shares,
        views: parsedEngagement.views,
        recordedAt: parsedEngagement.updatedAt,
      };
      req.body.engagement = parsedEngagement;
    } else {
      delete req.body.initialEngagement;
      delete req.body.engagement;
    }
    const parsedComments = normalizeCommentsList(req.body.commentsList);
    if (parsedComments.length > 0) {
      req.body.commentsList = parsedComments;
    } else {
      delete req.body.commentsList;
    }
    const campaign = await Campaign.create(req.body);

    // Operational Dispatch: Email Notification
    // We send this in background to avoid blocking response
    sendNotificationEmail(
      campaign.type || 'Campaign',
      campaign,
      req.user
    ).catch(err => console.error('Delayed email dispatch error:', err));

    // Operational Dispatch: WhatsApp Alert (Facebook, Instagram & WhatsApp)
    const { platformName, typeLabel } = resolvePlatformAndLabel(campaign);
    const preview = truncatePreview(campaign.caption || campaign.messageText);

    sendSubmissionWhatsAppAlert({
      targetUserId: req.user.id,
      title: `New ${platformName} Submission`,
      user: req.user,
      fileName: req.file ? (req.file.originalname || req.file.filename) : '',
      details: {
        Campaign: campaign.campaignName,
        Platform: platformName,
        Type: typeLabel,
        Sentiment: campaign.nature || '',
        Target: campaign.targetUrl || campaign.fbPageUrl || '',
        Message: preview,
      },
    }).catch(err => console.error('Delayed WhatsApp alert error:', err));

    res.status(201).json({
      success: true,
      data: campaign,
      usage: limitCheck.usage || undefined,
    });
  } catch (error) {
    if (req.file && req.file.path && fs.existsSync(req.file.path)) {
      try {
        fs.unlinkSync(req.file.path);
      } catch (unlinkErr) {
        console.error('Error removing failed upload file:', unlinkErr);
      }
    }
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get user's campaigns
// @route   GET /api/campaigns
// @access  Private
exports.getCampaigns = async (req, res) => {
  try {
    const query = { user: req.user.id };
    if (req.query.platform) {
      query.platform = req.query.platform;
    }
    const campaigns = await Campaign.find(query).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: campaigns.length,
      data: campaigns
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get all campaigns (Admin)
// @route   GET /api/campaigns/admin/all
// @access  Private/Admin
exports.getAllCampaignsAdmin = async (req, res) => {
  try {
    const query = {};
    if (req.query.userId) {
      query.user = req.query.userId;
    }
    if (req.query.platform) {
      query.platform = req.query.platform;
    }
    const campaigns = await Campaign.find(query).populate('user', 'name email').sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: campaigns.length,
      data: campaigns
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Update campaign status (Admin)
// @route   PUT /api/campaigns/:id/status
// @access  Private/Admin
exports.updateCampaignStatus = async (req, res) => {
  try {
    const path = require('path');
    if (req.file) {
      const ext = path.extname(req.file.originalname).toLowerCase();
      if (!['.xlsx', '.xls', '.csv', '.txt'].includes(ext)) {
        const fs = require('fs');
        try {
          fs.unlinkSync(req.file.path);
        } catch (err) {
          console.error('Error unlinking invalid proof file:', err);
        }
        return res.status(400).json({
          success: false,
          message: 'Invalid file type. Only Excel (.xlsx, .xls), CSV (.csv), and Text (.txt) files are allowed for completion proof.'
        });
      }
    }

    const updateData = {
      status: req.body.status,
      completionFile: req.file ? req.file.filename : req.body.completionFile
    };

    if (req.body.durationHours !== undefined) {
      updateData.durationHours = Number(req.body.durationHours);
    }

    if (req.body.status === 'running' || req.body.status === 'active') {
      updateData.startedAt = Date.now();
    } else if (req.body.status === 'complete' || req.body.status === 'expired') {
      updateData.completedAt = Date.now();
    }

    const campaign = await Campaign.findByIdAndUpdate(
      req.params.id,
      updateData,
      { new: true, runValidators: true }
    );

    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Campaign not found' });
    }

    const { platformName, typeLabel } = resolvePlatformAndLabel(campaign);
    sendSubmissionWhatsAppAlert({
      targetUserId: campaign.user,
      title: `${platformName} Campaign Updated (${String(campaign.status || 'updated').toUpperCase()})`,
      user: req.user,
      fileName: req.file ? (req.file.originalname || req.file.filename) : (campaign.completionFile || ''),
      details: {
        Campaign: campaign.campaignName,
        Platform: platformName,
        Type: typeLabel,
        Status: campaign.status,
      },
    }).catch(err => console.error('Delayed WhatsApp status alert error:', err));

    res.status(200).json({
      success: true,
      data: campaign
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const extractPreviewFromHtml = (html, url) => {
  const decode = (s) =>
    String(s || '')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
      .trim();

  const meta = (name) => {
    const r1 = new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']*)["']`, 'i');
    const r2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${name}["']`, 'i');
    const m = html.match(r1) || html.match(r2);
    return m ? decode(m[1]) : '';
  };

  const titleTagMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const rawTitle = meta('og:title') || (titleTagMatch ? decode(titleTagMatch[1]) : '');
  const title = /^(log\s*in|facebook|error|you must log in)/i.test(rawTitle)
    ? ''
    : rawTitle.replace(/\s*\|\s*Facebook\s*$/i, '').trim();

  const rawDesc = meta('og:description') || meta('description');
  const description = /log\s+into\s+facebook|connect\s+with\s+friends/i.test(rawDesc) ? '' : rawDesc;

  const rawImg = meta('og:image');
  const image = /^https?:\/\//i.test(rawImg) ? rawImg : '';

  let siteName = meta('og:site_name');
  if (!siteName) {
    try {
      siteName = new URL(url).hostname.replace(/^www\./i, '');
    } catch {
      siteName = '';
    }
  }

  return { title, description, image, siteName };
};

const MAX_FETCH_HTML_BYTES = 10 * 1024 * 1024; // 10 MB cap (FB /posts/ SSR HTML exceeds 2 MB)
const MAX_FETCH_REDIRECTS = 5;

const isAuthOrErrorFbUrl = (urlStr) => {
  try {
    const u = new URL(urlStr);
    return /\/(login|checkpoint|recover|cookie|help)\b/i.test(u.pathname);
  } catch {
    return false;
  }
};

const extractCanonicalUrlFromHtml = (html, fallbackUrl) => {
  if (!html) return fallbackUrl;
  const ogMatch =
    html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:url["']/i) ||
    html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ||
    html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i);
  if (!ogMatch) return fallbackUrl;
  const candidate = ogMatch[1].replace(/&amp;/g, '&').trim();
  if (!/^https?:\/\//i.test(candidate)) return fallbackUrl;
  if (isAuthOrErrorFbUrl(candidate)) return fallbackUrl;
  try {
    const parsed = new URL(candidate);
    if (parsed.pathname === '/' || parsed.pathname === '') return fallbackUrl;
    return parsed.toString();
  } catch {
    return fallbackUrl;
  }
};

const readStreamUpTo = (stream, maxBytes) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let truncated = false;
    let settled = false;

    const done = (err) => {
      if (settled) return;
      settled = true;
      if (err) return reject(err);
      resolve({ html: Buffer.concat(chunks).toString('utf8'), truncated });
    };

    stream.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = maxBytes - totalBytes;
      if (remaining <= 0) {
        truncated = true;
        stream.destroy();
        return done();
      }
      if (buf.length > remaining) {
        chunks.push(buf.subarray(0, remaining));
        totalBytes += remaining;
        truncated = true;
        stream.destroy();
        return done();
      }
      chunks.push(buf);
      totalBytes += buf.length;
    });

    stream.on('end', () => done());
    stream.on('close', () => done());
    stream.on('error', (err) => {
      if (truncated || err?.code === 'ERR_STREAM_PREMATURE_CLOSE') return done();
      done(err);
    });
  });

const fetchHtmlWithRedirects = async (rawUrl) => {
  let currentUrl = await urlHelpers.assertSafePublicUrl(rawUrl);
  let lastValidUrl = currentUrl;

  try {
    for (let hop = 0; hop <= MAX_FETCH_REDIRECTS; hop++) {
      const response = await axios.get(currentUrl, {
        timeout: 12000,
        maxRedirects: 0,
        validateStatus: (s) => s >= 200 && s < 400,
        responseType: 'stream',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; ElectionPortalMetadataBot/1.0)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });

      if (response.status >= 300 && response.status < 400 && response.headers?.location) {
        if (response.data && typeof response.data.destroy === 'function') {
          response.data.destroy();
        }
        if (hop === MAX_FETCH_REDIRECTS) {
          throw new Error('Too many redirects while fetching URL.');
        }
        const nextUrl = new URL(response.headers.location, currentUrl).toString();
        currentUrl = await urlHelpers.assertSafePublicUrl(nextUrl);
        if (!isAuthOrErrorFbUrl(currentUrl)) {
          lastValidUrl = currentUrl;
        }
        continue;
      }

      const contentType = String(response.headers?.['content-type'] || '');
      if (contentType && !/text\/html|application\/xhtml|text\/plain/i.test(contentType)) {
        if (response.data && typeof response.data.destroy === 'function') {
          response.data.destroy();
        }
        return { html: '', finalUrl: lastValidUrl, truncated: false, redirectedToAuth: isAuthOrErrorFbUrl(currentUrl) };
      }

      const { html, truncated } = await readStreamUpTo(response.data, MAX_FETCH_HTML_BYTES);
      const redirectedToAuth = isAuthOrErrorFbUrl(currentUrl);
      const canonical = !redirectedToAuth ? extractCanonicalUrlFromHtml(html, lastValidUrl) : lastValidUrl;
      return { html, finalUrl: canonical, truncated, redirectedToAuth };
    }
  } catch (err) {
    err.resolvedUrl = lastValidUrl;
    throw err;
  }

  return { html: '', finalUrl: lastValidUrl, truncated: false, redirectedToAuth: false };
};

// @desc    Best-effort public fetch of post engagement counts (SSRF-safe)
// @route   POST /api/campaigns/fetch-engagement
// @access  Private
exports.fetchPostEngagement = async (req, res) => {
  try {
    const rawUrl = String(req.body.url || '').trim();
    if (!rawUrl) {
      return res.status(400).json({ success: false, message: 'Please enter a post URL first.' });
    }

    const { html, finalUrl, redirectedToAuth } = await fetchHtmlWithRedirects(rawUrl);
    const cleanUrl = urlHelpers.stripTrackingParams(finalUrl);
    const { data, isLoginWall } = extractEngagementFromHtml(html);
    const preview = extractPreviewFromHtml(html, cleanUrl);
    const foundCount = Object.values(data).filter((v) => v !== null).length;
    const hasPreview = Boolean(preview.title || preview.image || preview.description);

    if (redirectedToAuth || isLoginWall || (foundCount === 0 && !hasPreview)) {
      return res.status(200).json({
        success: true,
        blocked: true,
        foundCount: 0,
        url: cleanUrl,
        data,
        preview,
        message: 'Facebook did not expose public engagement counts (login wall). Paste the post engagement HTML or JSON below for instant fill.',
      });
    }

    res.status(200).json({
      success: true,
      blocked: foundCount === 0,
      foundCount,
      url: cleanUrl,
      data,
      preview,
      message: foundCount > 0
        ? `Fetched ${foundCount}/4 engagement metric(s). Review before saving.`
        : 'Preview loaded. Engagement counts were hidden—paste HTML or JSON below to fill counts.',
    });
  } catch (error) {
    if (/not allowed|restricted|valid http/i.test(error.message || '')) {
      return res.status(400).json({ success: false, message: error.message });
    }
    res.status(200).json({
      success: true,
      blocked: true,
      foundCount: 0,
      url: urlHelpers.stripTrackingParams(error.resolvedUrl || req.body.url || ''),
      data: { reactions: null, comments: null, shares: null, views: null },
      message: `Could not auto-fetch counts (${error.message}). Paste the post HTML or JSON below for instant fill.`,
    });
  }
};

const hasAnyMetric = (obj) =>
  Boolean(obj && ['reactions', 'comments', 'shares', 'views'].some((k) => obj[k] !== null && obj[k] !== undefined));

const computeEngagementDelta = (initial, latest) => {
  const diff = (k) => {
    const a = initial?.[k];
    const b = latest?.[k];
    if (a === null || a === undefined || b === null || b === undefined) return null;
    return Number(b) - Number(a);
  };
  return {
    reactions: diff('reactions'),
    comments: diff('comments'),
    shares: diff('shares'),
    views: diff('views'),
  };
};

// @desc    Re-fetch live engagement from saved targetUrl and update latest snapshot (keeps initialEngagement intact)
// @route   POST /api/campaigns/:id/refresh-engagement
// @access  Private (owner or admin)
exports.refreshCampaignEngagement = async (req, res) => {
  try {
    const campaign = await Campaign.findById(req.params.id);
    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Campaign not found' });
    }
    if (req.user.role !== 'admin' && String(campaign.user) !== String(req.user.id)) {
      return res.status(403).json({ success: false, message: 'Not authorized to check this campaign' });
    }

    const rawUrl = String(req.body?.url || campaign.targetUrl || '').trim();
    if (!rawUrl) {
      return res.status(400).json({ success: false, message: 'No post URL saved on this campaign.' });
    }

    const { html, finalUrl, redirectedToAuth } = await fetchHtmlWithRedirects(rawUrl);
    const { data, isLoginWall } = extractEngagementFromHtml(html);
    const foundCount = Object.values(data).filter((v) => v !== null).length;

    if (redirectedToAuth || isLoginWall || foundCount === 0) {
      return res.status(200).json({
        success: true,
        blocked: true,
        foundCount: 0,
        data: campaign,
        delta: computeEngagementDelta(campaign.initialEngagement, campaign.engagement),
        message: 'Could not auto-fetch updated counts from Facebook. You can update them manually.',
      });
    }

    const now = new Date();
    // Preserve original initialEngagement; only set if missing
    if (!hasAnyMetric(campaign.initialEngagement)) {
      campaign.initialEngagement = {
        reactions: data.reactions,
        comments: data.comments,
        shares: data.shares,
        views: data.views,
        recordedAt: now,
      };
    }

    campaign.engagement = {
      reactions: data.reactions !== null ? data.reactions : (campaign.engagement?.reactions ?? null),
      comments: data.comments !== null ? data.comments : (campaign.engagement?.comments ?? null),
      shares: data.shares !== null ? data.shares : (campaign.engagement?.shares ?? null),
      views: data.views !== null ? data.views : (campaign.engagement?.views ?? null),
      updatedAt: now,
    };

    if (!campaign.targetUrl) {
      campaign.targetUrl = urlHelpers.stripTrackingParams(finalUrl);
    }

    await campaign.save();

    res.status(200).json({
      success: true,
      blocked: false,
      foundCount,
      data: campaign,
      delta: computeEngagementDelta(campaign.initialEngagement, campaign.engagement),
      message: `Updated ${foundCount}/4 live count(s). Initial baseline preserved.`,
    });
  } catch (error) {
    if (/not allowed|restricted|valid http/i.test(error.message || '')) {
      return res.status(400).json({ success: false, message: error.message });
    }
    res.status(200).json({
      success: true,
      blocked: true,
      foundCount: 0,
      message: `Could not auto-refresh counts (${error.message}). Try manual update.`,
    });
  }
};

// @desc    Save/update engagement metrics on a campaign
// @route   PUT /api/campaigns/:id/engagement
// @access  Private (owner or admin)
exports.updateCampaignEngagement = async (req, res) => {
  try {
    const campaign = await Campaign.findById(req.params.id);
    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Campaign not found' });
    }
    if (req.user.role !== 'admin' && String(campaign.user) !== String(req.user.id)) {
      return res.status(403).json({ success: false, message: 'Not authorized to update this campaign' });
    }

    const now = new Date();
    const engagement = {
      reactions: parseCountOrNull(req.body.reactions),
      comments: parseCountOrNull(req.body.comments),
      shares: parseCountOrNull(req.body.shares),
      views: parseCountOrNull(req.body.views),
      updatedAt: now,
    };

    const initialOnly = req.body.initialOnly === true;

    if (initialOnly) {
      campaign.initialEngagement = {
        reactions: engagement.reactions,
        comments: engagement.comments,
        shares: engagement.shares,
        views: engagement.views,
        recordedAt: now,
      };
      if (!hasAnyMetric(campaign.engagement)) {
        campaign.engagement = engagement;
      }
    } else {
      // Preserve initial snapshot unless missing or caller explicitly passes updateInitial: true
      if (req.body.updateInitial === true || !hasAnyMetric(campaign.initialEngagement)) {
        campaign.initialEngagement = {
          reactions: engagement.reactions,
          comments: engagement.comments,
          shares: engagement.shares,
          views: engagement.views,
          recordedAt: now,
        };
      }
      campaign.engagement = engagement;
    }

    if (req.body.targetUrl !== undefined && String(req.body.targetUrl).trim() !== '') {
      campaign.targetUrl = urlHelpers.stripTrackingParams(req.body.targetUrl);
    }
    await campaign.save();

    res.status(200).json({
      success: true,
      message: initialOnly
        ? 'Initial baseline updated (After stats unchanged).'
        : req.body.updateInitial
          ? 'Initial baseline & latest stats saved.'
          : 'Updated stats saved (initial baseline preserved).',
      data: campaign,
      delta: computeEngagementDelta(campaign.initialEngagement, campaign.engagement),
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Edit campaign details (name, URL, caption/message, comments, sentiment) as Admin
// @route   PUT /api/campaigns/:id
// @access  Private/Admin
exports.updateCampaignDetailsAdmin = async (req, res) => {
  try {
    const campaign = await Campaign.findById(req.params.id);
    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Campaign not found' });
    }

    if (req.body.campaignName !== undefined) {
      const name = String(req.body.campaignName).trim();
      if (!name) {
        return res.status(400).json({ success: false, message: 'Campaign name cannot be empty.' });
      }
      campaign.campaignName = name;
    }

    if (req.body.targetUrl !== undefined) {
      const raw = String(req.body.targetUrl).trim();
      if (!raw) {
        campaign.targetUrl = '';
      } else {
        const clean = urlHelpers.stripTrackingParams(raw);
        if (!clean) {
          return res.status(400).json({ success: false, message: 'Please enter a valid http(s) URL.' });
        }
        campaign.targetUrl = clean;
      }
    }

    if (req.body.fbPageUrl !== undefined) {
      const raw = String(req.body.fbPageUrl).trim();
      if (!raw) {
        campaign.fbPageUrl = '';
      } else {
        const clean = urlHelpers.stripTrackingParams(raw);
        if (!clean) {
          return res.status(400).json({ success: false, message: 'Please enter a valid http(s) Facebook Page URL.' });
        }
        campaign.fbPageUrl = clean;
      }
    }

    if (req.body.caption !== undefined) {
      campaign.caption = String(req.body.caption).trim();
    }

    if (req.body.messageText !== undefined) {
      campaign.messageText = String(req.body.messageText).trim();
    }

    if (req.body.nature !== undefined) {
      campaign.nature = String(req.body.nature).trim();
    }

    if (req.body.commentsList !== undefined) {
      campaign.commentsList = normalizeCommentsList(req.body.commentsList);
    }

    await campaign.save();

    const populated = await Campaign.findById(campaign._id).populate('user', 'name email');

    res.status(200).json({
      success: true,
      message: 'Campaign details updated.',
      data: populated,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports._engagementTestHelpers = {
  parseCountOrNull,
  normalizeEngagement,
  normalizeCommentsList,
  extractEngagementFromHtml,
  extractPreviewFromHtml,
  extractCanonicalUrlFromHtml,
  readStreamUpTo,
  computeEngagementDelta,
};

// @desc    Get dashboard stats for user
// @route   GET /api/campaigns/user/stats
// @access  Private
exports.getUserStats = async (req, res) => {
  try {
    const query = { user: req.user.id };
    if (req.query.platform) {
      query.platform = req.query.platform;
    }
    const total = await Campaign.countDocuments(query);
    const pending = await Campaign.countDocuments({ ...query, status: 'pending' });
    const running = await Campaign.countDocuments({ ...query, status: 'running' });
    const complete = await Campaign.countDocuments({ ...query, status: 'complete' });

    res.status(200).json({
      success: true,
      data: {
        total,
        pending,
        running,
        complete
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get dashboard stats for admin
// @route   GET /api/campaigns/admin/stats
// @access  Private/Admin
exports.getAdminStats = async (req, res) => {
  try {
    const query = {};
    if (req.query.userId) {
      query.user = req.query.userId;
    }
    if (req.query.platform) {
      query.platform = req.query.platform;
    }
    const totalCampaigns = await Campaign.countDocuments(query);
    const pending = await Campaign.countDocuments({ ...query, status: 'pending' });
    const running = await Campaign.countDocuments({ ...query, status: 'running' });
    const complete = await Campaign.countDocuments({ ...query, status: 'complete' });

    // Also get user count (requires User model)
    const User = require('../models/User');
    const totalUsers = await User.countDocuments({ role: 'user' });

    res.status(200).json({
      success: true,
      data: {
        totalCampaigns,
        totalUsers,
        pending,
        running,
        complete
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
// @desc    Delete a campaign (User)
// @route   DELETE /api/campaigns/:id
// @access  Private
exports.deleteCampaign = async (req, res) => {
  try {
    const campaign = await Campaign.findById(req.params.id);

    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Campaign not found' });
    }

    // Check if user owns the campaign
    if (campaign.user.toString() !== req.user.id && req.user.role !== 'admin') {
      return res.status(401).json({ success: false, message: 'Not authorized to delete this campaign' });
    }

    // Only allow deletion if status is pending (unless admin)
    if (campaign.status !== 'pending' && req.user.role !== 'admin') {
      return res.status(400).json({ success: false, message: 'Only pending campaigns can be deleted' });
    }

    await Campaign.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      data: {}
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
