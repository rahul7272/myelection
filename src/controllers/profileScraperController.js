const xlsx = require('xlsx');
const fs = require('fs');
const path = require('path');
const ProfileScraper = require('../models/ProfileScraper');
const { sendSubmissionWhatsAppAlert } = require('../utils/whatsappService');

const parseFriendCountNum = (raw) => {
  if (raw === undefined || raw === null) return 0;
  const text = String(raw).replace(/,/g, '').trim();
  if (!text) return 0;
  // Pure number or number + friends/K/M suffix
  const exactNum = text.match(/^(\d+(?:\.\d+)?)\s*([kmb])?(\s+friends?)?$/i);
  if (!exactNum) return 0;
  let value = parseFloat(exactNum[1]);
  if (!Number.isFinite(value) || value < 0) return 0;
  const suffix = (exactNum[2] || '').toLowerCase();
  if (suffix === 'k') value *= 1000;
  else if (suffix === 'm') value *= 1000000;
  else if (suffix === 'b') value *= 1000000000;
  return Math.round(value);
};

// Normalize header key by stripping spaces, underscores, and hyphens
const normHeader = (h) => (h || '').toString().toLowerCase().trim().replace(/[\s_-]+/g, '');

// @desc    Upload Excel/CSV/TSV list of profiles
// @route   POST /api/profile-scraper/upload
// @access  Private/Admin
exports.uploadExcel = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Please upload an Excel or CSV file' });
    }

    let uploadedBy = req.user.id;
    if (req.user.role === 'admin' && (req.body.userId || req.query.userId)) {
      uploadedBy = req.body.userId || req.query.userId;
    }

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

    // Read the worksheet as a 2D array
    const jsonData = xlsx.utils.sheet_to_json(worksheet, { header: 1, defval: '' });

    if (jsonData.length === 0) {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return res.status(400).json({ success: false, message: 'Uploaded file is empty' });
    }

    const headers = (jsonData[0] || []).map(normHeader);

    let profileChromeIndex = -1;
    let profileNameIndex = -1;
    let urlIndex = -1;
    let friendCountIndex = -1;
    let highlightedDetailsIndex = -1;
    let totalPagesIndex = -1;
    let totalGroupsIndex = -1;
    let totalJoinedGroupsIndex = -1;
    let contactIndex = -1;
    let notesIndex = -1;

    for (let i = 0; i < headers.length; i++) {
      const h = headers[i];
      if (!h) continue;

      if (profileChromeIndex === -1 && (h === 'profilechrome' || h === 'chromeprofile' || h === 'browserprofile' || h === 'chrome' || h === 'profilenameid')) {
        profileChromeIndex = i;
      } else if (profileNameIndex === -1 && (h === 'profilename' || h === 'name' || h === 'fullname' || h === 'username')) {
        profileNameIndex = i;
      } else if (urlIndex === -1 && (h === 'profileurl' || h === 'profilelink' || h === 'url' || h === 'link' || h === 'targeturl' || h.includes('url') || h.includes('link'))) {
        urlIndex = i;
      } else if (friendCountIndex === -1 && (h === 'friendcount' || h === 'friends' || h === 'totalfriends' || h.includes('friend'))) {
        friendCountIndex = i;
      } else if (highlightedDetailsIndex === -1 && (h === 'highlighteddetails' || h === 'details' || h === 'highlight' || h === 'location' || h === 'city' || h.includes('highlight') || h.includes('detail'))) {
        highlightedDetailsIndex = i;
      } else if (totalJoinedGroupsIndex === -1 && (h === 'totaljoinedgroups' || h === 'joinedgroups' || (h.includes('joined') && h.includes('group')))) {
        totalJoinedGroupsIndex = i;
      } else if (totalPagesIndex === -1 && (h === 'totalpages' || h === 'pages' || h.includes('page'))) {
        totalPagesIndex = i;
      } else if (totalGroupsIndex === -1 && (h === 'totalgroups' || h === 'groups' || h.includes('group'))) {
        totalGroupsIndex = i;
      } else if (contactIndex === -1 && (h.includes('contact') || h.includes('email') || h.includes('phone') || h.includes('mobile'))) {
        contactIndex = i;
      } else if (notesIndex === -1 && (h.includes('notes') || h === 'note' || h.includes('desc') || h.includes('comment'))) {
        notesIndex = i;
      }
    }

    const hasStructuredColumns =
      profileChromeIndex !== -1 ||
      profileNameIndex !== -1 ||
      friendCountIndex !== -1 ||
      highlightedDetailsIndex !== -1 ||
      totalPagesIndex !== -1 ||
      totalGroupsIndex !== -1 ||
      totalJoinedGroupsIndex !== -1;

    // Legacy fallbacks for simple 1–3 column Excel templates
    if (urlIndex === -1) urlIndex = 0;
    if (!hasStructuredColumns) {
      if (contactIndex === -1 && headers.length > 1) contactIndex = 1;
      if (notesIndex === -1 && headers.length > 2) notesIndex = 2;
    }

    const records = [];
    const startIndex = 1;
    const uploadTime = new Date();

    const isMaybeUrl = (str) => {
      if (!str) return false;
      if (/\s/.test(str)) return false;
      if (!str.includes('.')) return false;
      return true;
    };

    const getCell = (row, idx) => (idx !== -1 && row[idx] !== undefined && row[idx] !== null ? String(row[idx]).trim() : '');

    for (let r = startIndex; r < jsonData.length; r++) {
      const row = jsonData[r];
      if (!row || row.length === 0) continue;

      let rawUrl = getCell(row, urlIndex);
      const profileChrome = getCell(row, profileChromeIndex);
      const profileName = getCell(row, profileNameIndex);
      const friendCount = getCell(row, friendCountIndex);
      const friendCountNum = parseFriendCountNum(friendCount);
      const highlightedDetails = getCell(row, highlightedDetailsIndex);
      const totalPages = getCell(row, totalPagesIndex);
      const totalGroups = getCell(row, totalGroupsIndex);
      const totalJoinedGroups = getCell(row, totalJoinedGroupsIndex);
      const contactInfo = getCell(row, contactIndex);
      const notes = getCell(row, notesIndex);

      // Validate or find a fallback URL in the row
      if (!isMaybeUrl(rawUrl)) {
        rawUrl = '';
        for (let colIdx = 0; colIdx < row.length; colIdx++) {
          const val = (row[colIdx] || '').toString().trim();
          if (isMaybeUrl(val) && (val.includes('facebook.com') || val.startsWith('http://') || val.startsWith('https://'))) {
            rawUrl = val;
            break;
          }
        }
      }

      if (!rawUrl || !isMaybeUrl(rawUrl)) continue;

      let formattedUrl = rawUrl;
      if (!formattedUrl.startsWith('http://') && !formattedUrl.startsWith('https://')) {
        formattedUrl = 'https://' + formattedUrl;
      }

      records.push({
        url: formattedUrl,
        profileChrome,
        profileName,
        friendCount,
        friendCountNum,
        highlightedDetails,
        totalPages,
        totalGroups,
        totalJoinedGroups,
        contactInfo,
        notes,
        uploadedBy,
        createdAt: uploadTime
      });
    }

    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

    if (records.length === 0) {
      return res.status(400).json({ success: false, message: 'No valid profile link records found in uploaded file' });
    }

    const inserted = await ProfileScraper.insertMany(records);

    sendSubmissionWhatsAppAlert({
      targetUserId: uploadedBy,
      title: 'Profile Scraper File Uploaded',
      user: req.user,
      fileName: req.file.originalname,
      details: {
        Records: inserted.length,
        Category: 'Facebook Profile Links',
      },
    }).catch((err) => console.error('Delayed WhatsApp alert error:', err));

    res.status(201).json({
      success: true,
      message: `Parsed and uploaded ${inserted.length} profile links`,
      count: inserted.length,
      data: inserted
    });
  } catch (error) {
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get all scraper profile links
// @route   GET /api/profile-scraper
// @access  Private
exports.getProfileLinks = async (req, res) => {
  try {
    const query = {};
    if (req.user.role === 'admin') {
      if (req.query.userId) {
        query.uploadedBy = req.query.userId;
      }
    } else {
      query.uploadedBy = req.user.id;
    }
    const links = await ProfileScraper.find(query).populate('uploadedBy', 'name email').sort({ createdAt: -1, _id: 1 });
    res.status(200).json({
      success: true,
      count: links.length,
      data: links
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Delete single profile link
// @route   DELETE /api/profile-scraper/:id
// @access  Private/Admin
exports.deleteProfileLink = async (req, res) => {
  try {
    const link = await ProfileScraper.findById(req.params.id);
    if (!link) {
      return res.status(404).json({ success: false, message: 'Link not found' });
    }
    await ProfileScraper.findByIdAndDelete(req.params.id);
    res.status(200).json({ success: true, message: 'Link deleted successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Clear all profile scraper links
// @route   DELETE /api/profile-scraper
// @access  Private/Admin
exports.clearAllLinks = async (req, res) => {
  try {
    await ProfileScraper.deleteMany({});
    res.status(200).json({ success: true, message: 'All scraper links cleared' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
