const xlsx = require('xlsx');
const fs = require('fs');
const path = require('path');
const dns = require('dns').promises;
const net = require('net');
const axios = require('axios');
const CandidatePage = require('../models/CandidatePage');
const User = require('../models/User');
const { sendSubmissionWhatsAppAlert } = require('../utils/whatsappService');

const VALID_PLATFORMS = ['facebook', 'instagram', 'whatsapp', 'other'];
const VALID_STATUSES = ['active', 'paused', 'archived'];

const normalizePlatform = (raw) => {
  const val = String(raw || '').toLowerCase().trim();
  if (!val) return 'facebook';
  if (val.includes('insta') || val === 'ig') return 'instagram';
  if (val.includes('whats') || val === 'wa') return 'whatsapp';
  if (val.includes('face') || val === 'fb') return 'facebook';
  if (VALID_PLATFORMS.includes(val)) return val;
  return 'other';
};

const normalizeStatus = (raw) => {
  const val = String(raw || '').toLowerCase().trim();
  if (VALID_STATUSES.includes(val)) return val;
  if (val === 'inactive' || val === 'disabled' || val === 'hold') return 'paused';
  if (val === 'archive' || val === 'old' || val === 'closed') return 'archived';
  return 'active';
};

const normalizeUrl = (raw) => {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withProto);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.toString();
  } catch {
    return '';
  }
};

const stripTrackingParams = (rawUrl) => {
  const normalized = normalizeUrl(rawUrl);
  if (!normalized) return '';
  try {
    const u = new URL(normalized);
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'mibextid', 'ref', 'refsrc'].forEach((k) => {
      u.searchParams.delete(k);
    });
    return u.toString();
  } catch {
    return normalized;
  }
};

const isPrivateOrReservedIp = (ip) => {
  if (!ip) return true;
  const v = net.isIP(ip);
  if (v === 4) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (v === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80') || lower.startsWith('ff')) return true;
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateOrReservedIp(mapped[1]);
    return false;
  }
  return true;
};

const assertSafePublicUrl = async (rawUrl) => {
  const normalized = normalizeUrl(rawUrl);
  if (!normalized) {
    throw new Error('Please enter a valid http(s) URL.');
  }
  const u = new URL(normalized);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS URLs are allowed.');
  }
  const hostname = u.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Private or local network URLs are not allowed.');
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Private or loopback IP addresses are not allowed.');
    }
    return u.toString();
  }
  const records = await dns.lookup(hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Could not resolve hostname.');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('URL resolves to a private or restricted IP address.');
    }
  }
  return u.toString();
};

const decodeHtmlEntities = (str) => {
  if (!str) return '';
  return String(str)
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
};

const cleanPageTitle = (raw) => {
  if (!raw) return '';
  return decodeHtmlEntities(raw)
    .replace(/\s*\|\s*Facebook\s*$/i, '')
    .replace(/\s*-\s*Home\s*\|\s*Facebook\s*$/i, '')
    .replace(/\s*\(\@[^)]+\)\s*[•·]\s*Instagram.*$/i, '')
    .replace(/\s*•\s*Instagram photos and videos\s*$/i, '')
    .replace(/\s*on Facebook\s*$/i, '')
    .trim();
};

const extractMetaContent = (html, attrValue) => {
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${attrValue}["'][^>]+content=["']([^"']*)["']`, 'i');
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${attrValue}["']`, 'i');
  const m = html.match(re1) || html.match(re2);
  return m ? decodeHtmlEntities(m[1]).trim() : '';
};

const parseMetadataFromHtml = (html, sourceUrl) => {
  const cleanSource = stripTrackingParams(sourceUrl);
  const ogTitle = extractMetaContent(html, 'og:title');
  const ogDesc = extractMetaContent(html, 'og:description');
  const ogUrl = extractMetaContent(html, 'og:url');
  const metaDesc = extractMetaContent(html, 'description');
  const titleTagMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const titleTag = titleTagMatch ? titleTagMatch[1].trim() : '';

  let pageName = cleanPageTitle(ogTitle) || cleanPageTitle(titleTag);
  if (/^(log\s*in|facebook|sign\s*up|error|you must log in)/i.test(pageName)) {
    pageName = '';
  }

  let followers = '';
  let followerCount = 0;
  let following = '';
  let followingCount = 0;
  let followersUrl = '';
  let email = '';
  let category = '';
  let description = '';

  const followersLinkMatch = html.match(/href=["'](https?:\/\/[^"']*\/followers\/?[^"']*)["'][^>]*>([\s\S]*?)<\/a>/i);
  if (followersLinkMatch) {
    followersUrl = stripTrackingParams(decodeHtmlEntities(followersLinkMatch[1]));
    const fText = decodeHtmlEntities(followersLinkMatch[2].replace(/<[^>]+>/g, ' ')).trim();
    const fNumMatch = fText.match(/([\d.,]+\s*[kmb]?)/i);
    if (fNumMatch) {
      followers = fNumMatch[1].trim();
      followerCount = parseFollowerCount(null, followers);
    }
  }

  const followingLinkMatch = html.match(/href=["'](https?:\/\/[^"']*\/following\/?[^"']*)["'][^>]*>([\s\S]*?)<\/a>/i);
  if (followingLinkMatch) {
    const fgText = decodeHtmlEntities(followingLinkMatch[2].replace(/<[^>]+>/g, ' ')).trim();
    const fgNumMatch = fgText.match(/([\d.,]+\s*[kmb]?)/i);
    if (fgNumMatch) {
      following = fgNumMatch[1].trim();
      followingCount = parseFollowerCount(null, following);
    }
  }

  if (!followers) {
    const fbDescFollowers = (ogDesc || metaDesc || html).match(/([\d.,]+\s*[kmb]?)\s*(?:followers|likes|talking about this)/i);
    if (fbDescFollowers) {
      followers = fbDescFollowers[1].trim();
      followerCount = parseFollowerCount(null, followers);
    }
  }

  const mailtoMatch = html.match(/href=["']mailto:([^"'?]+)["']/i);
  if (mailtoMatch) {
    email = decodeHtmlEntities(mailtoMatch[1]).trim();
  }

  const categoryMatch = html.match(/aria-label=["']([^"']+),\s*category["']/i);
  if (categoryMatch) {
    category = decodeHtmlEntities(categoryMatch[1]).trim();
  }

  if (ogDesc && !/log\s+into\s+facebook|connect\s+with\s+friends/i.test(ogDesc)) {
    description = ogDesc.trim();
  } else if (metaDesc && !/log\s+into\s+facebook|connect\s+with\s+friends/i.test(metaDesc)) {
    description = metaDesc.trim();
  }

  const pageUrl = stripTrackingParams(
    ogUrl || (followersUrl ? followersUrl.replace(/\/followers\/?$/i, '/') : cleanSource)
  );
  const platform = normalizePlatform(
    pageUrl.includes('instagram.com') ? 'instagram'
      : (pageUrl.includes('whatsapp.com') || pageUrl.includes('wa.me')) ? 'whatsapp'
        : pageUrl.includes('facebook.com') ? 'facebook' : ''
  );

  const lowerHtml = html.toLowerCase();
  const isLoginWall =
    (/login_form|checkpoint|you must log in|log into facebook/i.test(lowerHtml) && !pageName && !followers);

  return {
    data: {
      pageName,
      pageUrl,
      platform,
      followers,
      followerCount,
      following,
      followingCount,
      followersUrl,
      category,
      email,
      description,
    },
    isLoginWall,
  };
};

const parseFollowerCount = (rawCount, rawLabel) => {
  if (rawCount !== undefined && rawCount !== null && String(rawCount).trim() !== '') {
    const cleaned = String(rawCount).replace(/,/g, '').trim();
    const num = Number(cleaned);
    if (Number.isFinite(num) && num >= 0) return Math.round(num);
  }
  if (!rawLabel) return 0;
  const text = String(rawLabel).replace(/,/g, '').trim();
  const match = text.match(/([\d.]+)\s*([kmb])?/i);
  if (!match) return 0;
  let value = parseFloat(match[1]);
  if (!Number.isFinite(value) || value < 0) return 0;
  const suffix = (match[2] || '').toLowerCase();
  if (suffix === 'k') value *= 1000;
  else if (suffix === 'm') value *= 1000000;
  else if (suffix === 'b') value *= 1000000000;
  return Math.round(value);
};

const formatCompactFollowers = (num) => {
  if (!num || num <= 0) return '';
  if (num >= 1000000) return `${(num / 1000000).toFixed(1).replace(/\.0$/, '')}M followers`;
  if (num >= 1000) return `${(num / 1000).toFixed(1).replace(/\.0$/, '')}K followers`;
  return `${num.toLocaleString('en-IN')} followers`;
};

const parseBool = (raw) => {
  if (typeof raw === 'boolean') return raw;
  const val = String(raw || '').toLowerCase().trim();
  return ['true', '1', 'yes', 'y', 'main', 'primary', 'main page', 'verified'].includes(val);
};

const normHeader = (h) => (h || '').toString().toLowerCase().trim().replace(/[\s_-]+/g, '');

const buildSummary = (pages) => {
  const mainPages = pages.filter((p) => p.isMain);
  const additionalPages = pages.filter((p) => !p.isMain);
  const activeCount = pages.filter((p) => p.status === 'active').length;
  const totalFollowers = pages.reduce((sum, p) => sum + (Number(p.followerCount) || 0), 0);
  const byPlatform = { facebook: 0, instagram: 0, whatsapp: 0, other: 0 };
  for (const p of pages) {
    byPlatform[p.platform] = (byPlatform[p.platform] || 0) + 1;
  }
  return {
    total: pages.length,
    mainCount: mainPages.length,
    additionalCount: additionalPages.length,
    activeCount,
    totalFollowers,
    byPlatform,
  };
};

// @desc    Get candidate pages (Main + Additional)
// @route   GET /api/candidate-pages
// @access  Private
exports.getCandidatePages = async (req, res) => {
  try {
    const query = {};
    if (req.user.role === 'admin') {
      if (req.query.userId) query.owner = req.query.userId;
    } else {
      query.owner = req.user.id;
    }

    if (req.query.platform && req.query.platform !== 'all') {
      query.platform = normalizePlatform(req.query.platform);
    }
    if (req.query.status && req.query.status !== 'all') {
      query.status = normalizeStatus(req.query.status);
    }
    if (req.query.isMain === 'true') query.isMain = true;
    if (req.query.isMain === 'false') query.isMain = false;

    const pages = await CandidatePage.find(query)
      .populate('owner', 'name email role')
      .populate('uploadedBy', 'name email')
      .sort({ isMain: -1, followerCount: -1, createdAt: -1 });

    const mainPages = pages.filter((p) => p.isMain);
    const additionalPages = pages.filter((p) => !p.isMain);

    res.status(200).json({
      success: true,
      count: pages.length,
      data: pages,
      mainPage: mainPages[0] || null,
      mainPages,
      additionalPages,
      summary: buildSummary(pages),
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Create a candidate page (Main or Additional)
// @route   POST /api/candidate-pages
// @access  Private (Admin full control; User can create own Additional pages)
exports.createCandidatePage = async (req, res) => {
  try {
    const isAdmin = req.user.role === 'admin';
    const owner = isAdmin && req.body.owner ? req.body.owner : req.user.id;

    if (isAdmin && req.body.owner) {
      const ownerDoc = await User.findById(req.body.owner).select('_id').lean();
      if (!ownerDoc) {
        return res.status(404).json({ success: false, message: 'Assigned operator account not found' });
      }
    }

    const pageName = String(req.body.pageName || '').trim();
    const pageUrl = normalizeUrl(req.body.pageUrl);
    if (!pageName || !pageUrl) {
      return res.status(400).json({ success: false, message: 'Both Page Name and Page URL are required' });
    }

    const platform = normalizePlatform(req.body.platform);
    const isMain = isAdmin ? Boolean(req.body.isMain) : false;
    const verified = isAdmin ? Boolean(req.body.verified) : false;
    const rawFollowers = String(req.body.followers || '').trim();
    const followerCount = parseFollowerCount(req.body.followerCount, rawFollowers);
    const followers = rawFollowers || formatCompactFollowers(followerCount);
    const rawFollowing = String(req.body.following || '').trim();
    const followingCount = parseFollowerCount(req.body.followingCount, rawFollowing);
    const following = rawFollowing || (followingCount > 0 ? String(followingCount) : '');

    // Enforce 1 Main Page per (owner, platform)
    if (isMain) {
      await CandidatePage.updateMany(
        { owner, platform, isMain: true },
        { $set: { isMain: false } }
      );
    }

    const now = new Date();
    const created = await CandidatePage.create({
      owner,
      isMain,
      platform,
      pageName,
      pageUrl: stripTrackingParams(pageUrl),
      pageType: String(req.body.pageType || 'Official').trim() || 'Official',
      followers,
      followerCount,
      initialFollowerCount: followerCount,
      initialFollowersAt: now,
      followersUpdatedAt: now,
      following,
      followingCount,
      category: String(req.body.category || '').trim(),
      email: String(req.body.email || '').trim(),
      followersUrl: stripTrackingParams(req.body.followersUrl || ''),
      description: String(req.body.description || '').trim(),
      status: normalizeStatus(req.body.status),
      verified,
      notes: String(req.body.notes || '').trim(),
      uploadedBy: req.user.id,
    });

    const populated = await CandidatePage.findById(created._id)
      .populate('owner', 'name email role')
      .populate('uploadedBy', 'name email');

    res.status(201).json({
      success: true,
      message: isMain ? 'Main candidate page saved.' : 'Additional page added.',
      data: populated,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Update a candidate page
// @route   PUT /api/candidate-pages/:id
// @access  Private (Admin any; User own Additional pages only)
exports.updateCandidatePage = async (req, res) => {
  try {
    const page = await CandidatePage.findById(req.params.id);
    if (!page) {
      return res.status(404).json({ success: false, message: 'Candidate page not found' });
    }

    const isAdmin = req.user.role === 'admin';
    if (!isAdmin) {
      if (String(page.owner) !== String(req.user.id)) {
        return res.status(403).json({ success: false, message: 'Not authorized to edit this page' });
      }
      if (page.isMain) {
        return res.status(403).json({ success: false, message: 'Only admin can edit the Main Candidate Page' });
      }
    }

    const nextPlatform = req.body.platform !== undefined ? normalizePlatform(req.body.platform) : page.platform;
    const nextOwner = isAdmin && req.body.owner ? req.body.owner : page.owner;
    const nextIsMain = isAdmin && req.body.isMain !== undefined ? Boolean(req.body.isMain) : page.isMain;

    if (req.body.pageName !== undefined) {
      const name = String(req.body.pageName).trim();
      if (!name) return res.status(400).json({ success: false, message: 'Page Name cannot be empty' });
      page.pageName = name;
    }
    if (req.body.pageUrl !== undefined) {
      const url = normalizeUrl(req.body.pageUrl);
      if (!url) return res.status(400).json({ success: false, message: 'Page URL cannot be empty' });
      page.pageUrl = url;
    }
    if (req.body.pageType !== undefined) {
      page.pageType = String(req.body.pageType).trim() || 'Official';
    }
    const now = new Date();
    const hasExplicitInitial =
      isAdmin &&
      req.body.initialFollowerCount !== undefined &&
      req.body.initialFollowerCount !== null &&
      req.body.initialFollowerCount !== '';

    if (hasExplicitInitial) {
      const initVal = parseFollowerCount(req.body.initialFollowerCount, String(req.body.initialFollowerCount));
      page.initialFollowerCount = initVal;
      page.initialFollowersAt = now;
    }

    if (req.body.followersInitialOnly === true && hasExplicitInitial) {
      // Initial-only edit: keep current followerCount untouched
    } else if (req.body.followers !== undefined || req.body.followerCount !== undefined) {
      // Preserve prior followerCount as Initial baseline if not yet stored
      if (page.initialFollowerCount === null || page.initialFollowerCount === undefined) {
        page.initialFollowerCount = Number(page.followerCount) || 0;
        page.initialFollowersAt = page.createdAt || now;
      }
      const rawLabel = req.body.followers !== undefined ? String(req.body.followers).trim() : '';
      const count = parseFollowerCount(req.body.followerCount, rawLabel);
      page.followerCount = count;
      page.followers = rawLabel || formatCompactFollowers(count);
      page.followersUpdatedAt = now;
    }
    if (req.body.following !== undefined || req.body.followingCount !== undefined) {
      const rawFg = req.body.following !== undefined ? String(req.body.following).trim() : page.following;
      const fgCount = parseFollowerCount(req.body.followingCount, rawFg);
      page.followingCount = fgCount;
      page.following = rawFg || (fgCount > 0 ? String(fgCount) : '');
    }
    if (req.body.category !== undefined) {
      page.category = String(req.body.category).trim();
    }
    if (req.body.email !== undefined) {
      page.email = String(req.body.email).trim();
    }
    if (req.body.followersUrl !== undefined) {
      page.followersUrl = stripTrackingParams(req.body.followersUrl || '');
    }
    if (req.body.description !== undefined) {
      page.description = String(req.body.description).trim();
    }
    if (req.body.status !== undefined) {
      page.status = normalizeStatus(req.body.status);
    }
    if (req.body.notes !== undefined) {
      page.notes = String(req.body.notes).trim();
    }
    if (isAdmin && req.body.verified !== undefined) {
      page.verified = Boolean(req.body.verified);
    }

    page.platform = nextPlatform;
    page.owner = nextOwner;
    page.isMain = nextIsMain;

    if (nextIsMain) {
      await CandidatePage.updateMany(
        { owner: nextOwner, platform: nextPlatform, isMain: true, _id: { $ne: page._id } },
        { $set: { isMain: false } }
      );
    }

    await page.save();

    const populated = await CandidatePage.findById(page._id)
      .populate('owner', 'name email role')
      .populate('uploadedBy', 'name email');

    res.status(200).json({
      success: true,
      message: 'Page updated successfully.',
      data: populated,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Promote a page to Main Candidate Page for its (owner, platform)
// @route   PUT /api/candidate-pages/:id/set-main
// @access  Private/Admin
exports.setMainCandidatePage = async (req, res) => {
  try {
    const page = await CandidatePage.findById(req.params.id);
    if (!page) {
      return res.status(404).json({ success: false, message: 'Candidate page not found' });
    }

    await CandidatePage.updateMany(
      { owner: page.owner, platform: page.platform, isMain: true, _id: { $ne: page._id } },
      { $set: { isMain: false } }
    );

    page.isMain = true;
    await page.save();

    const populated = await CandidatePage.findById(page._id)
      .populate('owner', 'name email role')
      .populate('uploadedBy', 'name email');

    res.status(200).json({
      success: true,
      message: `"${page.pageName}" is now set as the Main ${page.platform} page.`,
      data: populated,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Delete a single candidate page
// @route   DELETE /api/candidate-pages/:id
// @access  Private (Admin any; User own Additional pages only)
exports.deleteCandidatePage = async (req, res) => {
  try {
    const page = await CandidatePage.findById(req.params.id);
    if (!page) {
      return res.status(404).json({ success: false, message: 'Candidate page not found' });
    }

    const isAdmin = req.user.role === 'admin';
    if (!isAdmin) {
      if (String(page.owner) !== String(req.user.id)) {
        return res.status(403).json({ success: false, message: 'Not authorized to delete this page' });
      }
      if (page.isMain) {
        return res.status(403).json({ success: false, message: 'Only admin can delete the Main Candidate Page' });
      }
    }

    await CandidatePage.findByIdAndDelete(req.params.id);
    res.status(200).json({ success: true, message: 'Page deleted successfully.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Clear candidate pages (filtered by owner if userId passed)
// @route   DELETE /api/candidate-pages
// @access  Private/Admin
exports.clearCandidatePages = async (req, res) => {
  try {
    const filter = {};
    if (req.query.userId) filter.owner = req.query.userId;
    if (req.query.platform && req.query.platform !== 'all') {
      filter.platform = normalizePlatform(req.query.platform);
    }
    const result = await CandidatePage.deleteMany(filter);
    res.status(200).json({
      success: true,
      message: `Cleared ${result.deletedCount} candidate page(s).`,
      deletedCount: result.deletedCount,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Bulk upload candidate pages from Excel/CSV/TSV
// @route   POST /api/candidate-pages/upload
// @access  Private/Admin
exports.uploadCandidatePagesFile = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Please upload an Excel, CSV, or TSV file' });
    }

    const owner = req.body.owner || req.body.userId || req.query.userId || req.user.id;
    const defaultPlatform = normalizePlatform(req.body.platform || 'facebook');
    const filePath = req.file.path;
    const ext = path.extname(req.file.originalname || filePath).toLowerCase();

    let workbook;
    if (ext === '.csv' || ext === '.tsv') {
      const content = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      workbook = xlsx.read(content, {
        type: 'string',
        raw: true,
        FS: ext === '.tsv' ? '\t' : undefined,
      });
    } else {
      workbook = xlsx.readFile(filePath);
    }

    const sheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[sheetName];
    const jsonData = xlsx.utils.sheet_to_json(worksheet, { header: 1, defval: '' });

    if (jsonData.length < 2) {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return res.status(400).json({ success: false, message: 'Uploaded file has no data rows' });
    }

    const headers = (jsonData[0] || []).map(normHeader);
    let nameIdx = -1;
    let urlIdx = -1;
    let platformIdx = -1;
    let isMainIdx = -1;
    let typeIdx = -1;
    let followerCountIdx = -1;
    let followersIdx = -1;
    let followingIdx = -1;
    let categoryIdx = -1;
    let emailIdx = -1;
    let followersUrlIdx = -1;
    let descriptionIdx = -1;
    let statusIdx = -1;
    let verifiedIdx = -1;
    let notesIdx = -1;

    for (let i = 0; i < headers.length; i++) {
      const h = headers[i];
      if (!h) continue;
      if (nameIdx === -1 && (h === 'pagename' || h === 'name' || h === 'title' || h === 'candidatepage')) nameIdx = i;
      else if (followersUrlIdx === -1 && (h === 'followersurl' || h === 'followerslist' || h === 'followerslink')) followersUrlIdx = i;
      else if (urlIdx === -1 && (h === 'pageurl' || h === 'pagelink' || h === 'facebookpage' || h === 'url' || h === 'link' || h.includes('url') || h.includes('link'))) urlIdx = i;
      else if (platformIdx === -1 && (h === 'platform' || h === 'channel' || h === 'network')) platformIdx = i;
      else if (isMainIdx === -1 && (h === 'ismain' || h === 'main' || h === 'role' || h === 'primary' || h === 'isprimary')) isMainIdx = i;
      else if (categoryIdx === -1 && h === 'category') categoryIdx = i;
      else if (typeIdx === -1 && (h === 'pagetype' || h === 'type' || h === 'tag')) typeIdx = i;
      else if (followerCountIdx === -1 && (h === 'followercount' || h === 'followerscount' || h === 'likescount')) followerCountIdx = i;
      else if (followersIdx === -1 && (h === 'followers' || h === 'follower' || h === 'likes' || h === 'members')) followersIdx = i;
      else if (followingIdx === -1 && (h === 'following' || h === 'followingcount')) followingIdx = i;
      else if (emailIdx === -1 && (h === 'email' || h === 'contactemail')) emailIdx = i;
      else if (descriptionIdx === -1 && (h === 'description' || h === 'pagedescription' || h === 'bio' || h === 'about')) descriptionIdx = i;
      else if (statusIdx === -1 && h === 'status') statusIdx = i;
      else if (verifiedIdx === -1 && (h === 'verified' || h === 'isverified')) verifiedIdx = i;
      else if (notesIdx === -1 && (h === 'notes' || h === 'note' || h === 'desc')) notesIdx = i;
    }

    if (nameIdx === -1) nameIdx = 0;
    if (urlIdx === -1 && headers.length > 1) urlIdx = 1;

    const getCell = (row, idx) => (idx !== -1 && row[idx] !== undefined && row[idx] !== null ? String(row[idx]).trim() : '');
    const seenMainPlatforms = new Set();
    const records = [];

    for (let r = 1; r < jsonData.length; r++) {
      const row = jsonData[r];
      if (!row || row.length === 0) continue;

      const pageName = getCell(row, nameIdx);
      const rawUrl = getCell(row, urlIdx);
      if (!pageName && !rawUrl) continue;
      if (!rawUrl || /\s/.test(rawUrl) || !rawUrl.includes('.')) continue;

      const platform = platformIdx !== -1 ? normalizePlatform(getCell(row, platformIdx)) : defaultPlatform;
      let isMain = isMainIdx !== -1 ? parseBool(getCell(row, isMainIdx)) : false;

      // Ensure at most 1 Main row per platform in the uploaded batch (last wins or first wins -> first wins)
      if (isMain) {
        if (seenMainPlatforms.has(platform)) {
          isMain = false;
        } else {
          seenMainPlatforms.add(platform);
        }
      }

      const rawFollowers = getCell(row, followersIdx);
      const rawFollowerCount = getCell(row, followerCountIdx);
      const followerCount = parseFollowerCount(rawFollowerCount, rawFollowers);
      const followers = rawFollowers || formatCompactFollowers(followerCount);
      const rawFollowing = getCell(row, followingIdx);
      const followingCount = parseFollowerCount(null, rawFollowing);

      records.push({
        owner,
        isMain,
        platform,
        pageName: pageName || rawUrl,
        pageUrl: stripTrackingParams(rawUrl),
        pageType: (typeIdx !== -1 && getCell(row, typeIdx)) || (isMain ? 'Official' : 'Support'),
        followers,
        followerCount,
        following: rawFollowing,
        followingCount,
        category: getCell(row, categoryIdx),
        email: getCell(row, emailIdx),
        followersUrl: stripTrackingParams(getCell(row, followersUrlIdx)),
        description: getCell(row, descriptionIdx),
        status: statusIdx !== -1 ? normalizeStatus(getCell(row, statusIdx)) : 'active',
        verified: verifiedIdx !== -1 ? parseBool(getCell(row, verifiedIdx)) : false,
        notes: getCell(row, notesIdx),
        uploadedBy: req.user.id,
      });
    }

    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

    if (records.length === 0) {
      return res.status(400).json({ success: false, message: 'No valid page records found in uploaded file' });
    }

    // Demote existing main pages for platforms that receive a new main page
    for (const plat of seenMainPlatforms) {
      await CandidatePage.updateMany(
        { owner, platform: plat, isMain: true },
        { $set: { isMain: false } }
      );
    }

    const inserted = await CandidatePage.insertMany(records);

    sendSubmissionWhatsAppAlert({
      targetUserId: owner,
      title: 'Candidate Pages Imported',
      user: req.user,
      fileName: req.file.originalname,
      details: {
        Pages: inserted.length,
        MainPages: seenMainPlatforms.size,
      },
    }).catch((err) => console.error('Delayed WhatsApp alert error:', err));

    res.status(201).json({
      success: true,
      message: `Imported ${inserted.length} candidate page(s).`,
      count: inserted.length,
      data: inserted,
    });
  } catch (error) {
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Best-effort public metadata fetch from a Page URL (SSRF-safe)
// @route   POST /api/candidate-pages/fetch-metadata
// @access  Private/Admin
const META_FIELD_KEYS = ['pageName', 'followers', 'following', 'category', 'email', 'followersUrl', 'description'];

const delayMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const mergePageMetadata = (prev, next) => {
  const merged = { ...prev };
  Object.keys(next || {}).forEach((k) => {
    const val = next[k];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      if (!merged[k] || String(merged[k]).trim() === '' || k === 'followers' || k === 'followerCount') {
        merged[k] = val;
      }
    }
  });
  return merged;
};

const fetchSinglePageHtml = async (rawUrl) => {
  let currentUrl = await assertSafePublicUrl(rawUrl);
  let response = null;

  for (let hop = 0; hop <= 4; hop++) {
    response = await axios.get(currentUrl, {
      timeout: 12000,
      maxRedirects: 0,
      maxContentLength: 10 * 1024 * 1024,
      validateStatus: (s) => s >= 200 && s < 400,
      responseType: 'text',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; ElectionPortalMetadataBot/1.0)',
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (response.status >= 300 && response.status < 400 && response.headers?.location) {
      if (hop === 4) {
        throw new Error('Too many redirects while fetching URL.');
      }
      const nextResolved = new URL(response.headers.location, currentUrl).toString();
      currentUrl = await assertSafePublicUrl(nextResolved);
      continue;
    }
    break;
  }

  return { html: typeof response?.data === 'string' ? response.data : '', finalUrl: currentUrl };
};

const fetchPageMetadataWithRetry = async (rawUrl, { maxAttempts = 2, retryDelayMs = 600, requireFollowers = false, fetcher = fetchSinglePageHtml } = {}) => {
  let targetUrl = rawUrl;
  let mergedData = {};
  let isLoginWall = false;
  let lastError = null;
  let attempts = 0;

  for (let i = 1; i <= maxAttempts; i++) {
    attempts = i;
    try {
      const { html, finalUrl } = await fetcher(targetUrl);
      if (finalUrl) targetUrl = finalUrl;
      const parsed = parseMetadataFromHtml(html, finalUrl || targetUrl);
      mergedData = mergePageMetadata(mergedData, parsed.data);
      isLoginWall = Boolean(parsed.isLoginWall);
      lastError = null;

      const detectedKeys = META_FIELD_KEYS.filter((k) => Boolean(mergedData[k]));
      const hasFollowers = Boolean(mergedData.followers && parseFollowerCount(mergedData.followerCount, mergedData.followers) > 0);

      if (requireFollowers ? hasFollowers : (detectedKeys.length >= 5 && hasFollowers)) {
        break;
      }
    } catch (err) {
      if (/not allowed|restricted|valid http/i.test(err.message || '')) {
        throw err;
      }
      lastError = err;
    }

    if (i < maxAttempts && retryDelayMs > 0) {
      await delayMs(retryDelayMs);
    }
  }

  const detectedKeys = META_FIELD_KEYS.filter((k) => Boolean(mergedData[k]));
  return {
    attempts,
    finalUrl: targetUrl,
    data: mergedData,
    detectedKeys,
    isLoginWall: detectedKeys.length === 0 && isLoginWall,
    lastError,
  };
};

// @desc    Best-effort public metadata fetch from a Page URL (SSRF-safe, auto-retries 2 times)
// @route   POST /api/candidate-pages/fetch-metadata
// @access  Private/Admin
exports.fetchPageMetadata = async (req, res) => {
  try {
    const rawUrl = String(req.body.url || '').trim();
    if (!rawUrl) {
      return res.status(400).json({ success: false, message: 'Please provide a URL to fetch.' });
    }

    const { attempts, data, detectedKeys, isLoginWall, lastError } = await fetchPageMetadataWithRetry(rawUrl, {
      maxAttempts: 2,
      retryDelayMs: 600,
    });
    const attemptTag = attempts > 1 ? ` (checked ${attempts} times)` : '';

    if (detectedKeys.length === 0 && lastError) {
      return res.status(200).json({
        success: true,
        partial: true,
        blocked: true,
        attempts,
        foundCount: 0,
        data: { pageUrl: stripTrackingParams(rawUrl) },
        message: `Could not auto-fetch public details (${lastError.message})${attemptTag}. Use "Paste Page HTML / Text" below for instant auto-fill.`,
      });
    }

    if (isLoginWall || detectedKeys.length === 0) {
      return res.status(200).json({
        success: true,
        partial: true,
        blocked: true,
        attempts,
        foundCount: detectedKeys.length,
        data,
        message: `Facebook/site did not expose public page details (login wall or restricted preview)${attemptTag}. Use "Paste Page HTML / Text" below for instant full auto-fill.`,
      });
    }

    const partial = detectedKeys.length < 5;
    res.status(200).json({
      success: true,
      partial,
      blocked: false,
      attempts,
      foundCount: detectedKeys.length,
      data,
      message: partial
        ? `Fetched ${detectedKeys.length} public field(s)${attemptTag}. For missing fields (like email/category/followers), use "Paste Page HTML / Text".`
        : `Auto-fetched ${detectedKeys.length} fields successfully${attemptTag}. Review before saving.`,
    });
  } catch (error) {
    const status = /not allowed|restricted|valid http/i.test(error.message || '') ? 400 : 200;
    if (status === 400) {
      return res.status(400).json({ success: false, message: error.message });
    }
    res.status(200).json({
      success: true,
      partial: true,
      blocked: true,
      foundCount: 0,
      data: { pageUrl: stripTrackingParams(req.body.url || '') },
      message: `Could not auto-fetch public details (${error.message}). Use "Paste Page HTML / Text" below for instant auto-fill.`,
    });
  }
};

// @desc    Re-fetch live follower count for a CandidatePage (keeps initialFollowerCount intact, auto-retries 2 times)
// @route   POST /api/candidate-pages/:id/refresh-followers
// @access  Private/Admin
exports.refreshCandidatePageFollowers = async (req, res) => {
  try {
    const page = await CandidatePage.findById(req.params.id);
    if (!page) {
      return res.status(404).json({ success: false, message: 'Candidate page not found' });
    }
    if (!page.pageUrl) {
      return res.status(400).json({ success: false, message: 'No page URL saved for this page.' });
    }

    const { attempts, data, isLoginWall } = await fetchPageMetadataWithRetry(page.pageUrl, {
      maxAttempts: 2,
      retryDelayMs: 600,
      requireFollowers: true,
    });
    const attemptTag = attempts > 1 ? ` (checked ${attempts} times)` : '';
    const parsedCount = data?.followers ? parseFollowerCount(data.followerCount, data.followers) : 0;

    if (isLoginWall || !data?.followers || parsedCount <= 0) {
      return res.status(200).json({
        success: true,
        blocked: true,
        attempts,
        data: page,
        message: `Could not auto-fetch updated follower count${attemptTag}. Edit manually.`,
      });
    }

    const now = new Date();
    if (page.initialFollowerCount === null || page.initialFollowerCount === undefined) {
      page.initialFollowerCount = Number(page.followerCount) || 0;
      page.initialFollowersAt = page.createdAt || now;
    }
    page.followerCount = parsedCount;
    page.followers = formatCompactFollowers(parsedCount);
    page.followersUpdatedAt = now;
    await page.save();

    const populated = await CandidatePage.findById(page._id)
      .populate('owner', 'name email role')
      .populate('uploadedBy', 'name email');

    const initVal = Number(populated.initialFollowerCount) || 0;
    res.status(200).json({
      success: true,
      blocked: false,
      attempts,
      data: populated,
      growth: Number(populated.followerCount) - initVal,
      message: `Updated followers to ${parsedCount.toLocaleString('en-IN')}${attemptTag} (Initial preserved: ${initVal.toLocaleString('en-IN')}).`,
    });
  } catch (error) {
    if (/not allowed|restricted|valid http/i.test(error.message || '')) {
      return res.status(400).json({ success: false, message: error.message });
    }
    res.status(200).json({
      success: true,
      blocked: true,
      message: `Could not auto-refresh followers (${error.message}). Edit manually.`,
    });
  }
};

exports._testHelpers = {
  isPrivateOrReservedIp,
  assertSafePublicUrl,
  parseMetadataFromHtml,
  fetchPageMetadataWithRetry,
  stripTrackingParams,
};
