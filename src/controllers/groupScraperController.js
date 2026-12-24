const xlsx = require('xlsx');
const fs = require('fs');
const path = require('path');
const GroupScraper = require('../models/GroupScraper');
const { sendSubmissionWhatsAppAlert } = require('../utils/whatsappService');

const cleanGroupName = (raw) => {
  if (!raw) return '';
  return raw
    .toString()
    .replace(/^profile\s+photo\s+of\s+/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
};

const parseMemberCount = (memberCountRaw, membersRaw) => {
  if (memberCountRaw !== undefined && memberCountRaw !== null && String(memberCountRaw).trim() !== '') {
    const cleaned = String(memberCountRaw).replace(/,/g, '').trim();
    const num = Number(cleaned);
    if (Number.isFinite(num) && num >= 0) return Math.round(num);
  }

  if (!membersRaw) return 0;
  const text = String(membersRaw).replace(/,/g, '').trim();
  const match = text.match(/([\d.]+)\s*([kmb])?/i);
  if (!match) return 0;

  let value = parseFloat(match[1]);
  if (!Number.isFinite(value)) return 0;
  const suffix = (match[2] || '').toLowerCase();
  if (suffix === 'k') value *= 1000;
  else if (suffix === 'm') value *= 1000000;
  else if (suffix === 'b') value *= 1000000000;
  return Math.round(value);
};

// @desc    Upload Excel/CSV list of groups
// @route   POST /api/group-scraper/upload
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
    if (ext === '.csv') {
      const csvContent = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      workbook = xlsx.read(csvContent, { type: 'string', raw: true });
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

    // Normalize headers
    const headers = (jsonData[0] || []).map((h) =>
      (h || '').toString().toLowerCase().trim().replace(/[\s-]+/g, '_')
    );

    let urlIndex = -1;
    let groupNameIndex = -1;
    let privacyIndex = -1;
    let membersIndex = -1;
    let memberCountIndex = -1;
    let postsIndex = -1;
    let joinStateIndex = -1;
    let contactIndex = -1;
    let notesIndex = -1;

    for (let i = 0; i < headers.length; i++) {
      const h = headers[i];
      if (!h) continue;

      if (memberCountIndex === -1 && (h === 'member_count' || h === 'members_count' || h === 'total_members' || (h.includes('member') && h.includes('count')))) {
        memberCountIndex = i;
      } else if (membersIndex === -1 && (h === 'members' || h === 'member' || h.includes('member'))) {
        membersIndex = i;
      } else if (groupNameIndex === -1 && (h === 'group_name' || h === 'name' || h === 'title' || h.includes('group_name') || h.includes('community_name'))) {
        groupNameIndex = i;
      } else if (privacyIndex === -1 && (h === 'privacy' || h === 'visibility' || h.includes('privacy'))) {
        privacyIndex = i;
      } else if (postsIndex === -1 && (h === 'posts' || h === 'post_count' || h === 'post_rate' || h.includes('posts') || h.includes('activity'))) {
        postsIndex = i;
      } else if (joinStateIndex === -1 && (h === 'join_state' || h === 'join_status' || h === 'state' || h === 'status' || h.includes('join'))) {
        joinStateIndex = i;
      } else if (urlIndex === -1 && (h === 'group_link' || h === 'group_url' || h.includes('url') || h.includes('link') || h.includes('target') || h.includes('facebook') || h.includes('scraper'))) {
        urlIndex = i;
      } else if (contactIndex === -1 && (h.includes('contact') || h.includes('email') || h.includes('phone') || h.includes('info'))) {
        contactIndex = i;
      } else if (notesIndex === -1 && (h.includes('notes') || h.includes('note') || h.includes('desc') || h.includes('comment'))) {
        notesIndex = i;
      }
    }

    const hasStructuredColumns =
      groupNameIndex !== -1 ||
      membersIndex !== -1 ||
      memberCountIndex !== -1 ||
      privacyIndex !== -1 ||
      postsIndex !== -1 ||
      joinStateIndex !== -1;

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

    for (let r = startIndex; r < jsonData.length; r++) {
      const row = jsonData[r];
      if (!row || row.length === 0) continue;

      let rawUrl = (row[urlIndex] || '').toString().trim();
      const groupName = groupNameIndex !== -1 ? cleanGroupName(row[groupNameIndex]) : '';
      const privacy = privacyIndex !== -1 ? (row[privacyIndex] || '').toString().trim() : '';
      const rawMembers = membersIndex !== -1 ? (row[membersIndex] || '').toString().trim() : '';
      const rawMemberCount = memberCountIndex !== -1 ? row[memberCountIndex] : '';
      const memberCount = parseMemberCount(rawMemberCount, rawMembers);
      const members = rawMembers || (memberCount > 0 ? `${memberCount.toLocaleString('en-IN')} members` : '');
      const posts = postsIndex !== -1 ? (row[postsIndex] || '').toString().trim() : '';
      const joinState = joinStateIndex !== -1 ? (row[joinStateIndex] || '').toString().trim() : '';
      const contactInfo = contactIndex !== -1 && row[contactIndex] ? row[contactIndex].toString().trim() : '';
      const notes = notesIndex !== -1 && row[notesIndex] ? row[notesIndex].toString().trim() : '';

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
        groupName,
        privacy,
        members,
        memberCount,
        posts,
        joinState,
        contactInfo,
        notes,
        uploadedBy,
        createdAt: uploadTime
      });
    }

    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

    if (records.length === 0) {
      return res.status(400).json({ success: false, message: 'No valid group link records found in uploaded file' });
    }

    const inserted = await GroupScraper.insertMany(records);

    sendSubmissionWhatsAppAlert({
      targetUserId: uploadedBy,
      title: 'Group Scraper File Uploaded',
      user: req.user,
      fileName: req.file.originalname,
      details: {
        Records: inserted.length,
        Category: 'Facebook Group Links',
      },
    }).catch((err) => console.error('Delayed WhatsApp alert error:', err));

    res.status(201).json({
      success: true,
      message: `Parsed and uploaded ${inserted.length} group links`,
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

// @desc    Get all scraper group links
// @route   GET /api/group-scraper
// @access  Private
exports.getGroupLinks = async (req, res) => {
  try {
    const query = {};
    if (req.user.role === 'admin') {
      if (req.query.userId) {
        query.uploadedBy = req.query.userId;
      }
    } else {
      query.uploadedBy = req.user.id;
    }
    const links = await GroupScraper.find(query).populate('uploadedBy', 'name email').sort({ createdAt: -1, _id: 1 });
    res.status(200).json({
      success: true,
      count: links.length,
      data: links
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Delete single group link
// @route   DELETE /api/group-scraper/:id
// @access  Private/Admin
exports.deleteGroupLink = async (req, res) => {
  try {
    const link = await GroupScraper.findById(req.params.id);
    if (!link) {
      return res.status(404).json({ success: false, message: 'Link not found' });
    }
    await GroupScraper.findByIdAndDelete(req.params.id);
    res.status(200).json({ success: true, message: 'Link deleted successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Clear all group scraper links
// @route   DELETE /api/group-scraper
// @access  Private/Admin
exports.clearAllLinks = async (req, res) => {
  try {
    await GroupScraper.deleteMany({});
    res.status(200).json({ success: true, message: 'All scraper links cleared' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
