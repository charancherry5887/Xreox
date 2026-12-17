// Minimal multipart/form-data reader (no external packages).
// Buffers the request body up to a size limit, then splits it into parts.

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(Object.assign(new Error('File is too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function parseMultipart(req, limitBytes) {
  const type = req.headers['content-type'] || '';
  const m = type.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!/^multipart\/form-data/i.test(type) || !m) throw Object.assign(new Error('Expected a file upload'), { status: 400 });
  const boundary = Buffer.from('--' + (m[1] || m[2]).trim());
  const body = await readBody(req, limitBytes);
  const fields = {}, files = [];
  let pos = body.indexOf(boundary);
  while (pos !== -1) {
    const start = pos + boundary.length;
    if (body.slice(start, start + 2).toString() === '--') break; // closing boundary
    const headerEnd = body.indexOf('\r\n\r\n', start);
    if (headerEnd === -1) break;
    const headers = body.slice(start + 2, headerEnd).toString('utf8');
    const next = body.indexOf(boundary, headerEnd + 4);
    if (next === -1) break;
    const data = body.slice(headerEnd + 4, next - 2); // strip trailing CRLF
    const name = (headers.match(/name="([^"]*)"/i) || [])[1];
    const filename = (headers.match(/filename="([^"]*)"/i) || [])[1];
    if (filename !== undefined) {
      if (filename) files.push({ field: name, filename: filename.split(/[\\/]/).pop(), data });
    } else if (name) {
      fields[name] = data.toString('utf8');
    }
    pos = next;
  }
  return { fields, files };
}

async function readJson(req, limitBytes = 64 * 1024) {
  const body = await readBody(req, limitBytes);
  if (!body.length) return {};
  try { return JSON.parse(body.toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}

module.exports = { parseMultipart, readJson, readBody };
