const fs = require('fs');
const Campaign = require('../models/Campaign');
const { sendNotificationEmail } = require('../utils/emailService');
const { sendSubmissionWhatsAppAlert } = require('../utils/whatsappService');
const { checkUserSubmissionLimit } = require('../utils/limitsService');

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
