require('dotenv').config();
const express = require('express');
const cors = require('cors');
const connectDB = require('./config/db');
const fs = require('fs');
const path = require('path');

// Database & Filesystem Prep
connectDB();

// Tactical Directory Sync: Ensure critical mission vaults exist
const uploadDir = path.join(__dirname, '../uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
  console.log('🛡️  Operational Directory Synchronized: [uploads]');
}

const app = express();
const PORT = process.env.PORT || 5000;
const HOST = process.env.HOST || 'localhost';
const BASE_URL = (
  process.env.BASE_URL || `http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`
).replace(/\/+$/, '');

// Middleware
// Aggressive CORS Policy: Allow all origins and methods
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  
  // Handle Preflight Handshake
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  next();
});

app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ limit: '100mb', extended: true }));
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// Load routes
const auth = require('./routes/auth');
const campaigns = require('./routes/campaigns');
const groupScraper = require('./routes/groupScraper');
const profileScraper = require('./routes/profileScraper');
const instaProfileScraper = require('./routes/instaProfileScraper');
const userScraped = require('./routes/userScraped');
const candidatePages = require('./routes/candidatePages');
const opposition = require('./routes/opposition');

// Mount routes
app.use('/api/auth', auth);
app.use('/api/campaigns', campaigns);
app.use('/api/group-scraper', groupScraper);
app.use('/api/profile-scraper', profileScraper);
app.use('/api/insta-profile-scraper', instaProfileScraper);
app.use('/api/user-scraped', userScraped);
app.use('/api/candidate-pages', candidatePages);
app.use('/api/opposition', opposition);

// Basic Route
app.get('/', (req, res) => {
  res.json({
    message: 'Election Portal API is running...',
    baseUrl: BASE_URL,
    apiUrl: `${BASE_URL}/api`,
    healthUrl: `${BASE_URL}/health`
  });
});

// Health check route
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'OK', timestamp: new Date() });
});

// Tactical Error Handlers: Catching over-capacity deployments
app.use((err, req, res, next) => {
  // Ensure CORS headers are present even on error responses
  res.header('Access-Control-Allow-Origin', '*');
  
  if (err.type === 'entity.too.large' || err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({
      success: false,
      message: 'MISSION_ABORTED: PAYLOAD_EXCEEDS_CAPACITY (Max 100MB)'
    });
  }
  
  console.error('SERVER_EXCEPTION:', err);
  res.status(500).json({ 
    success: false, 
    message: 'INTERNAL_CORE_ERROR',
    details: process.env.NODE_ENV === 'development' ? err.message : undefined
  });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Server URL: ${BASE_URL}`);
  console.log(`API URL:    ${BASE_URL}/api`);
  console.log(`Health URL: ${BASE_URL}/health`);
});
