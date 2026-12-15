const crypto = require('node:crypto');
const config = require('./config');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64);
  return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex');
}
function checkPassword(pw, stored) {
  const [, saltHex, hashHex] = String(stored).split('$');
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

const b64 = (b) => Buffer.from(b).toString('base64url');
// Signed token: base64url(payload).signature  (payload: {sid, exp})
function signToken(shopId, days = 90) {
  const payload = b64(JSON.stringify({ sid: shopId, exp: Date.now() + days * 864e5 }));
  const sig = crypto.createHmac('sha256', config.secret).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expect = crypto.createHmac('sha256', config.secret).update(payload).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (data.exp < Date.now()) return null;
    return data.sid;
  } catch { return null; }
}

const randomId = (bytes = 12) => crypto.randomBytes(bytes).toString('base64url');
// Short, readable shop code for the QR link, e.g. "K7PM42"
function shopCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const byte of crypto.randomBytes(6)) s += abc[byte % abc.length];
  return s;
}

module.exports = { hashPassword, checkPassword, signToken, verifyToken, randomId, shopCode };
