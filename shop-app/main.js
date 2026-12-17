// PrintQR Shop — Windows desktop app.
// Shows the owner dashboard from the server, keeps running in the tray,
// shows notifications for new jobs, and prints approved jobs silently.
const { app, BrowserWindow, ipcMain, Notification, Tray, Menu, shell, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');

const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function writeSettings(patch) {
  const s = { ...readSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
  return s;
}
// A server address saved in settings (e.g. by support staff) overrides config.json
const serverUrl = () => (readSettings().serverUrl || config.serverUrl).replace(/\/$/, '');

let win = null, tray = null, quitting = false;
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required'); // allow the new-job sound

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => showWindow());

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1200, height: 820, minWidth: 380, minHeight: 500,
    title: 'PrintQR Shop', icon: path.join(__dirname, 'assets', 'icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  loadDashboard();

  // If the server can't be reached, show a friendly offline page that retries
  win.webContents.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3) win.loadFile(path.join(__dirname, 'offline.html'));
  });
  // Links: same server opens inside the app (e.g. PDF preview), others in the normal browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(serverUrl() + '/')) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, width: 900, height: 1000 } };
    // Razorpay checkout may open bank / card verification pages in a popup
    if (/^https:\/\/([a-z0-9-]+\.)*razorpay\.com\//.test(url)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, width: 600, height: 800 } };
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(serverUrl() + '/') && !url.startsWith('file://')) { e.preventDefault(); shell.openExternal(url); }
  });
  // Closing the window keeps the app running in the tray so jobs still arrive
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault(); win.hide();
      if (!readSettings().trayHintShown) {
        new Notification({ title: 'PrintQR is still running', body: 'You will still get new print jobs. Right-click the tray icon to quit.' }).show();
        writeSettings({ trayHintShown: true });
      }
    }
  });
  win.on('closed', () => { win = null; });
}
const loadDashboard = () => win && win.loadURL(serverUrl() + '/owner');

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('PrintQR Shop');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open PrintQR', click: showWindow },
    { label: 'Start with Windows', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
      click: (m) => app.setLoginItemSettings({ openAtLogin: m.checked }) },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
}

// ---------------- printing ----------------
async function download(url, token) {
  if (!url.startsWith(serverUrl() + '/api/owner/jobs/')) throw new Error('Blocked: unexpected file address');
  const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
  if (!res.ok) throw new Error(res.status === 410 ? 'The file was already deleted' : 'Could not download the file (' + res.status + ')');
  const file = path.join(os.tmpdir(), `printqr-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

function printPdf(file, { printer, copies, color, duplex }) {
  copies = Math.max(1, Math.min(500, Math.floor(copies || 1)));
  if (process.platform === 'win32') {
    // pdf-to-printer uses a bundled SumatraPDF to print silently
    const ptp = require('pdf-to-printer');
    return ptp.print(file, {
      printer: printer || undefined, copies, monochrome: !color,
      side: duplex ? 'duplexlong' : 'simplex', scale: 'fit',
    });
  }
  // macOS / Linux (useful for testing): CUPS "lp"
  const args = ['-n', String(copies), '-o', duplex ? 'sides=two-sided-long-edge' : 'sides=one-sided', '-o', 'fit-to-page'];
  if (!color) args.push('-o', 'ColorModel=Gray');
  if (printer) args.push('-d', printer);
  args.push(file);
  return new Promise((resolve, reject) => execFile('lp', args, (err, out, errOut) => err ? reject(new Error(errOut || err.message)) : resolve()));
}

ipcMain.handle('print-job', async (e, job) => {
  let file;
  try {
    file = await download(String(job.url), String(job.token));
    await printPdf(file, job);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  } finally {
    // Give the spooler a moment to read the file, then delete it
    if (file) setTimeout(() => fs.rm(file, { force: true }, () => {}), 60_000);
  }
});

ipcMain.handle('print-test-page', async (e, printer) => {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      `<body style="font-family:sans-serif;text-align:center;padding-top:120px"><h1>PrintQR test page</h1><p>Printer: ${String(printer || 'default').replace(/[<>&]/g, '')}</p><p>${new Date().toLocaleString()}</p><p>If you can read this, printing works.</p></body>`));
    await new Promise((resolve, reject) => w.webContents.print({ silent: true, deviceName: printer || '' }, (ok, why) => ok ? resolve() : reject(new Error(why))));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally { w.destroy(); }
});

ipcMain.handle('get-printers', async () => {
  const list = win ? await win.webContents.getPrintersAsync() : [];
  return list.map((p) => ({ name: p.name, isDefault: !!p.isDefault }));
});
ipcMain.handle('get-settings', () => readSettings());
ipcMain.handle('set-settings', (e, patch) => {
  const allowed = {};
  for (const k of ['bwPrinter', 'colorPrinter', 'autoPrint']) if (k in patch) allowed[k] = patch[k];
  return writeSettings(allowed);
});
ipcMain.handle('notify', (e, title, body) => {
  const n = new Notification({ title: String(title), body: String(body), icon: path.join(__dirname, 'assets', 'icon.png') });
  n.on('click', showWindow);
  n.show();
  if (win && !win.isFocused()) win.flashFrame(true);
});
ipcMain.handle('retry', () => loadDashboard());

app.whenReady().then(() => {
  if (process.platform === 'win32') app.setAppUserModelId('app.printqr.shop'); // needed for Windows notifications
  if (!readSettings().loginItemSet) { app.setLoginItemSettings({ openAtLogin: true }); writeSettings({ loginItemSet: true }); }
  createWindow();
  createTray();
});
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { /* keep running in tray */ });
