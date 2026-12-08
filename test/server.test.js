"use strict";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const vm = require("node:vm");
const { DatabaseSync } = require("node:sqlite");
const { createApp } = require("../server");

function makeTotp(secretBase32) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of secretBase32) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const key = Buffer.from(out);
  const step = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  let tmp = BigInt(step);
  for (let i = 7; i >= 0; i -= 1) {
    buf[i] = Number(tmp & 0xffn);
    tmp >>= 8n;
  }
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(bin % 1000000).padStart(6, "0");
}

function todayLocal() {
  const now = new Date();
  return (
    now.getFullYear() +
    "-" +
    String(now.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(now.getDate()).padStart(2, "0")
  );
}

// Valid 1x1 PNG data URL (real PNG header bytes)
const VALID_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function req(baseUrl, pathname, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.csrf) headers["X-CSRF-Token"] = opts.csrf;
  if (opts.method && opts.method !== "GET" && !opts.omitXHeader) {
    headers["X-LFS-Request"] = "1";
  }
  if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(baseUrl + pathname, {
    method: opts.method || "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  });
  let data = null;
  const text = await res.text();
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  const setCookie = res.headers.get("set-cookie");
  return { status: res.status, headers: res.headers, data, setCookie };
}

function extractCookie(setCookieHeader) {
  if (!setCookieHeader) return "";
  return setCookieHeader.split(";")[0];
}

describe("Lost & Found Station — Security, Persistence, and Live Workflow", () => {
  let tmpDir;
  let app;
  let baseUrl;
  let setupToken;
  let adminCookie;
  let adminCsrf;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lfs-test-"));
    app = createApp({ dataDir: tmpDir, libraryName: "Test Library" });
    setupToken = app.db.setupToken;
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    const addr = app.server.address();
    baseUrl = "http://127.0.0.1:" + addr.port;
  });

  after(async () => {
    if (app) await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("Static file allowlist blocks sensitive files and path traversal", async () => {
    const blocked = [
      "/server.js",
      "/package.json",
      "/lib/db.js",
      "/data/lost_found.sqlite",
      "/data/SETUP_TOKEN.txt",
      "/supabase/schema.sql",
      "/README.md",
      "/../package.json"
    ];
    for (const p of blocked) {
      const r = await req(baseUrl, p);
      assert.ok(r.status === 403 || r.status === 404, "Expected blocked for " + p + ", got " + r.status);
    }
    const home = await req(baseUrl, "/");
    assert.equal(home.status, 200);
    assert.ok(String(home.data).includes("Lost &amp; Found"));
    assert.equal(home.headers.get("x-frame-options"), "DENY");
    assert.equal(home.headers.get("x-content-type-options"), "nosniff");
  });

  test("Unauthenticated hacker cannot access library staff routes or setup without token", async () => {
    const dash = await req(baseUrl, "/api/staff/dashboard");
    assert.equal(dash.status, 401);

    const forged = await req(baseUrl, "/api/staff/items", { cookie: "lfs_staff_session=forged-hacker-token" });
    assert.equal(forged.status, 401);

    const badSetup = await req(baseUrl, "/api/auth/setup", {
      method: "POST",
      body: {
        setup_code: "WRONGCODE",
        display_name: "Hacker",
        email: "hacker@evil.test",
        password: "HackerPassword123"
      }
    });
    assert.equal(badSetup.status, 403);
    assert.equal(badSetup.data.code, "INVALID_SETUP_CODE");
  });

  test("Initial admin setup succeeds with one-time code and permanently locks setup afterwards", async () => {
    const setupRes = await req(baseUrl, "/api/auth/setup", {
      method: "POST",
      body: {
        setup_code: setupToken,
        display_name: "Head Librarian",
        email: "librarian@campus.edu",
        password: "LibraryStrongPassword2026"
      }
    });
    assert.equal(setupRes.status, 201);
    adminCookie = extractCookie(setupRes.setCookie);
    adminCsrf = setupRes.data.data.csrfToken;
    assert.ok(adminCookie.startsWith("lfs_staff_session="));
    assert.ok(adminCsrf.length > 10);

    // Setup token file should be auto-deleted
    assert.equal(fs.existsSync(path.join(tmpDir, "SETUP_TOKEN.txt")), false);

    // Second setup attempt must be blocked even with old code
    const secondSetup = await req(baseUrl, "/api/auth/setup", {
      method: "POST",
      body: {
        setup_code: setupToken,
        display_name: "Attacker",
        email: "attacker@evil.test",
        password: "AttackerPassword123"
      }
    });
    assert.equal(secondSetup.status, 403);
    assert.equal(secondSetup.data.code, "SETUP_ALREADY_DONE");
  });

  test("CSRF protection blocks mutating staff actions without valid X-CSRF-Token or X-LFS-Request", async () => {
    const noCsrf = await req(baseUrl, "/api/staff/security/backup", {
      method: "POST",
      cookie: adminCookie,
      body: {}
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.data.code, "CSRF_INVALID");

    const noXHeader = await req(baseUrl, "/api/report", {
      method: "POST",
      omitXHeader: true,
      body: { title: "Test" }
    });
    assert.equal(noXHeader.status, 403);
    assert.equal(noXHeader.data.code, "CSRF_HEADER_REQUIRED");
  });

  test("Rejects malicious SVG/script photo payloads and validates real PNG photos", async () => {
    const evilPhoto = "data:image/svg+xml;base64," + Buffer.from("<svg onload=alert(1)></svg>").toString("base64");
    const r1 = await req(baseUrl, "/api/report", {
      method: "POST",
      body: {
        category: "bottle",
        title: "Black bottle",
        description: "Matte black steel bottle found near Lab 1",
        location: "Laboratory",
        found_date: todayLocal(),
        photo: evilPhoto
      }
    });
    assert.equal(r1.status, 400);
    assert.equal(r1.data.code, "INVALID_PHOTO");

    const fakePng = "data:image/png;base64," + Buffer.from("<script>alert(1)</script>").toString("base64");
    const r2 = await req(baseUrl, "/api/report", {
      method: "POST",
      body: {
        category: "bottle",
        title: "Black bottle",
        description: "Matte black steel bottle found near Lab 1",
        location: "Laboratory",
        found_date: todayLocal(),
        photo: fakePng
      }
    });
    assert.equal(r2.status, 400);
    assert.equal(r2.data.code, "INVALID_PHOTO");
  });

  test("Full end-to-end Lost Item + Found Item + Smart Match + Library Response + Claim + Verified Handover", async () => {
    // 1. Student posts a Lost Item
    const lostPost = await req(baseUrl, "/api/lost", {
      method: "POST",
      body: {
        category: "calculator",
        title: "Casio fx-991ES Plus Calculator",
        description: "Silver scientific calculator with a small blue star sticker on the back cover",
        location: "Laboratory",
        lost_date: todayLocal(),
        urgency: "urgent",
        reporter_name: "Aarav Sharma",
        reporter_contact: "+91 98765 43210",
        photo: VALID_PNG_DATA_URL
      }
    });
    assert.equal(lostPost.status, 201);
    const lostRef = lostPost.data.data.lost_ref;
    const lostTrackCode = lostPost.data.data.track_code;
    assert.equal(lostRef, "LR-001");
    assert.equal(lostTrackCode.length, 8);

    // 2. Public lost board hides private reporter details & secret track_code
    const pubLost = await req(baseUrl, "/api/public/lost");
    assert.equal(pubLost.status, 200);
    assert.equal(pubLost.data.data.length, 1);
    assert.equal(pubLost.data.data[0].reporter_name, undefined);
    assert.equal(pubLost.data.data[0].reporter_contact, undefined);
    assert.equal(pubLost.data.data[0].track_code, undefined);

    // 3. Finder reports Found Item (hidden until library staff receive it)
    const foundPost = await req(baseUrl, "/api/report", {
      method: "POST",
      body: {
        category: "calculator",
        title: "Casio Scientific Calculator",
        description: "Silver Casio calculator found near Lab bench 4",
        location: "Laboratory",
        found_date: todayLocal(),
        finder_name: "Priya",
        finder_contact: "+91 91234 56789",
        photo: VALID_PNG_DATA_URL
      }
    });
    assert.equal(foundPost.status, 201);
    const itemId = foundPost.data.data.item_id;
    const itemRef = foundPost.data.data.ref;
    assert.equal(itemRef, "LF-001");

    let pubItems = await req(baseUrl, "/api/public/items");
    assert.equal(pubItems.data.data.length, 0);

    // 4. Library receives LF-001 -> appears on public board (without finder info)
    const recvRes = await req(baseUrl, "/api/staff/items/" + itemId + "/receive", {
      method: "POST",
      cookie: adminCookie,
      csrf: adminCsrf,
      body: {}
    });
    assert.equal(recvRes.status, 200);

    pubItems = await req(baseUrl, "/api/public/items");
    assert.equal(pubItems.data.data.length, 1);
    assert.equal(pubItems.data.data[0].finder_name, undefined);
    assert.equal(pubItems.data.data[0].finder_contact, undefined);

    // 5. Staff views lost reports -> sees smart match LF-001 and responds!
    const staffLost = await req(baseUrl, "/api/staff/lost", { cookie: adminCookie });
    assert.equal(staffLost.status, 200);
    assert.equal(staffLost.data.data[0].suggested_matches[0].ref, "LF-001");
    const lostId = staffLost.data.data[0].id;

    const libReply = await req(baseUrl, "/api/staff/lost/" + lostId + "/respond", {
      method: "POST",
      cookie: adminCookie,
      csrf: adminCsrf,
      body: {
        status: "matched",
        matched_item_ref: "LF-001",
        message: "We received a matching Casio calculator (LF-001) at Central Library Desk!"
      }
    });
    assert.equal(libReply.status, 200);

    // 6. Looking up by public LR-001 shows status only, NOT private thread
    const lockedTrack = await req(baseUrl, "/api/track/lost/" + lostRef);
    assert.equal(lockedTrack.status, 200);
    assert.equal(lockedTrack.data.data.unlocked, false);
    assert.equal(lockedTrack.data.data.messages.length, 0);

    // 7. Looking up by secret track_code unlocks library messages & matched item
    const openTrack = await req(baseUrl, "/api/track/lost/" + lostTrackCode);
    assert.equal(openTrack.status, 200);
    assert.equal(openTrack.data.data.unlocked, true);
    assert.equal(openTrack.data.data.matched_item.ref, "LF-001");
    assert.equal(openTrack.data.data.messages.length, 1);
    assert.ok(openTrack.data.data.messages[0].message.includes("LF-001"));

    // 8. Owner replies back to library
    const ownerReply = await req(baseUrl, "/api/track/lost/" + lostTrackCode + "/reply", {
      method: "POST",
      body: { message: "Thank you! Submitting my claim now and coming after class." }
    });
    assert.equal(ownerReply.status, 200);
    assert.equal(ownerReply.data.data.messages.length, 2);

    // 9. Owner submits claim -> Staff approves with response -> Verified collection
    const claimRes = await req(baseUrl, "/api/claims", {
      method: "POST",
      body: {
        ref: "LF-001",
        name: "Aarav Sharma",
        contact: "+91 98765 43210",
        proof: "Blue star sticker on the back cover and initials AS inside battery lid."
      }
    });
    assert.equal(claimRes.status, 201);
    const claimId = claimRes.data.data.claim_id;
    const claimCode = claimRes.data.data.claim_code;

    const approveRes = await req(baseUrl, "/api/staff/claims/" + claimId + "/review", {
      method: "POST",
      cookie: adminCookie,
      csrf: adminCsrf,
      body: {
        decision: "approved",
        staff_response: "Sticker verified! Collect at Counter 1 today before 5 PM."
      }
    });
    assert.equal(approveRes.status, 200);

    const claimTrack = await req(baseUrl, "/api/track/claim/" + claimCode);
    assert.equal(claimTrack.data.data.claim_status, "approved");
    assert.ok(claimTrack.data.data.staff_response.includes("Counter 1"));

    // Wrong claim code MUST fail handover
    const wrongHandover = await req(baseUrl, "/api/staff/items/" + itemId + "/return", {
      method: "POST",
      cookie: adminCookie,
      csrf: adminCsrf,
      body: { claim_code: "WRONG999" }
    });
    assert.equal(wrongHandover.status, 400);
    assert.equal(wrongHandover.data.code, "CLAIM_CODE_MISMATCH");

    // Correct claim code succeeds
    const goodHandover = await req(baseUrl, "/api/staff/items/" + itemId + "/return", {
      method: "POST",
      cookie: adminCookie,
      csrf: adminCsrf,
      body: { claim_code: claimCode }
    });
    assert.equal(goodHandover.status, 200);
    assert.equal(goodHandover.data.data.status, "returned");
  });

  test("2FA TOTP enforcement + Brute-force account lockout + Staff role checks", async () => {
    // Admin creates a non-admin staff user
    const createStaff = await req(baseUrl, "/api/staff/users", {
      method: "POST",
      cookie: adminCookie,
      csrf: adminCsrf,
      body: {
        display_name: "Desk Assistant",
        email: "assistant@campus.edu",
        password: "AssistantPass2026",
        role: "staff"
      }
    });
    assert.equal(createStaff.status, 201);

    // Enable 2FA on admin account
    const start2fa = await req(baseUrl, "/api/staff/security/2fa/start", {
      method: "POST",
      cookie: adminCookie,
      csrf: adminCsrf,
      body: {}
    });
    assert.equal(start2fa.status, 200);
    const secret = start2fa.data.data.secret;
    const validTotp = makeTotp(secret);

    const enable2fa = await req(baseUrl, "/api/staff/security/2fa/enable", {
      method: "POST",
      cookie: adminCookie,
      csrf: adminCsrf,
      body: { code: validTotp }
    });
    assert.equal(enable2fa.status, 200);

    // Login without 2FA fails with TOTP_REQUIRED
    const loginNo2fa = await req(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { email: "librarian@campus.edu", password: "LibraryStrongPassword2026" }
    });
    assert.equal(loginNo2fa.status, 401);
    assert.equal(loginNo2fa.data.code, "TOTP_REQUIRED");

    // Login with valid 2FA succeeds
    const loginWith2fa = await req(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { email: "librarian@campus.edu", password: "LibraryStrongPassword2026", totp_code: makeTotp(secret) }
    });
    assert.equal(loginWith2fa.status, 200);

    // Brute-force 5 wrong passwords locks the assistant account
    for (let i = 0; i < 5; i += 1) {
      const bad = await req(baseUrl, "/api/auth/login", {
        method: "POST",
        body: { email: "assistant@campus.edu", password: "WrongPassword99" }
      });
      assert.equal(bad.status, 401);
    }
    const locked = await req(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { email: "assistant@campus.edu", password: "AssistantPass2026" }
    });
    assert.equal(locked.status, 429);
    assert.equal(locked.data.code, "ACCOUNT_LOCKED");
  });

  test("Data persistence across server restart and verified SQLite backup snapshots", async () => {
    const snapRes = await req(baseUrl, "/api/staff/security/backup", {
      method: "POST",
      cookie: adminCookie,
      csrf: adminCsrf,
      body: {}
    });
    assert.equal(snapRes.status, 201);
    const snapPath = path.join(tmpDir, "backups", snapRes.data.data.name);
    assert.ok(fs.existsSync(snapPath));

    // Verify backup SQLite integrity directly
    const bakDb = new DatabaseSync(snapPath);
    const check = bakDb.prepare("PRAGMA quick_check").get();
    assert.equal(check.quick_check, "ok");
    const itemCount = bakDb.prepare("SELECT COUNT(*) AS c FROM items").get().c;
    assert.equal(itemCount, 1);
    bakDb.close();

    // Restart server against same dataDir and verify all records persisted
    await app.close();
    app = createApp({ dataDir: tmpDir, libraryName: "Test Library" });
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    baseUrl = "http://127.0.0.1:" + app.server.address().port;

    const pubItems = await req(baseUrl, "/api/public/items");
    assert.equal(pubItems.status, 200);
    assert.equal(pubItems.data.data.length, 1);
    assert.equal(pubItems.data.data[0].status, "returned");

    const pubLost = await req(baseUrl, "/api/public/lost");
    assert.equal(pubLost.status, 200);
    assert.equal(pubLost.data.data.length, 1);
    assert.equal(pubLost.data.data[0].matched_item_ref, "LF-001");
  });

  test("Frontend data.js neutralizes CSV formula injection", () => {
    const dataJs = fs.readFileSync(path.join(__dirname, "..", "js", "data.js"), "utf8");
    const sandbox = { window: {} };
    vm.runInNewContext(dataJs, sandbox);
    const D = sandbox.window.LFS_DATA;
    assert.equal(D.csvEscape("=CMD()"), "\"'=CMD()\"");
    assert.equal(D.csvEscape("+1+1"), "\"'+1+1\"");
    assert.equal(D.csvEscape("@SUM(A1)"), "\"'@SUM(A1)\"");
    assert.equal(D.csvEscape("Black Bottle"), "Black Bottle");
  });
});
