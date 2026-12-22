const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

// Load .env (simple KEY=VALUE lines) if present, without extra packages
const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const port = +(process.env.PORT || 8080);

let secret = process.env.APP_SECRET;
if (!secret) {
  // Persist a generated secret so logins survive restarts
  const f = path.join(dataDir, '.secret');
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(f)) secret = fs.readFileSync(f, 'utf8').trim();
  else { secret = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, secret, { mode: 0o600 }); }
}

module.exports = {
  port,
  publicUrl: (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, ''),
  dataDir,
  dbFile: path.join(dataDir, 'app.db'),
  filesDir: path.join(dataDir, 'files'),
  secret,
  maxFileMB: +(process.env.MAX_FILE_MB || 25),
  maxFilesPerJob: 10,
  sofficePath: process.env.SOFFICE_PATH || 'soffice',
  // Files are removed this long after a job is finished/rejected
  keepFinishedMinutes: +(process.env.KEEP_FINISHED_MINUTES || 30),
  // Any job file is removed after this long, whatever its status
  keepAnyHours: +(process.env.KEEP_ANY_HOURS || 24),
  // Uploads never turned into a job are removed after this long
  keepUnusedUploadMinutes: 60,

  // ----- Subscription / billing -----
  billing: {
    trialDays: +(process.env.TRIAL_DAYS || 30),
    graceDays: +(process.env.GRACE_DAYS || 3),        // shop keeps working this long after expiry
    remindDays: +(process.env.REMIND_DAYS || 7),      // show "renew soon" banner this many days before
    priceMonthly: +(process.env.PRICE_MONTHLY || 299), // rupees
    priceYearly: +(process.env.PRICE_YEARLY || 2999),
    productName: process.env.PRODUCT_NAME || 'PrintQR',
    // Razorpay (optional). Without keys, owners see the manual UPI option instead.
    razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
    razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || '',
    razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
    // Manual payments: your UPI ID and WhatsApp number shown to shop owners
    upiId: process.env.PAY_UPI_ID || '',
    upiName: process.env.PAY_UPI_NAME || 'PrintQR',
    supportPhone: process.env.SUPPORT_PHONE || '',
  },
  // Password for /admin (your own page to manage all shops). Empty = admin page disabled.
  adminPassword: process.env.ADMIN_PASSWORD || '',
  // Where the "Download for Windows" button points (e.g. a GitHub Release link).
  // If server/public/download/PrintQR-Setup.exe exists, that file is used instead.
  windowsDownloadUrl: process.env.WINDOWS_DOWNLOAD_URL || '',
  // Or: take PrintQR-Setup.exe from the latest release of a (private) GitHub repo, e.g. "charancherry5887/Xreox"
  windowsDownloadRepo: process.env.WINDOWS_DOWNLOAD_REPO || '',
  githubToken: process.env.GITHUB_TOKEN || '',
  githubApi: (process.env.GITHUB_API || 'https://api.github.com').replace(/\/$/, ''),
};
