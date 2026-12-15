// File handling: detect type, convert everything to PDF, count pages, build the print PDF.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { PDFDocument } = require('pdf-lib');
const config = require('./config');

fs.mkdirSync(config.filesDir, { recursive: true });

const A4 = [595.28, 841.89];

function detectKind(buf, filename) {
  const ext = path.extname(filename || '').toLowerCase();
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  const isOle = buf.slice(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  if (isZip && ['.docx', '.pptx', '.odt'].includes(ext)) return 'office';
  if (isOle && ['.doc', '.ppt'].includes(ext)) return 'office';
  return null;
}

async function imageToPdf(buf, kind) {
  const doc = await PDFDocument.create();
  const img = kind === 'jpg' ? await doc.embedJpg(buf) : await doc.embedPng(buf);
  // Landscape images go on a landscape page
  const landscape = img.width > img.height;
  const [W, H] = landscape ? [A4[1], A4[0]] : A4;
  const margin = 18;
  const scale = Math.min((W - margin * 2) / img.width, (H - margin * 2) / img.height);
  const w = img.width * scale, h = img.height * scale;
  const page = doc.addPage([W, H]);
  page.drawImage(img, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
  return Buffer.from(await doc.save());
}

function officeToPdf(buf, filename) {
  return new Promise(async (resolve, reject) => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conv-'));
    const ext = path.extname(filename).toLowerCase();
    const input = path.join(dir, 'input' + ext);
    await fsp.writeFile(input, buf);
    // Separate LibreOffice profile per conversion so several can run at once
    const profile = 'file://' + path.join(dir, 'profile').replace(/\\/g, '/');
    execFile(config.sofficePath,
      ['-env:UserInstallation=' + profile, '--headless', '--convert-to', 'pdf', '--outdir', dir, input],
      { timeout: 90_000 },
      async (err) => {
        try {
          const out = path.join(dir, 'input.pdf');
          if (err || !fs.existsSync(out)) {
            const e = new Error(err && err.code === 'ENOENT'
              ? 'Word files are not supported on this server yet (LibreOffice is not installed)'
              : 'Could not convert this file. Please upload a PDF instead.');
            e.status = 422;
            return reject(e);
          }
          resolve(await fsp.readFile(out));
        } finally {
          fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      });
  });
}

// Returns { kind, pages, pdf } where pdf is a Buffer of a normalised PDF
async function normalise(buf, filename) {
  const kind = detectKind(buf, filename);
  if (!kind) {
    const e = new Error('Only PDF, JPG, PNG or Word files are allowed');
    e.status = 415;
    throw e;
  }
  let pdf;
  if (kind === 'pdf') pdf = buf;
  else if (kind === 'jpg' || kind === 'png') pdf = await imageToPdf(buf, kind);
  else pdf = await officeToPdf(buf, filename);

  let doc;
  try {
    doc = await PDFDocument.load(pdf, { ignoreEncryption: false });
  } catch (err) {
    const e = new Error(/encrypt/i.test(err.message)
      ? 'This PDF is password-protected. Please remove the password and upload again.'
      : 'This file looks damaged and cannot be read');
    e.status = 422;
    throw e;
  }
  const pages = doc.getPageCount();
  if (!pages) throw Object.assign(new Error('The file has no pages'), { status: 422 });
  return { kind, pages, pdf };
}

// Merge uploads into one print-ready PDF. pageList (1-based) applies when there is one file.
async function buildPrintPdf(uploadPaths, pageList) {
  const out = await PDFDocument.create();
  for (const p of uploadPaths) {
    const src = await PDFDocument.load(await fsp.readFile(p));
    const idx = pageList && uploadPaths.length === 1
      ? pageList.map((n) => n - 1)
      : src.getPageIndices();
    const copied = await out.copyPages(src, idx);
    copied.forEach((pg) => out.addPage(pg));
  }
  return Buffer.from(await out.save());
}

const filePath = (name) => path.join(config.filesDir, name);
const removeFile = (p) => p && fsp.rm(p, { force: true }).catch(() => {});

module.exports = { normalise, buildPrintPdf, filePath, removeFile };
