# PrintQR: QR printing for xerox shops

Customers scan the shop's QR code, enter their name, upload a file and see the price straight away. The shop owner gets a notification, approves the job, and it prints on the shop's printer.

```
Customer phone ──scan QR──▶  Customer web page  ──upload──▶  Cloud server  ──live update──▶  Shop app (Windows)
   (no install)              /s/SHOPCODE                     pages + price                   approve ▶ printer
        ▲                                                         │
        └──────────── live status: Waiting ▶ Printing ▶ Ready ────┘
```

## What's in this folder

| Folder | What it is |
|---|---|
| `server/` | Cloud server (Node.js): shop accounts, prices, file uploads, page counting, price calculation, print jobs, live updates, auto-delete of files. It also serves the customer page and the owner dashboard. |
| `server/public/customer.*` | Page the customer sees after scanning the QR. It handles upload, page range, B&W or colour, single or double side, copies, the live price, the token number and live status. |
| `server/public/owner.*` | Shop owner dashboard: sign-up and login, prices, QR poster (print or download), jobs list with preview, approve or reject, editable price, and today's earnings. Works in a browser and inside the Windows app. |
| `shop-app/` | Windows desktop app (Electron). It opens the dashboard, keeps running in the tray, shows Windows notifications, lets the owner choose separate B&W and colour printers, and **prints approved jobs silently**. |

## Features

- **Onboarding**: the owner enters shop details, a mobile number, a password and prices, and instantly gets a unique QR, e.g. `https://print.yourdomain.com/s/K7PM42`.
- **Automatic pricing**: the server counts pages (PDF directly; photos are 1 page each; Word files are converted to PDF with LibreOffice and then counted).
  - Owner-set rates for B&W and colour, single side (per page) and double side (per sheet).
  - Minimum charge, plus a bulk B&W discount.
  - The customer sees the full breakdown before sending, e.g. `3 sheets (6 pages, both sides) × 2 copies × ₹3 = ₹18`.
  - **The server recalculates the price itself**, so customers can't change it. The owner can still edit it before approving.
- **Live updates**: new jobs reach the shop instantly with a sound and a notification, and the customer's phone shows status changes live.
- **Printing**: Approve sends the job to the right printer with the right copies, duplex and colour settings. If printing fails the job is marked "Print failed" with a Retry button.
- **Privacy**: files are deleted 30 minutes after printing or rejection, unused uploads after 1 hour, and anything left after 24 hours.
- **Protection**: per-file size limit, file-type checks on the actual file contents, rate limits per IP, hashed passwords, signed login tokens, and secret per-job links for customers.
- Daily token numbers (#1, #2, …) per shop; customers can cancel while a job is waiting; the shop can pause with "Accepting prints".

---

## 1. Run it on your computer (5 minutes)

You need **Node.js 22.5 or newer** (https://nodejs.org).

```bash
cd server
npm install
npm start
```

Open http://localhost:8080/owner, create a shop, then open the QR link (shown under the QR poster) in another window or on your phone to act as the customer.

For a phone on the same Wi-Fi to reach it, set `PUBLIC_URL=http://YOUR-PC-IP:8080` in `server/.env` so the QR points to your PC.

Run the price tests with `npm test`.

## 2. Put the server online (production)

You need a small Linux server (VPS, 1 GB RAM is enough to start; AWS Lightsail, DigitalOcean, Hetzner and similar all work) and a domain.

1. Point a domain such as `print.yourdomain.com` to the server's IP (an A record).
2. Copy the `server/` folder to the server, then:
   ```bash
   cp .env.example .env      # set PUBLIC_URL and APP_SECRET
   nano Caddyfile            # put your domain on the first line
   docker compose up -d
   ```
3. Caddy gets the HTTPS certificate automatically. Open `https://print.yourdomain.com/owner`.

The Docker image includes LibreOffice and Indian-language fonts, so Word files convert correctly. All data lives in the `appdata` volume; back it up.

> Important: set `PUBLIC_URL` **before** shops print their QR posters. The QR contains this address.

## 3. Build the Windows app (.exe installer)

**Easiest:** on a Windows PC with Node.js installed, double-click `shop-app\build-exe.bat`. It asks for your server address, builds the installer and opens the folder with `PrintQR-Setup.exe`.

**No Windows PC?** Push this folder to GitHub, open **Actions → Build Windows app → Run workflow**, enter the server address, and download `PrintQR-Setup` from the finished run.

**Manual way:**

```bash
cd shop-app
# set your live server address
notepad config.json        # { "serverUrl": "https://print.yourdomain.com" }
npm install
npm start                  # try it
npm run dist               # builds dist/PrintQR-Setup.exe
```

**Make the Download for Windows button work:** create a **public** GitHub repository (e.g. `printqr-download`), open **Releases → Draft a new release**, attach `PrintQR-Setup.exe` and publish. Then set this in `server/.env` and restart:
```
WINDOWS_DOWNLOAD_URL=https://github.com/YOUR-USER/printqr-download/releases/latest/download/PrintQR-Setup.exe
```
The server downloads the installer from that link, keeps its own copy, and serves it from your site: shop owners click **Download for Windows** and the file downloads straight from your domain. It checks for a newer release every hour (`DOWNLOAD_CHECK_MINUTES`). (Alternatively, put the file at `server/public/download/PrintQR-Setup.exe` before building the server.)

What the app does:
- Opens the owner dashboard and remembers the login.
- Starts with Windows and stays in the system tray when closed, so jobs keep arriving.
- **Printers** tab: choose the B&W printer and the colour printer, turn auto-print on or off, and print a test page.
- On **Approve and print** it downloads the job PDF and prints it silently using the bundled SumatraPDF (via `pdf-to-printer`), with copies, duplex and colour or monochrome set. The temporary file is deleted afterwards.

Owners without the app can use the dashboard in any browser. There they press **Open PDF to print** and then **Mark as printed**.

---

## Subscriptions (charging shops)

- Every new shop gets a **free trial** (`TRIAL_DAYS`, default 30).
- Shops pay **monthly** (`PRICE_MONTHLY`) or **yearly** (`PRICE_YEARLY`) from the **Subscription** tab in their dashboard.
- **7 days before** the trial or plan ends, the owner sees a yellow "Renew now" banner.
- When it ends there is a **grace period** (`GRACE_DAYS`, default 3) with a red banner. After that, **customers can't send new prints** until the shop renews. Customers only see "not accepting online prints right now". The owner can still log in, see old jobs and pay.
- Paying early never loses days: new time is added after the current end date.

**Two ways to get paid:**
1. **Manual UPI** (works immediately): set `PAY_UPI_ID` and `SUPPORT_PHONE`. Owners see a UPI QR for the exact amount and a "Send screenshot on WhatsApp" button. You then click **Add payment** on the admin page.
2. **Razorpay** (automatic): set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`. Owners pay by UPI, card or netbanking, and the plan extends instantly. Add a webhook in Razorpay pointing to `https://YOUR-DOMAIN/api/billing/webhook` with the event `order.paid`.

**Admin page:** `https://YOUR-DOMAIN/admin` (set `ADMIN_PASSWORD`). From there you can:
- See every shop's status, days left, jobs in the last 30 days and whether the app is open.
- Add a payment (monthly, yearly or free days) and set a special price (e.g. the ₹199 launch offer).
- Change the trial end date, pause a shop, and keep private notes.
- See revenue this month and in total.

## API (for future mobile apps)

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/api/shops/register` | owner | Create shop → `{token, shop, qr_url}` |
| POST | `/api/shops/login` | owner | Mobile + password → token |
| GET / PUT | `/api/me` | owner | Shop details, prices, accepting on/off |
| GET | `/api/shops/:code` | public | Shop name, prices, online status |
| GET | `/api/shops/:code/qr.svg` | public | QR image |
| POST | `/api/shops/:code/uploads` | customer | Upload file(s) → id + page count |
| POST | `/api/shops/:code/jobs` | customer | Create job → token number, price, secret key |
| GET | `/api/jobs/:id?key=` | customer | Job status |
| GET | `/api/jobs/:id/events?key=` | customer | Live status (Server-Sent Events) |
| POST | `/api/jobs/:id/cancel?key=` | customer | Cancel while waiting |
| GET | `/api/owner/jobs` | owner | Jobs + today's totals |
| GET | `/api/owner/events?token=` | owner | Live new jobs (Server-Sent Events) |
| GET | `/api/owner/jobs/:id/file` | owner | Print-ready PDF |
| POST | `/api/owner/jobs/:id/approve` · `reject` · `printing` · `done` · `failed` | owner | Change status |

Owner calls use the header `Authorization: Bearer <token>`.

## Before launching to many shops (recommended next steps)

1. **OTP login by SMS**: replace the password with an OTP (MSG91, Twilio or Firebase Auth). Hook it into `/api/shops/register` and `/login`.
2. **UPI payment before printing** (optional): add Razorpay or Cashfree checkout on the customer page before the job is sent.
3. **Your subscription billing**: a `plan` and `paid_until` column on `shops`, checked when jobs are created.
4. **Code signing** for the Windows installer, so Windows SmartScreen doesn't warn shop owners. Buy a code-signing certificate and add it to electron-builder.
5. **Auto-update** for the Windows app with `electron-updater`.
6. **Scaling**: one server handles many shops. Past a few hundred active shops, move files to S3 or Cloudflare R2 and the database to PostgreSQL.

## Project structure

```
server/
  src/server.js      routes, rate limits, static pages, cleanup timer
  src/db.js          SQLite tables (shops, uploads, jobs)
  src/files.js       file type check, image/Word → PDF, page count, page-range PDF
  src/events.js      live updates (Server-Sent Events)
  src/auth.js        password hashing, login tokens, shop codes
  src/multipart.js   file upload parsing
  shared/pricing.js  price calculator used by BOTH server and customer page
  public/            customer page, owner dashboard, home page
  vendor/qrcode/     QR encoder (Apache-2.0, from qrcode-terminal)
  public/vendor/     PDF.js for previews (Apache-2.0)
shop-app/
  main.js            window, tray, notifications, silent printing
  preload.js         safe bridge: window.desktop.*
```
