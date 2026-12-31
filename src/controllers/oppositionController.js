const OppositionParty = require('../models/OppositionParty');
const OppositionEntry = require('../models/OppositionEntry');
const User = require('../models/User');
const { _engagementTestHelpers } = require('./campaignController');
const { _testHelpers: pageMetaHelpers } = require('./candidatePageController');

const {
  parseCountOrNull,
  shortenFbUrl,
  fetchEngagementWithRetry,
  computeEngagementDelta,
} = _engagementTestHelpers;

const {
  fetchPageMetadataWithRetry,
  stripTrackingParams,
} = pageMetaHelpers;

const DEFAULT_PARTIES = [
  { name: 'BJP', fullName: 'Bharatiya Janata Party', shortCode: 'BJP', color: '#f97316', isDefault: true, sortOrder: 1 },
  { name: 'AAP', fullName: 'Aam Aadmi Party', shortCode: 'AAP', color: '#0284c7', isDefault: true, sortOrder: 2 },
  { name: 'Congress', fullName: 'Indian National Congress', shortCode: 'INC', color: '#16a34a', isDefault: true, sortOrder: 3 },
  { name: 'Waris Punjab De', fullName: 'Waris Punjab De', shortCode: 'WPD', color: '#d97706', isDefault: true, sortOrder: 4 },
  { name: 'SAD', fullName: 'Shiromani Akali Dal', shortCode: 'SAD', color: '#4f46e5', isDefault: true, sortOrder: 5 },
  { name: 'BSP', fullName: 'Bahujan Samaj Party', shortCode: 'BSP', color: '#2563eb', isDefault: true, sortOrder: 6 },
  { name: 'Independent', fullName: 'Independent / Local', shortCode: 'IND', color: '#64748b', isDefault: true, sortOrder: 7 },
  { name: 'Other', fullName: 'Other Party', shortCode: 'OTH', color: '#475569', isDefault: true, sortOrder: 8 },
];

const PARTY_ALIASES = {
  'app': 'AAP',
  'aap': 'AAP',
  'aam aadmi party': 'AAP',
  'bjp': 'BJP',
  'bhartiya janta party': 'BJP',
  'bharatiya janata party': 'BJP',
  'inc': 'Congress',
  'congress': 'Congress',
  'indian national congress': 'Congress',
  'varis punjab': 'Waris Punjab De',
  'varis punjab de': 'Waris Punjab De',
  'waris punjab': 'Waris Punjab De',
  'wpd': 'Waris Punjab De',
  'sad': 'SAD',
  'akali dal': 'SAD',
  'shiromani akali dal': 'SAD',
  'bsp': 'BSP',
  'independent': 'Independent',
  'ind': 'Independent',
  'other': 'Other',
};

const VALID_PLATFORMS = ['facebook', 'instagram', 'whatsapp', 'youtube', 'other'];
const VALID_ENTRY_TYPES = ['post', 'page'];
const VALID_STANCES = ['neutral', 'attack', 'promotion', 'rumor', 'issue'];
const VALID_STATUSES = ['active', 'monitoring', 'responded', 'archived'];
const HEX_COLOR_RE = /^#[0-9a-f]{3,8}$/i;

const escapeRegex = (str) => String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const normalizePlatform = (raw) => {
  const val = String(raw || '').toLowerCase().trim();
  if (!val) return 'facebook';
  if (val.includes('insta') || val === 'ig') return 'instagram';
  if (val.includes('whats') || val === 'wa') return 'whatsapp';
  if (val.includes('you') || val === 'yt') return 'youtube';
  if (val.includes('face') || val === 'fb') return 'facebook';
  if (VALID_PLATFORMS.includes(val)) return val;
  return 'other';
};

const normalizeEntryType = (raw) => {
  const val = String(raw || '').toLowerCase().trim();
  if (val === 'post' || val === 'reel' || val === 'video') return 'post';
  return 'page';
};

const normalizeStance = (raw) => {
  const val = String(raw || '').toLowerCase().trim();
  return VALID_STANCES.includes(val) ? val : 'neutral';
};

const normalizeStatus = (raw) => {
  const val = String(raw || '').toLowerCase().trim();
  return VALID_STATUSES.includes(val) ? val : 'active';
};

const normalizeColor = (raw, fallback = '#64748b') => {
  const trimmed = String(raw || '').trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : fallback;
};

const normalizeOppositionUrl = (rawUrl, entryType = 'post') => {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withProto);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  } catch {
    return '';
  }
  const clean = entryType === 'post' ? shortenFbUrl(withProto) : stripTrackingParams(withProto);
  return clean || withProto;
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
  const n = Number(num) || 0;
  if (n <= 0) return '';
  if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, '')}M followers`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K followers`;
  return `${n.toLocaleString('en-IN')} followers`;
};

const hasAnyMetric = (obj) => {
  if (!obj) return false;
  return ['reactions', 'comments', 'shares', 'views'].some(
    (k) => obj[k] !== null && obj[k] !== undefined
  );
};

const parseDateBound = (raw, isEnd = false) => {
  if (!raw) return null;
  const str = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const suffix = isEnd ? 'T23:59:59.999+05:30' : 'T00:00:00.000+05:30';
    const d = new Date(`${str}${suffix}`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d;
};

const deriveShortCode = (name) => {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'PTY';
  if (words.length === 1) return words[0].slice(0, 4).toUpperCase();
  return words.map((w) => w[0]).join('').slice(0, 4).toUpperCase();
};

const ensureDefaultParties = async () => {
  const count = await OppositionParty.countDocuments();
  if (count > 0) return;
  try {
    await OppositionParty.insertMany(DEFAULT_PARTIES, { ordered: false });
  } catch (err) {
    // Ignore duplicate key races if two requests seed simultaneously
    if (err.code !== 11000 && !String(err.message || '').includes('duplicate key')) {
      throw err;
    }
  }
};

const resolvePartyRef = async ({ partyId, partyName, partyColor }) => {
  await ensureDefaultParties();

  if (partyId) {
    const found = await OppositionParty.findById(partyId);
    if (found) {
      return {
        party: found._id,
        partyName: found.name,
        partyColor: found.color || '#64748b',
      };
    }
  }

  const rawName = String(partyName || '').trim();
  if (!rawName) {
    throw new Error('Please select or enter a party name.');
  }

  const canonicalAlias = PARTY_ALIASES[rawName.toLowerCase()];
  const lookupName = canonicalAlias || rawName;

  const existing = await OppositionParty.findOne({
    name: { $regex: `^${escapeRegex(lookupName)}$`, $options: 'i' },
  });

  if (existing) {
    return {
      party: existing._id,
      partyName: existing.name,
      partyColor: existing.color || '#64748b',
    };
  }

  return {
    party: null,
    partyName: rawName,
    partyColor: normalizeColor(partyColor, '#64748b'),
  };
};

const buildEntryQuery = (req) => {
  const query = {};
  if (req.user.role === 'admin') {
    if (req.query.userId) query.owner = req.query.userId;
  } else {
    query.owner = req.user.id;
  }

  if (req.query.party && req.query.party !== 'all') {
    const partyVal = String(req.query.party).trim();
    if (/^[0-9a-f]{24}$/i.test(partyVal)) {
      query.party = partyVal;
    } else {
      const canonical = PARTY_ALIASES[partyVal.toLowerCase()] || partyVal;
      query.partyName = { $regex: `^${escapeRegex(canonical)}$`, $options: 'i' };
    }
  }

  if (req.query.entryType && VALID_ENTRY_TYPES.includes(String(req.query.entryType).toLowerCase())) {
    query.entryType = String(req.query.entryType).toLowerCase();
  }

  if (req.query.platform && req.query.platform !== 'all' && VALID_PLATFORMS.includes(String(req.query.platform).toLowerCase())) {
    query.platform = String(req.query.platform).toLowerCase();
  }

  if (req.query.status && req.query.status !== 'all' && VALID_STATUSES.includes(String(req.query.status).toLowerCase())) {
    query.status = String(req.query.status).toLowerCase();
  }

  if (req.query.stance && req.query.stance !== 'all' && VALID_STANCES.includes(String(req.query.stance).toLowerCase())) {
    query.stance = String(req.query.stance).toLowerCase();
  }

  const fromDate = parseDateBound(req.query.from, false);
  const toDate = parseDateBound(req.query.to, true);
  if (fromDate || toDate) {
    query.observedAt = {};
    if (fromDate) query.observedAt.$gte = fromDate;
    if (toDate) query.observedAt.$lte = toDate;
  }

  if (req.query.search && String(req.query.search).trim()) {
    const safe = escapeRegex(String(req.query.search).trim());
    const rx = { $regex: safe, $options: 'i' };
    query.$or = [
      { title: rx },
      { partyName: rx },
      { leaderName: rx },
      { constituency: rx },
      { url: rx },
      { notes: rx },
    ];
  }

  return query;
};

const canAccessEntry = (user, entry) =>
  user.role === 'admin' || String(entry.owner) === String(user.id);

// ==========================================
// PARTY REGISTRY ENDPOINTS
// ==========================================

// @desc    Get all configured opposition parties with entry counts
// @route   GET /api/opposition/parties
// @access  Private
exports.getParties = async (req, res) => {
  try {
    await ensureDefaultParties();
    const parties = await OppositionParty.find().sort({ sortOrder: 1, name: 1 }).lean();

    const matchStage = {};
    if (req.user.role === 'admin') {
      if (req.query.userId) {
        const mongoose = require('mongoose');
        if (mongoose.Types.ObjectId.isValid(req.query.userId)) {
          matchStage.owner = new mongoose.Types.ObjectId(req.query.userId);
        }
      }
    } else {
      const mongoose = require('mongoose');
      matchStage.owner = new mongoose.Types.ObjectId(req.user.id);
    }

    const entries = await OppositionEntry.find(matchStage, 'party partyName entryType').lean();
    const countMap = new Map();
    const idCountMap = new Map();
    for (const e of entries) {
      const key = String(e.partyName || '').trim().toLowerCase();
      if (key) {
        const prev = countMap.get(key) || { total: 0, pages: 0, posts: 0 };
        prev.total += 1;
        if (e.entryType === 'page') prev.pages += 1;
        else prev.posts += 1;
        countMap.set(key, prev);
      }
      if (e.party) {
        const idKey = String(e.party);
        const prevId = idCountMap.get(idKey) || { total: 0, pages: 0, posts: 0 };
        prevId.total += 1;
        if (e.entryType === 'page') prevId.pages += 1;
        else prevId.posts += 1;
        idCountMap.set(idKey, prevId);
      }
    }

    const enriched = parties.map((p) => {
      const byId = idCountMap.get(String(p._id));
      const byName = countMap.get(String(p.name || '').trim().toLowerCase());
      const counts = byId || byName || { total: 0, pages: 0, posts: 0 };
      return {
        ...p,
        entryCount: counts.total,
        pageCount: counts.pages,
        postCount: counts.posts,
      };
    });

    res.status(200).json({
      success: true,
      count: enriched.length,
      data: enriched,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Create a new opposition party (Admin)
// @route   POST /api/opposition/parties
// @access  Private/Admin
exports.createParty = async (req, res) => {
  try {
    await ensureDefaultParties();
    const name = String(req.body.name || '').trim();
    if (!name) {
      return res.status(400).json({ success: false, message: 'Party name is required.' });
    }

    const duplicate = await OppositionParty.findOne({
      name: { $regex: `^${escapeRegex(name)}$`, $options: 'i' },
    });
    if (duplicate) {
      return res.status(400).json({ success: false, message: `Party "${duplicate.name}" already exists.` });
    }

    const sortOrderRaw = Number(req.body.sortOrder);
    const party = await OppositionParty.create({
      name,
      fullName: String(req.body.fullName || '').trim(),
      shortCode: String(req.body.shortCode || '').trim().toUpperCase() || deriveShortCode(name),
      color: normalizeColor(req.body.color, '#64748b'),
      leaderName: String(req.body.leaderName || '').trim(),
      status: req.body.status === 'archived' ? 'archived' : 'active',
      isDefault: false,
      sortOrder: Number.isFinite(sortOrderRaw) ? sortOrderRaw : 50,
      createdBy: req.user.id,
    });

    res.status(201).json({
      success: true,
      message: `Party "${party.name}" added.`,
      data: party,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Update/rename/recolor an opposition party and cascade to linked entries (Admin)
// @route   PUT /api/opposition/parties/:id
// @access  Private/Admin
exports.updateParty = async (req, res) => {
  try {
    const party = await OppositionParty.findById(req.params.id);
    if (!party) {
      return res.status(404).json({ success: false, message: 'Party not found.' });
    }

    const oldName = party.name;
    const oldColor = party.color;

    if (req.body.name !== undefined) {
      const nextName = String(req.body.name || '').trim();
      if (!nextName) {
        return res.status(400).json({ success: false, message: 'Party name cannot be empty.' });
      }
      if (nextName.toLowerCase() !== oldName.toLowerCase()) {
        const dup = await OppositionParty.findOne({
          _id: { $ne: party._id },
          name: { $regex: `^${escapeRegex(nextName)}$`, $options: 'i' },
        });
        if (dup) {
          return res.status(400).json({ success: false, message: `Party "${dup.name}" already exists.` });
        }
      }
      party.name = nextName;
    }

    if (req.body.fullName !== undefined) party.fullName = String(req.body.fullName || '').trim();
    if (req.body.shortCode !== undefined) {
      party.shortCode = String(req.body.shortCode || '').trim().toUpperCase() || deriveShortCode(party.name);
    }
    if (req.body.color !== undefined) party.color = normalizeColor(req.body.color, oldColor || '#64748b');
    if (req.body.leaderName !== undefined) party.leaderName = String(req.body.leaderName || '').trim();
    if (req.body.status !== undefined) {
      party.status = req.body.status === 'archived' ? 'archived' : 'active';
    }
    if (req.body.sortOrder !== undefined && Number.isFinite(Number(req.body.sortOrder))) {
      party.sortOrder = Number(req.body.sortOrder);
    }

    await party.save();

    // Cascade updated name & color to existing linked OppositionEntry rows
    let cascadedCount = 0;
    if (party.name !== oldName || party.color !== oldColor) {
      const upd = await OppositionEntry.updateMany(
        {
          $or: [
            { party: party._id },
            { partyName: { $regex: `^${escapeRegex(oldName)}$`, $options: 'i' } },
          ],
        },
        {
          $set: {
            party: party._id,
            partyName: party.name,
            partyColor: party.color,
          },
        }
      );
      cascadedCount = upd?.modifiedCount ?? upd?.nModified ?? 0;
    }

    res.status(200).json({
      success: true,
      message: cascadedCount > 0
        ? `Party updated and synced to ${cascadedCount} entry(ies).`
        : `Party "${party.name}" updated.`,
      cascadedCount,
      data: party,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Delete an opposition party (with optional reassignToId) (Admin)
// @route   DELETE /api/opposition/parties/:id
// @access  Private/Admin
exports.deleteParty = async (req, res) => {
  try {
    const party = await OppositionParty.findById(req.params.id);
    if (!party) {
      return res.status(404).json({ success: false, message: 'Party not found.' });
    }

    const reassignToId = req.body?.reassignToId || req.query?.reassignToId || '';
    const filter = {
      $or: [
        { party: party._id },
        { partyName: { $regex: `^${escapeRegex(party.name)}$`, $options: 'i' } },
      ],
    };
    const linkedCount = await OppositionEntry.countDocuments(filter);

    if (linkedCount > 0) {
      if (!reassignToId) {
        return res.status(400).json({
          success: false,
          message: `${linkedCount} opposition entry(ies) use "${party.name}". Reassign them to another party before deleting, or archive this party instead.`,
          linkedCount,
        });
      }
      if (String(reassignToId) === String(party._id)) {
        return res.status(400).json({ success: false, message: 'Cannot reassign entries to the same party being deleted.' });
      }
      const targetParty = await OppositionParty.findById(reassignToId);
      if (!targetParty) {
        return res.status(404).json({ success: false, message: 'Replacement party not found.' });
      }
      await OppositionEntry.updateMany(filter, {
        $set: {
          party: targetParty._id,
          partyName: targetParty.name,
          partyColor: targetParty.color || '#64748b',
        },
      });
    }

    await OppositionParty.findByIdAndDelete(party._id);

    res.status(200).json({
      success: true,
      message: linkedCount > 0
        ? `Reassigned ${linkedCount} entry(ies) and deleted "${party.name}".`
        : `Party "${party.name}" deleted.`,
      data: {},
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// OPPOSITION ENTRY ENDPOINTS
// ==========================================

// @desc    Get opposition entries (scoped by owner for users; all or ?userId= for admin)
// @route   GET /api/opposition
// @access  Private
exports.getEntries = async (req, res) => {
  try {
    await ensureDefaultParties();
    const query = buildEntryQuery(req);
    const entries = await OppositionEntry.find(query)
      .populate('owner', 'name email role')
      .populate('party', 'name fullName shortCode color status')
      .populate('createdBy', 'name email')
      .sort({ observedAt: -1, createdAt: -1 });

    res.status(200).json({
      success: true,
      count: entries.length,
      data: entries,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get summary KPIs and per-party breakdown (BJP, AAP, Congress, Waris Punjab De, etc.)
// @route   GET /api/opposition/summary
// @access  Private
exports.getSummary = async (req, res) => {
  try {
    await ensureDefaultParties();
    const parties = await OppositionParty.find().sort({ sortOrder: 1, name: 1 }).lean();
    const query = buildEntryQuery(req);
    const entries = await OppositionEntry.find(query).lean();

    const totals = {
      entries: 0,
      pages: 0,
      posts: 0,
      followersInitial: 0,
      followersAfter: 0,
      followersGrowth: 0,
      reactionsInitial: 0,
      reactionsAfter: 0,
      commentsInitial: 0,
      commentsAfter: 0,
      sharesInitial: 0,
      sharesAfter: 0,
      viewsInitial: 0,
      viewsAfter: 0,
      engagementInitialTotal: 0,
      engagementAfterTotal: 0,
      engagementGrowth: 0,
    };

    const byPartyMap = new Map();
    const partyMetaByName = new Map();
    for (const p of parties) {
      partyMetaByName.set(String(p.name || '').toLowerCase(), p);
    }

    const ensureBucket = (name, color, partyId) => {
      const key = String(name || 'Other').trim().toLowerCase();
      if (!byPartyMap.has(key)) {
        const meta = partyMetaByName.get(key);
        byPartyMap.set(key, {
          partyId: partyId || meta?._id || null,
          partyName: meta?.name || name || 'Other',
          shortCode: meta?.shortCode || deriveShortCode(name || 'Other'),
          color: meta?.color || color || '#64748b',
          sortOrder: meta?.sortOrder ?? 99,
          entries: 0,
          pages: 0,
          posts: 0,
          followersInitial: 0,
          followersAfter: 0,
          followersGrowth: 0,
          reactionsInitial: 0,
          reactionsAfter: 0,
          commentsInitial: 0,
          commentsAfter: 0,
          sharesInitial: 0,
          sharesAfter: 0,
          viewsInitial: 0,
          viewsAfter: 0,
          engagementInitialTotal: 0,
          engagementAfterTotal: 0,
          engagementGrowth: 0,
        });
      }
      return byPartyMap.get(key);
    };

    for (const e of entries) {
      totals.entries += 1;
      const bucket = ensureBucket(e.partyName, e.partyColor, e.party);
      bucket.entries += 1;

      if (e.entryType === 'page') {
        totals.pages += 1;
        bucket.pages += 1;
        const afterF = Number(e.followerCount) || 0;
        const initF = e.initialFollowerCount !== null && e.initialFollowerCount !== undefined
          ? Number(e.initialFollowerCount) || 0
          : afterF;
        totals.followersInitial += initF;
        totals.followersAfter += afterF;
        bucket.followersInitial += initF;
        bucket.followersAfter += afterF;
      } else {
        totals.posts += 1;
        bucket.posts += 1;
        const hasInit = hasAnyMetric(e.initialEngagement);
        const hasCurr = hasAnyMetric(e.engagement);
        const initSrc = hasInit ? e.initialEngagement : (hasCurr ? e.engagement : {});
        const currSrc = hasCurr ? e.engagement : (hasInit ? e.initialEngagement : {});

        for (const m of ['reactions', 'comments', 'shares', 'views']) {
          const iVal = Number(initSrc?.[m]) || 0;
          const aVal = Number(currSrc?.[m]) || 0;
          totals[`${m}Initial`] += iVal;
          totals[`${m}After`] += aVal;
          bucket[`${m}Initial`] += iVal;
          bucket[`${m}After`] += aVal;
        }
      }
    }

    totals.followersGrowth = totals.followersAfter - totals.followersInitial;
    totals.engagementInitialTotal =
      totals.reactionsInitial + totals.commentsInitial + totals.sharesInitial + totals.viewsInitial;
    totals.engagementAfterTotal =
      totals.reactionsAfter + totals.commentsAfter + totals.sharesAfter + totals.viewsAfter;
    totals.engagementGrowth = totals.engagementAfterTotal - totals.engagementInitialTotal;

    const byParty = Array.from(byPartyMap.values()).map((b) => {
      const engagementInitialTotal =
        b.reactionsInitial + b.commentsInitial + b.sharesInitial + b.viewsInitial;
      const engagementAfterTotal =
        b.reactionsAfter + b.commentsAfter + b.sharesAfter + b.viewsAfter;
      return {
        ...b,
        followersGrowth: b.followersAfter - b.followersInitial,
        engagementInitialTotal,
        engagementAfterTotal,
        engagementGrowth: engagementAfterTotal - engagementInitialTotal,
      };
    });

    byParty.sort((a, b) => {
      if (b.entries !== a.entries) return b.entries - a.entries;
      return (a.sortOrder ?? 99) - (b.sortOrder ?? 99);
    });

    res.status(200).json({
      success: true,
      data: { totals, byParty },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Create a new opposition entry (page or post)
// @route   POST /api/opposition
// @access  Private
exports.createEntry = async (req, res) => {
  try {
    const entryType = normalizeEntryType(req.body.entryType);
    const title = String(req.body.title || req.body.pageName || '').trim();
    if (!title) {
      return res.status(400).json({ success: false, message: 'Title or page name is required.' });
    }

    const cleanUrl = normalizeOppositionUrl(req.body.url || req.body.pageUrl, entryType);
    if (!cleanUrl) {
      return res.status(400).json({ success: false, message: 'Please enter a valid http(s) URL.' });
    }

    let partyInfo;
    try {
      partyInfo = await resolvePartyRef({
        partyId: req.body.partyId || req.body.party,
        partyName: req.body.partyName,
        partyColor: req.body.partyColor,
      });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }

    let ownerId = req.user.id;
    if (req.user.role === 'admin' && req.body.owner) {
      const ownerDoc = await User.findById(req.body.owner);
      if (!ownerDoc) {
        return res.status(400).json({ success: false, message: 'Assigned owner account not found.' });
      }
      ownerId = ownerDoc._id;
    }

    const now = new Date();
    const observedAt = req.body.observedAt ? (parseDateBound(req.body.observedAt, false) || now) : now;

    const payload = {
      owner: ownerId,
      createdBy: req.user.id,
      party: partyInfo.party,
      partyName: partyInfo.partyName,
      partyColor: partyInfo.partyColor,
      entryType,
      platform: normalizePlatform(req.body.platform),
      title,
      url: cleanUrl,
      leaderName: String(req.body.leaderName || '').trim(),
      constituency: String(req.body.constituency || '').trim(),
      stance: normalizeStance(req.body.stance),
      notes: String(req.body.notes || '').trim(),
      status: normalizeStatus(req.body.status),
      observedAt,
    };

    if (entryType === 'page') {
      const rawFollowers = String(req.body.followers || '').trim();
      const followerCount = parseFollowerCount(req.body.followerCount, rawFollowers);
      const hasExplicitInit =
        req.body.initialFollowerCount !== undefined &&
        req.body.initialFollowerCount !== null &&
        String(req.body.initialFollowerCount).trim() !== '';
      const initialFollowerCount = hasExplicitInit
        ? parseFollowerCount(req.body.initialFollowerCount, String(req.body.initialFollowerCount))
        : followerCount;

      payload.followerCount = followerCount;
      payload.followers = rawFollowers || formatCompactFollowers(followerCount);
      payload.initialFollowerCount = initialFollowerCount;
      payload.initialFollowersAt = now;
      payload.followersUpdatedAt = now;
    } else {
      const initSrc = req.body.initialEngagement && typeof req.body.initialEngagement === 'object'
        ? req.body.initialEngagement
        : null;
      const currSrc = req.body.engagement && typeof req.body.engagement === 'object'
        ? req.body.engagement
        : {
            reactions: req.body.reactions,
            comments: req.body.comments,
            shares: req.body.shares,
            views: req.body.views,
          };

      const parsedCurr = {
        reactions: parseCountOrNull(currSrc?.reactions),
        comments: parseCountOrNull(currSrc?.comments),
        shares: parseCountOrNull(currSrc?.shares),
        views: parseCountOrNull(currSrc?.views),
        updatedAt: now,
      };
      const parsedInit = initSrc
        ? {
            reactions: parseCountOrNull(initSrc.reactions),
            comments: parseCountOrNull(initSrc.comments),
            shares: parseCountOrNull(initSrc.shares),
            views: parseCountOrNull(initSrc.views),
            recordedAt: now,
          }
        : {
            reactions: parsedCurr.reactions,
            comments: parsedCurr.comments,
            shares: parsedCurr.shares,
            views: parsedCurr.views,
            recordedAt: now,
          };

      payload.initialEngagement = parsedInit;
      payload.engagement = parsedCurr;
    }

    const created = await OppositionEntry.create(payload);
    const populated = await OppositionEntry.findById(created._id)
      .populate('owner', 'name email role')
      .populate('party', 'name fullName shortCode color status')
      .populate('createdBy', 'name email');

    res.status(201).json({
      success: true,
      message: `Added ${entryType === 'page' ? 'opposition page' : 'opposition post'} under ${partyInfo.partyName}.`,
      data: populated,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Update/change opposition entry details (party name, title, URL, notes, status, stance, stats)
// @route   PUT /api/opposition/:id
// @access  Private (owner or admin)
exports.updateEntry = async (req, res) => {
  try {
    const entry = await OppositionEntry.findById(req.params.id);
    if (!entry) {
      return res.status(404).json({ success: false, message: 'Opposition entry not found.' });
    }
    if (!canAccessEntry(req.user, entry)) {
      return res.status(403).json({ success: false, message: 'Not authorized to update this entry.' });
    }

    if (req.body.entryType !== undefined) {
      entry.entryType = normalizeEntryType(req.body.entryType);
    }

    if (req.body.partyId !== undefined || req.body.party !== undefined || req.body.partyName !== undefined) {
      try {
        const partyInfo = await resolvePartyRef({
          partyId: req.body.partyId !== undefined ? req.body.partyId : req.body.party,
          partyName: req.body.partyName,
          partyColor: req.body.partyColor,
        });
        entry.party = partyInfo.party;
        entry.partyName = partyInfo.partyName;
        entry.partyColor = partyInfo.partyColor;
      } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
      }
    }

    if (req.body.platform !== undefined) entry.platform = normalizePlatform(req.body.platform);

    if (req.body.title !== undefined || req.body.pageName !== undefined) {
      const nextTitle = String(req.body.title !== undefined ? req.body.title : req.body.pageName).trim();
      if (!nextTitle) {
        return res.status(400).json({ success: false, message: 'Title or page name cannot be empty.' });
      }
      entry.title = nextTitle;
    }

    if (req.body.url !== undefined || req.body.pageUrl !== undefined) {
      const rawUrl = req.body.url !== undefined ? req.body.url : req.body.pageUrl;
      const cleanUrl = normalizeOppositionUrl(rawUrl, entry.entryType);
      if (!cleanUrl) {
        return res.status(400).json({ success: false, message: 'Please enter a valid http(s) URL.' });
      }
      entry.url = cleanUrl;
    }

    if (req.body.leaderName !== undefined) entry.leaderName = String(req.body.leaderName || '').trim();
    if (req.body.constituency !== undefined) entry.constituency = String(req.body.constituency || '').trim();
    if (req.body.stance !== undefined) entry.stance = normalizeStance(req.body.stance);
    if (req.body.notes !== undefined) entry.notes = String(req.body.notes || '').trim();
    if (req.body.status !== undefined) entry.status = normalizeStatus(req.body.status);
    if (req.body.observedAt) {
      const dt = parseDateBound(req.body.observedAt, false);
      if (dt) entry.observedAt = dt;
    }

    if (req.user.role === 'admin' && req.body.owner) {
      const ownerDoc = await User.findById(req.body.owner);
      if (!ownerDoc) {
        return res.status(400).json({ success: false, message: 'Assigned owner account not found.' });
      }
      entry.owner = ownerDoc._id;
    }

    // Inline stat edits if provided
    const now = new Date();
    if (entry.entryType === 'page') {
      if (req.body.initialFollowerCount !== undefined && String(req.body.initialFollowerCount).trim() !== '') {
        entry.initialFollowerCount = parseFollowerCount(req.body.initialFollowerCount, String(req.body.initialFollowerCount));
        if (!entry.initialFollowersAt) entry.initialFollowersAt = now;
      }
      if (req.body.followerCount !== undefined || req.body.followers !== undefined) {
        const rawLabel = req.body.followers !== undefined ? String(req.body.followers).trim() : '';
        const count = parseFollowerCount(req.body.followerCount, rawLabel);
        entry.followerCount = count;
        entry.followers = rawLabel || formatCompactFollowers(count);
        entry.followersUpdatedAt = now;
        if (entry.initialFollowerCount === null || entry.initialFollowerCount === undefined) {
          entry.initialFollowerCount = count;
          entry.initialFollowersAt = now;
        }
      }
    } else {
      if (req.body.initialEngagement && typeof req.body.initialEngagement === 'object') {
        entry.initialEngagement = {
          reactions: parseCountOrNull(req.body.initialEngagement.reactions),
          comments: parseCountOrNull(req.body.initialEngagement.comments),
          shares: parseCountOrNull(req.body.initialEngagement.shares),
          views: parseCountOrNull(req.body.initialEngagement.views),
          recordedAt: now,
        };
      }
      if (req.body.engagement && typeof req.body.engagement === 'object') {
        const nextEng = {
          reactions: parseCountOrNull(req.body.engagement.reactions),
          comments: parseCountOrNull(req.body.engagement.comments),
          shares: parseCountOrNull(req.body.engagement.shares),
          views: parseCountOrNull(req.body.engagement.views),
          updatedAt: now,
        };
        entry.engagement = nextEng;
        if (!hasAnyMetric(entry.initialEngagement)) {
          entry.initialEngagement = {
            reactions: nextEng.reactions,
            comments: nextEng.comments,
            shares: nextEng.shares,
            views: nextEng.views,
            recordedAt: now,
          };
        }
      }
    }

    await entry.save();

    const populated = await OppositionEntry.findById(entry._id)
      .populate('owner', 'name email role')
      .populate('party', 'name fullName shortCode color status')
      .populate('createdBy', 'name email');

    res.status(200).json({
      success: true,
      message: 'Opposition details updated.',
      data: populated,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Delete an opposition entry
// @route   DELETE /api/opposition/:id
// @access  Private (owner or admin)
exports.deleteEntry = async (req, res) => {
  try {
    const entry = await OppositionEntry.findById(req.params.id);
    if (!entry) {
      return res.status(404).json({ success: false, message: 'Opposition entry not found.' });
    }
    if (!canAccessEntry(req.user, entry)) {
      return res.status(403).json({ success: false, message: 'Not authorized to delete this entry.' });
    }
    await OppositionEntry.findByIdAndDelete(entry._id);
    res.status(200).json({ success: true, data: {} });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Auto-fetch live details for an opposition URL before saving (2-attempt retry)
// @route   POST /api/opposition/fetch-details
// @access  Private
exports.fetchDetails = async (req, res) => {
  try {
    const entryType = normalizeEntryType(req.body.entryType);
    const rawUrl = String(req.body.url || '').trim();
    if (!rawUrl) {
      return res.status(400).json({ success: false, message: 'Please enter a URL first.' });
    }

    if (entryType === 'page') {
      const fetched = await fetchPageMetadataWithRetry(rawUrl, {
        maxAttempts: 2,
        retryDelayMs: 600,
        requireFollowers: false,
      });
      const count = fetched.data?.followers
        ? parseFollowerCount(fetched.data.followerCount, fetched.data.followers)
        : 0;
      const attemptTag = fetched.attempts > 1 ? ` (checked ${fetched.attempts} times)` : '';

      return res.status(200).json({
        success: true,
        entryType: 'page',
        blocked: Boolean(fetched.isLoginWall && (!fetched.detectedKeys || fetched.detectedKeys.length === 0)),
        attempts: fetched.attempts,
        finalUrl: stripTrackingParams(fetched.finalUrl || rawUrl),
        data: {
          title: fetched.data?.pageName || '',
          followers: count > 0 ? formatCompactFollowers(count) : (fetched.data?.followers || ''),
          followerCount: count,
          description: fetched.data?.description || '',
          category: fetched.data?.category || '',
        },
        message: fetched.isLoginWall && count === 0
          ? `Could not auto-fetch page followers${attemptTag}. Enter manually.`
          : `Loaded page details${count > 0 ? ` (${count.toLocaleString('en-IN')} followers)` : ''}${attemptTag}.`,
      });
    }

    const fetched = await fetchEngagementWithRetry(rawUrl, {
      maxAttempts: 2,
      retryDelayMs: 600,
    });
    const cleanFinalUrl = shortenFbUrl(fetched.finalUrl || rawUrl);
    const formatNote = Array.isArray(fetched.formatsChecked) && fetched.formatsChecked.includes('reel') && fetched.formatsChecked.includes('watch')
      ? ' [Reel + Watch]'
      : '';
    const attemptTag = fetched.attempts > 1 ? ` (checked ${fetched.attempts} times)` : '';

    return res.status(200).json({
      success: true,
      entryType: 'post',
      blocked: Boolean(fetched.isLoginWall || fetched.foundCount === 0),
      attempts: fetched.attempts,
      finalUrl: cleanFinalUrl,
      videoId: fetched.videoId || null,
      reelUrl: fetched.reelUrl || null,
      watchUrl: fetched.watchUrl || null,
      formatsChecked: fetched.formatsChecked || [],
      foundCount: fetched.foundCount,
      data: {
        ...fetched.data,
        title: fetched.preview?.title || '',
        description: fetched.preview?.description || '',
      },
      message: fetched.foundCount > 0
        ? `Fetched ${fetched.foundCount}/4 metric(s)${formatNote}${attemptTag}. Review before saving.`
        : `Could not auto-fetch counts${attemptTag}. Enter counts manually.`,
    });
  } catch (error) {
    if (/not allowed|restricted|valid http/i.test(error.message || '')) {
      return res.status(400).json({ success: false, message: error.message });
    }
    res.status(200).json({
      success: true,
      blocked: true,
      message: `Could not auto-fetch details (${error.message}). Enter manually.`,
    });
  }
};

// @desc    Refresh live After counts on a saved entry (preserving Initial baseline)
// @route   POST /api/opposition/:id/refresh
// @access  Private (owner or admin)
exports.refreshEntry = async (req, res) => {
  try {
    const entry = await OppositionEntry.findById(req.params.id);
    if (!entry) {
      return res.status(404).json({ success: false, message: 'Opposition entry not found.' });
    }
    if (!canAccessEntry(req.user, entry)) {
      return res.status(403).json({ success: false, message: 'Not authorized to refresh this entry.' });
    }

    const now = new Date();
    const targetUrl = String(req.body?.url || entry.url || '').trim();
    if (!targetUrl) {
      return res.status(400).json({ success: false, message: 'No URL found on this entry.' });
    }

    if (entry.entryType === 'page') {
      const fetched = await fetchPageMetadataWithRetry(targetUrl, {
        maxAttempts: 2,
        retryDelayMs: 600,
        requireFollowers: true,
      });
      const attemptTag = fetched.attempts > 1 ? ` (checked ${fetched.attempts} times)` : '';
      const parsedCount = fetched.data?.followers
        ? parseFollowerCount(fetched.data.followerCount, fetched.data.followers)
        : 0;

      if (fetched.isLoginWall || parsedCount <= 0) {
        return res.status(200).json({
          success: true,
          blocked: true,
          attempts: fetched.attempts,
          data: entry,
          message: `Could not auto-fetch updated followers${attemptTag}. Edit manually.`,
        });
      }

      if (entry.initialFollowerCount === null || entry.initialFollowerCount === undefined) {
        entry.initialFollowerCount = Number(entry.followerCount) || 0;
        entry.initialFollowersAt = entry.createdAt || now;
      }
      entry.followerCount = parsedCount;
      entry.followers = formatCompactFollowers(parsedCount);
      entry.followersUpdatedAt = now;
      await entry.save();

      const populated = await OppositionEntry.findById(entry._id)
        .populate('owner', 'name email role')
        .populate('party', 'name fullName shortCode color status')
        .populate('createdBy', 'name email');

      return res.status(200).json({
        success: true,
        blocked: false,
        attempts: fetched.attempts,
        data: populated,
        growth: parsedCount - (Number(populated.initialFollowerCount) || 0),
        message: `Updated followers to ${parsedCount.toLocaleString('en-IN')}${attemptTag}. Initial preserved.`,
      });
    }

    const fetched = await fetchEngagementWithRetry(targetUrl, {
      maxAttempts: 2,
      retryDelayMs: 600,
    });
    const attemptTag = fetched.attempts > 1 ? ` (checked ${fetched.attempts} times)` : '';
    const formatNote = Array.isArray(fetched.formatsChecked) && fetched.formatsChecked.includes('reel') && fetched.formatsChecked.includes('watch')
      ? ' [Reel + Watch]'
      : '';

    if (fetched.foundCount === 0) {
      return res.status(200).json({
        success: true,
        blocked: true,
        attempts: fetched.attempts,
        data: entry,
        message: `Could not auto-refresh live counts${attemptTag}. Try manual update.`,
      });
    }

    if (!hasAnyMetric(entry.initialEngagement)) {
      entry.initialEngagement = {
        reactions: entry.engagement?.reactions ?? fetched.data.reactions,
        comments: entry.engagement?.comments ?? fetched.data.comments,
        shares: entry.engagement?.shares ?? fetched.data.shares,
        views: entry.engagement?.views ?? fetched.data.views,
        recordedAt: entry.createdAt || now,
      };
    }

    entry.engagement = {
      reactions: fetched.data.reactions ?? entry.engagement?.reactions ?? null,
      comments: fetched.data.comments ?? entry.engagement?.comments ?? null,
      shares: fetched.data.shares ?? entry.engagement?.shares ?? null,
      views: fetched.data.views ?? entry.engagement?.views ?? null,
      updatedAt: now,
    };
    entry.url = shortenFbUrl(fetched.finalUrl || targetUrl);
    await entry.save();

    const populated = await OppositionEntry.findById(entry._id)
      .populate('owner', 'name email role')
      .populate('party', 'name fullName shortCode color status')
      .populate('createdBy', 'name email');

    return res.status(200).json({
      success: true,
      blocked: false,
      attempts: fetched.attempts,
      foundCount: fetched.foundCount,
      data: populated,
      delta: computeEngagementDelta(populated.initialEngagement, populated.engagement),
      message: `Updated ${fetched.foundCount}/4 live count(s)${formatNote}${attemptTag}. Initial baseline preserved.`,
    });
  } catch (error) {
    if (/not allowed|restricted|valid http/i.test(error.message || '')) {
      return res.status(400).json({ success: false, message: error.message });
    }
    res.status(200).json({
      success: true,
      blocked: true,
      message: `Could not auto-refresh (${error.message}). Edit manually.`,
    });
  }
};

// @desc    Manually update Initial / After / Both stats on an entry
// @route   PUT /api/opposition/:id/stats
// @access  Private (owner or admin)
exports.updateEntryStats = async (req, res) => {
  try {
    const entry = await OppositionEntry.findById(req.params.id);
    if (!entry) {
      return res.status(404).json({ success: false, message: 'Opposition entry not found.' });
    }
    if (!canAccessEntry(req.user, entry)) {
      return res.status(403).json({ success: false, message: 'Not authorized to update stats.' });
    }

    const now = new Date();
    const mode = String(req.body.mode || (req.body.saveBoth ? 'both' : req.body.initialOnly ? 'initial' : 'after')).toLowerCase();

    if (entry.entryType === 'page') {
      if (mode === 'both' || mode === 'initial') {
        const initCount = parseFollowerCount(req.body.initialFollowerCount, String(req.body.initialFollowerCount ?? ''));
        entry.initialFollowerCount = initCount;
        entry.initialFollowersAt = now;
      }
      if (mode === 'both' || mode === 'after') {
        const afterCount = parseFollowerCount(req.body.followerCount, String(req.body.followers ?? req.body.followerCount ?? ''));
        entry.followerCount = afterCount;
        entry.followers = formatCompactFollowers(afterCount);
        entry.followersUpdatedAt = now;
        if (entry.initialFollowerCount === null || entry.initialFollowerCount === undefined) {
          entry.initialFollowerCount = afterCount;
          entry.initialFollowersAt = now;
        }
      }
    } else {
      if (mode === 'both' || mode === 'initial') {
        const initSrc = req.body.initial && typeof req.body.initial === 'object' ? req.body.initial : req.body;
        entry.initialEngagement = {
          reactions: parseCountOrNull(initSrc.reactions),
          comments: parseCountOrNull(initSrc.comments),
          shares: parseCountOrNull(initSrc.shares),
          views: parseCountOrNull(initSrc.views),
          recordedAt: now,
        };
      }
      if (mode === 'both' || mode === 'after') {
        const afterSrc = req.body.engagement && typeof req.body.engagement === 'object' ? req.body.engagement : req.body;
        const nextEng = {
          reactions: parseCountOrNull(afterSrc.reactions),
          comments: parseCountOrNull(afterSrc.comments),
          shares: parseCountOrNull(afterSrc.shares),
          views: parseCountOrNull(afterSrc.views),
          updatedAt: now,
        };
        entry.engagement = nextEng;
        if (!hasAnyMetric(entry.initialEngagement)) {
          entry.initialEngagement = {
            reactions: nextEng.reactions,
            comments: nextEng.comments,
            shares: nextEng.shares,
            views: nextEng.views,
            recordedAt: now,
          };
        }
      }
    }

    await entry.save();

    const populated = await OppositionEntry.findById(entry._id)
      .populate('owner', 'name email role')
      .populate('party', 'name fullName shortCode color status')
      .populate('createdBy', 'name email');

    res.status(200).json({
      success: true,
      message: mode === 'both'
        ? 'Initial & After stats saved.'
        : mode === 'initial'
          ? 'Initial baseline updated.'
          : 'After Update stats saved.',
      data: populated,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Bulk-change party on multiple opposition entries (Admin)
// @route   POST /api/opposition/bulk-change-party
// @access  Private/Admin
exports.bulkChangeParty = async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.filter(Boolean) : [];
    if (ids.length === 0) {
      return res.status(400).json({ success: false, message: 'Select at least one entry.' });
    }

    let partyInfo;
    try {
      partyInfo = await resolvePartyRef({
        partyId: req.body.partyId || req.body.party,
        partyName: req.body.partyName,
        partyColor: req.body.partyColor,
      });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }

    const result = await OppositionEntry.updateMany(
      { _id: { $in: ids } },
      {
        $set: {
          party: partyInfo.party,
          partyName: partyInfo.partyName,
          partyColor: partyInfo.partyColor,
        },
      }
    );

    const updatedCount = result?.modifiedCount ?? result?.nModified ?? ids.length;
    res.status(200).json({
      success: true,
      message: `Updated ${updatedCount} entry(ies) to ${partyInfo.partyName}.`,
      updatedCount,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports._testHelpers = {
  DEFAULT_PARTIES,
  PARTY_ALIASES,
  normalizeOppositionUrl,
  parseFollowerCount,
  formatCompactFollowers,
  resolvePartyRef,
  ensureDefaultParties,
  deriveShortCode,
};
