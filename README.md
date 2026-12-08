# Lost & Found Station — Live Campus Recovery Platform

A real, working, hackathon-ready campus Lost & Found system built around the library desk as the trusted handover and response hub.

**Live persistent SQLite database. Two-way student ↔ library responses. Hardened staff-only security. Zero external dependencies.**

---

## Start the Live Website (30 seconds)

1. Run **`npm start`** (or double-click **`start.bat`** on Windows, or run `node server.js`).
2. Open **`http://localhost:3000`** (or the Campus LAN IP printed in your terminal so phones on the same Wi-Fi can connect live).
3. Look in your terminal (or `data/SETUP_TOKEN.txt`) for your **one-time Setup Code**.
4. Open **Library desk** (`#/staff`) and create your secure Library Administrator account with that Setup Code.
   - Once created, setup permanently locks so no outsider can register an admin account.

---

## Key Features

### For Students (No Account Needed)
- **Post Lost Item (`#/lost`)**: Describe what you lost, mark urgent items (ID cards, exam calculators, keys), upload a reference photo, and get an 8-character secret tracking code (`LR-001` + secret code).
- **Instant Smart Matching**: Automatically scans items already held at the library and highlights likely matches immediately.
- **Report Found Item (`#/report`)**: Get a reference tag (`LF-001`), print the tag, and drop the item at the library desk.
- **Live Board (`#/found`)**: Switch between **Found at library** and **Missing / Lost requests** (personal details are never public).
- **Track & Two-Way Replies (`#/track`)**: Track claims or lost reports by secret code, see real-time updates via Server-Sent Events (SSE), read Library Staff responses, and reply back.

### For Library Staff (`#/staff`)
- **Two-Way Library Responses**: Reply directly to students' lost item posts, link matching found items (`LF-xxx`), and send review notes when approving or rejecting claims.
- **Verified Collection Handover**: Staff must enter the claimant's claim code before marking a `Ready to collect` item as returned.
- **Smart Inventory Matching**: Automatically suggests matching lost requests when items are logged.
- **CSV Export**: Formula-safe CSV export (`CWE-1236` protected).
- **Security & Backups Tab**:
  - Live SQLite WAL integrity monitor (`PRAGMA quick_check`).
  - Automatic rolling SQLite snapshot backups (`data/backups/`) + one-click snapshot & full JSON archive download.
  - Built-in **2FA Authenticator (TOTP)** support.
  - Staff account creation & instant access revocation (`admin` only).
  - Real-time **Security & Audit Log** displaying blocked unauthorized access, CSRF blocks, and brute-force lockouts.

---

## Security Architecture

- **No hardcoded passwords**: No passcode is shipped in `config.js` or any client JS file.
- **Password hashing**: `scrypt` with per-user 16-byte random salt and `crypto.timingSafeEqual`.
- **Sessions & CSRF**: `HttpOnly; SameSite=Strict` cookies storing SHA-256 hashes server-side + per-session `X-CSRF-Token` + `X-LFS-Request` verification.
- **Brute-force & Rate Limiting**: Automatic 15-minute lockout after 5 failed password/2FA attempts + per-IP rate limiting on tracking, public writes, and auth routes.
- **Upload & Payload Security**: Raster magic-byte inspection on uploaded photos (blocking SVG/HTML/script payloads) and strict static file allowlisting (blocking `/data`, `/lib`, `/server.js`, and path traversal).

---

## Running Automated Tests

```bash
npm test
```

Runs the `node:test` suite verifying security protections, 2FA TOTP, brute-force lockout, SQLite persistence across restarts, backup integrity, and end-to-end lost/found/claim/response workflows.

---

## Optional Static + Supabase Mode

If you want to host statically on Netlify/Cloudflare Pages instead of the Node.js Campus Server:
1. Run the updated `supabase/schema.sql` in Supabase SQL Editor.
2. Create your staff user in Supabase Auth and insert their `user_id` into `public.staff_users` (enforced by `public.is_library_staff()`).
3. Put `SUPABASE_URL` and `SUPABASE_ANON_KEY` in `config.js`.
