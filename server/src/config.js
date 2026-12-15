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
};
