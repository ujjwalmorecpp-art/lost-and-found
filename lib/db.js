"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync, backup: sqliteBackup } = require("node:sqlite");
const sec = require("./security");

const CATEGORIES = new Set([
  "id-card",
  "bottle",
  "calculator",
  "umbrella",
  "lab-coat",
  "electronics",
  "stationery",
  "other"
]);

const LOCATIONS = new Set([
  "Classroom",
  "Laboratory",
  "Library",
  "Canteen",
  "Corridor",
  "Auditorium",
  "Sports ground",
  "Parking area",
  "College office",
  "Other"
]);

const LOST_STATUSES = new Set(["open", "investigating", "matched", "resolved", "closed"]);
const URGENCIES = new Set(["normal", "urgent"]);

function localDateIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return y + "-" + m + "-" + d;
}

function dbError(code, message, status = 400) {
  const err = new Error(message || code);
  err.code = code;
  err.status = status;
  return err;
}

function tokenizeKeywords(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

const STOP_WORDS = new Set([
  "the", "and", "with", "for", "from", "near", "was", "has", "have",
  "this", "that", "lost", "found", "item", "color", "colour", "black", "blue"
]);

class StationDatabase {
  constructor(options = {}) {
    this.dataDir = options.dataDir || path.join(process.cwd(), "data");
    this.dbPath = options.dbPath || path.join(this.dataDir, "lost_found.sqlite");
    this.backupDir = options.backupDir || path.join(this.dataDir, "backups");
    this.setupTokenFile = path.join(this.dataDir, "SETUP_TOKEN.txt");
    this.libraryName = options.libraryName || "Central Library";
    this.setupToken = null;
    this.lastAutoBackupAt = 0;
    this.backupPromise = null;

    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.backupDir, { recursive: true });

    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
    this.initBootstrap();
  }

  initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS staff_users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('admin', 'staff')),
        password_hash TEXT NOT NULL,
        totp_secret TEXT,
        totp_enabled INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT,
        created_at TEXT NOT NULL,
        last_login_at TEXT
      );

      CREATE TABLE IF NOT EXISTS staff_sessions (
        token_hash TEXT PRIMARY KEY,
        csrf_token TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
        ip TEXT NOT NULL,
        user_agent TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        ref TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL CHECK (category IN ('id-card','bottle','calculator','umbrella','lab-coat','electronics','stationery','other')),
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        found_location TEXT NOT NULL,
        found_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_dropoff' CHECK (status IN ('pending_dropoff','available','claim_pending','ready','returned','archived')),
        finder_name TEXT DEFAULT '',
        finder_contact TEXT DEFAULT '',
        staff_notes TEXT DEFAULT '',
        photo TEXT DEFAULT '',
        linked_lost_ref TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        received_at TEXT,
        returned_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS claims (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        claim_code TEXT NOT NULL UNIQUE,
        claimant_name TEXT NOT NULL,
        claimant_contact TEXT NOT NULL,
        proof TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','collected')),
        staff_response TEXT DEFAULT '',
        responded_by TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        reviewed_at TEXT,
        updated_at TEXT NOT NULL,
        collected_at TEXT
      );

      CREATE TABLE IF NOT EXISTS lost_reports (
        id TEXT PRIMARY KEY,
        lost_ref TEXT NOT NULL UNIQUE,
        track_code TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL CHECK (category IN ('id-card','bottle','calculator','umbrella','lab-coat','electronics','stationery','other')),
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        lost_location TEXT NOT NULL,
        lost_date TEXT NOT NULL,
        urgency TEXT NOT NULL DEFAULT 'normal' CHECK (urgency IN ('normal','urgent')),
        photo TEXT DEFAULT '',
        reporter_name TEXT NOT NULL,
        reporter_contact TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','matched','resolved','closed')),
        matched_item_ref TEXT DEFAULT '',
        staff_response TEXT DEFAULT '',
        responded_by TEXT DEFAULT '',
        responded_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS lost_messages (
        id TEXT PRIMARY KEY,
        lost_report_id TEXT NOT NULL REFERENCES lost_reports(id) ON DELETE CASCADE,
        sender_role TEXT NOT NULL CHECK (sender_role IN ('library','owner')),
        sender_name TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS security_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_type TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warn','critical')),
        actor TEXT NOT NULL,
        ip TEXT NOT NULL,
        details TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
      CREATE INDEX IF NOT EXISTS idx_items_created ON items(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_claims_item ON claims(item_id);
      CREATE INDEX IF NOT EXISTS idx_claims_status ON claims(status);
      CREATE INDEX IF NOT EXISTS idx_lost_status ON lost_reports(status);
      CREATE INDEX IF NOT EXISTS idx_lost_created ON lost_reports(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_lost_msgs_report ON lost_messages(lost_report_id, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_sec_events_created ON security_events(created_at DESC);
    `);
  }

  initBootstrap() {
    this.ensureMeta("item_seq", "0");
    this.ensureMeta("lost_seq", "0");

    const countRow = this.db.prepare("SELECT COUNT(*) AS cnt FROM staff_users").get();
    if (countRow.cnt === 0) {
      const envEmail = process.env.LFS_ADMIN_EMAIL && sec.isValidEmail(process.env.LFS_ADMIN_EMAIL)
        ? process.env.LFS_ADMIN_EMAIL.trim().toLowerCase()
        : null;
      const envPass = process.env.LFS_ADMIN_PASSWORD || null;
      if (envEmail && envPass && !sec.validatePasswordStrength(envPass)) {
        const now = new Date().toISOString();
        this.db.prepare(`
          INSERT INTO staff_users (id, email, display_name, role, password_hash, created_at)
          VALUES (?, ?, ?, 'admin', ?, ?)
        `).run(crypto.randomUUID(), envEmail, "Head Librarian", sec.hashPassword(envPass), now);
        this.logSecurityEvent("SETUP_COMPLETED", "info", envEmail, "localhost", "Initial admin seeded from environment.");
        this.cleanupSetupTokenFile();
      } else {
        this.setupToken = sec.generateSafeCode(8);
        this.setMeta("setup_token_hash", sec.sha256Hex(this.setupToken));
        try {
          fs.writeFileSync(
            this.setupTokenFile,
            "Lost & Found Station — One-Time Library Admin Setup Code\n" +
            "========================================================\n" +
            "Setup Code: " + this.setupToken + "\n" +
            "Open the Library Desk (/staff) in your browser and enter this code\n" +
            "to create your own secure Library Admin email and password.\n" +
            "This file is deleted automatically once setup is complete.\n",
            { mode: 0o600 }
          );
        } catch {
          /* ignore file permission nuances on Windows */
        }
      }
    } else {
      this.cleanupSetupTokenFile();
    }
  }

  cleanupSetupTokenFile() {
    this.setupToken = null;
    this.db.prepare("DELETE FROM meta WHERE key = 'setup_token_hash'").run();
    try {
      if (fs.existsSync(this.setupTokenFile)) fs.unlinkSync(this.setupTokenFile);
    } catch {
      /* ignore */
    }
  }

  getMeta(key) {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row ? row.value : null;
  }

  setMeta(key, value) {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
  }

  ensureMeta(key, defaultValue) {
    this.db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(key, String(defaultValue));
  }

  inTx(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* ignore rollback failure */
      }
      throw err;
    }
  }

  nextSeqRef(metaKey, prefix) {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(metaKey);
    const next = (row ? parseInt(row.value, 10) || 0 : 0) + 1;
    this.setMeta(metaKey, String(next));
    return prefix + "-" + String(next).padStart(3, "0");
  }

  uniqueCode(table, column, length = 8) {
    for (let i = 0; i < 25; i += 1) {
      const code = sec.generateSafeCode(length);
      const exists = this.db.prepare("SELECT 1 FROM " + table + " WHERE " + column + " = ?").get(code);
      if (!exists) return code;
    }
    throw dbError("CODE_GENERATION_FAILED", "Could not allocate unique tracking code.", 500);
  }

  logSecurityEvent(eventType, severity, actor, ip, details) {
    this.db.prepare(`
      INSERT INTO security_events (event_type, severity, actor, ip, details, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      String(eventType),
      String(severity || "info"),
      sec.cleanText(actor || "anonymous", 120),
      sec.cleanText(ip || "unknown", 64),
      sec.cleanText(details || "", 400),
      new Date().toISOString()
    );
  }

  isSetupRequired() {
    const countRow = this.db.prepare("SELECT COUNT(*) AS cnt FROM staff_users").get();
    return countRow.cnt === 0;
  }

  /* ------------------------------------------------------------------ */
  /* Auth & Staff Management                                             */
  /* ------------------------------------------------------------------ */

  createInitialAdmin({ setupCode, email, displayName, password, ip }) {
    const cleanEmail = sec.cleanText(email, 120).toLowerCase();
    const cleanName = sec.cleanText(displayName || "Head Librarian", 80);
    const cleanCode = sec.cleanText(setupCode, 32).toUpperCase();

    if (!this.isSetupRequired()) {
      this.logSecurityEvent("UNAUTHORIZED_ACCESS", "critical", cleanEmail || "attacker", ip, "Blocked attempt to re-run initial admin setup.");
      throw dbError("SETUP_ALREADY_DONE", "Library desk is already configured.", 403);
    }

    const expectedHash = this.getMeta("setup_token_hash");
    if (!expectedHash || !sec.constantTimeEqual(sec.sha256Hex(cleanCode), expectedHash)) {
      this.logSecurityEvent("LOGIN_FAILED", "warn", cleanEmail || "anonymous", ip, "Invalid one-time setup code during admin setup.");
      throw dbError("INVALID_SETUP_CODE", "Incorrect one-time setup code. Check the server terminal or data/SETUP_TOKEN.txt.", 403);
    }

    if (!sec.isValidEmail(cleanEmail)) {
      throw dbError("INVALID_EMAIL", "Please enter a valid staff email address.");
    }
    if (cleanName.length < 2) {
      throw dbError("INVALID_NAME", "Please enter your name.");
    }
    const pwErr = sec.validatePasswordStrength(password);
    if (pwErr) throw dbError("WEAK_PASSWORD", pwErr);

    const now = new Date().toISOString();
    const userId = crypto.randomUUID();

    this.inTx(() => {
      if (!this.isSetupRequired()) {
        throw dbError("SETUP_ALREADY_DONE", "Library desk is already configured.", 403);
      }
      this.db.prepare(`
        INSERT INTO staff_users (id, email, display_name, role, password_hash, created_at)
        VALUES (?, ?, ?, 'admin', ?, ?)
      `).run(userId, cleanEmail, cleanName, sec.hashPassword(password), now);
      this.cleanupSetupTokenFile();
      this.logSecurityEvent("SETUP_COMPLETED", "info", cleanEmail, ip, "Initial library administrator created.");
    });

    this.scheduleBackup(true);
    return { id: userId, email: cleanEmail, display_name: cleanName, role: "admin" };
  }

  authenticateStaff({ email, password, totpCode, ip, userAgent }) {
    const cleanEmail = sec.cleanText(email, 120).toLowerCase();
    const user = this.db.prepare("SELECT * FROM staff_users WHERE email = ?").get(cleanEmail);

    if (user && user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      const minsLeft = Math.ceil((new Date(user.locked_until).getTime() - Date.now()) / 60000);
      this.logSecurityEvent("IP_LOCKED", "critical", cleanEmail, ip, "Login attempt blocked on locked staff account.");
      throw dbError("ACCOUNT_LOCKED", "Account temporarily locked due to repeated failed attempts. Try again in " + minsLeft + " minute(s).", 429);
    }

    if (!user || !user.is_active || !sec.verifyPassword(password, user.password_hash)) {
      if (user) {
        const attempts = (user.failed_attempts || 0) + 1;
        let lockedUntil = null;
        if (attempts >= 5) {
          lockedUntil = new Date(Date.now() + 15 * 60 * 1000).toISOString();
        }
        this.db.prepare("UPDATE staff_users SET failed_attempts = ?, locked_until = ? WHERE id = ?").run(attempts, lockedUntil, user.id);
        this.logSecurityEvent(
          attempts >= 5 ? "IP_LOCKED" : "LOGIN_FAILED",
          attempts >= 5 ? "critical" : "warn",
          cleanEmail,
          ip,
          attempts >= 5 ? "Account locked after 5 failed password attempts." : "Wrong password attempt #" + attempts + "."
        );
      } else {
        this.logSecurityEvent("LOGIN_FAILED", "warn", cleanEmail || "unknown", ip, "Login attempt for unknown staff email.");
      }
      throw dbError("INVALID_CREDENTIALS", "Incorrect email or password.", 401);
    }

    if (user.totp_enabled) {
      if (!totpCode) {
        throw dbError("TOTP_REQUIRED", "Enter the 6-digit authenticator code for this account.", 401);
      }
      if (!sec.verifyTotp(user.totp_secret, totpCode)) {
        const attempts = (user.failed_attempts || 0) + 1;
        let lockedUntil = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
        this.db.prepare("UPDATE staff_users SET failed_attempts = ?, locked_until = ? WHERE id = ?").run(attempts, lockedUntil, user.id);
        this.logSecurityEvent("LOGIN_FAILED", "critical", cleanEmail, ip, "Invalid 2FA authenticator code.");
        throw dbError("INVALID_TOTP", "Invalid 2FA authenticator code.", 401);
      }
    }

    const now = new Date().toISOString();
    const rawToken = sec.randomToken(32);
    const tokenHash = sec.sha256Hex(rawToken);
    const csrfToken = sec.randomToken(24);
    const expiresAt = new Date(Date.now() + 8 * 3600 * 1000).toISOString();

    this.inTx(() => {
      this.db.prepare("UPDATE staff_users SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?").run(now, user.id);
      this.db.prepare(`
        INSERT INTO staff_sessions (token_hash, csrf_token, user_id, ip, user_agent, created_at, last_seen_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(tokenHash, csrfToken, user.id, sec.cleanText(ip, 64), sec.cleanText(userAgent, 180), now, now, expiresAt);
      this.db.prepare("DELETE FROM staff_sessions WHERE expires_at <= ?").run(now);
      this.logSecurityEvent("LOGIN_SUCCESS", "info", user.email, ip, "Staff signed in to Library Desk.");
    });

    return {
      token: rawToken,
      csrfToken,
      expiresAt,
      user: {
        id: user.id,
        email: user.email,
        display_name: user.display_name,
        role: user.role,
        totp_enabled: !!user.totp_enabled
      }
    };
  }

  getSessionByToken(rawToken) {
    if (!rawToken) return null;
    const tokenHash = sec.sha256Hex(rawToken);
    const now = new Date().toISOString();
    const row = this.db.prepare(`
      SELECT
        s.token_hash,
        s.csrf_token,
        s.expires_at,
        u.id,
        u.email,
        u.display_name,
        u.role,
        u.totp_enabled,
        u.is_active
      FROM staff_sessions s
      JOIN staff_users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `).get(tokenHash);

    if (!row || !row.is_active || row.expires_at <= now) {
      if (row) {
        this.db.prepare("DELETE FROM staff_sessions WHERE token_hash = ?").run(tokenHash);
      }
      return null;
    }
    this.db.prepare("UPDATE staff_sessions SET last_seen_at = ? WHERE token_hash = ?").run(now, tokenHash);
    return {
      tokenHash: row.token_hash,
      csrfToken: row.csrf_token,
      expiresAt: row.expires_at,
      user: {
        id: row.id,
        email: row.email,
        display_name: row.display_name,
        role: row.role,
        totp_enabled: !!row.totp_enabled
      }
    };
  }

  deleteSessionByToken(rawToken, actor, ip) {
    if (!rawToken) return;
    const tokenHash = sec.sha256Hex(rawToken);
    this.db.prepare("DELETE FROM staff_sessions WHERE token_hash = ?").run(tokenHash);
    if (actor) {
      this.logSecurityEvent("LOGOUT", "info", actor, ip, "Staff signed out.");
    }
  }

  deleteAllSessions(actor, ip) {
    this.db.prepare("DELETE FROM staff_sessions").run();
    this.logSecurityEvent("SESSION_REVOKED", "warn", actor, ip, "All active staff sessions were revoked.");
  }

  listStaffUsers() {
    return this.db.prepare(`
      SELECT id, email, display_name, role, totp_enabled, is_active, failed_attempts, locked_until, created_at, last_login_at
      FROM staff_users
      ORDER BY created_at ASC
    `).all().map((u) => ({
      ...u,
      totp_enabled: !!u.totp_enabled,
      is_active: !!u.is_active
    }));
  }

  createStaffUser(actorUser, { email, displayName, password, role }, ip) {
    if (actorUser.role !== "admin") {
      throw dbError("ADMIN_ONLY", "Only a Library Administrator can create staff accounts.", 403);
    }
    const cleanEmail = sec.cleanText(email, 120).toLowerCase();
    const cleanName = sec.cleanText(displayName, 80);
    const cleanRole = role === "admin" ? "admin" : "staff";
    if (!sec.isValidEmail(cleanEmail)) throw dbError("INVALID_EMAIL", "Please enter a valid email address.");
    if (cleanName.length < 2) throw dbError("INVALID_NAME", "Please enter the staff member's name.");
    const pwErr = sec.validatePasswordStrength(password);
    if (pwErr) throw dbError("WEAK_PASSWORD", pwErr);

    const existing = this.db.prepare("SELECT 1 FROM staff_users WHERE email = ?").get(cleanEmail);
    if (existing) throw dbError("EMAIL_EXISTS", "A staff account with that email already exists.");

    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    this.db.prepare(`
      INSERT INTO staff_users (id, email, display_name, role, password_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, cleanEmail, cleanName, cleanRole, sec.hashPassword(password), now);
    this.logSecurityEvent("STAFF_CREATED", "info", actorUser.email, ip, "Created " + cleanRole + " account for " + cleanEmail);
    this.scheduleBackup(false);
    return { id, email: cleanEmail, display_name: cleanName, role: cleanRole };
  }

  toggleStaffActive(actorUser, targetId, active, ip) {
    if (actorUser.role !== "admin") {
      throw dbError("ADMIN_ONLY", "Only a Library Administrator can modify staff accounts.", 403);
    }
    if (actorUser.id === targetId && !active) {
      throw dbError("CANNOT_DISABLE_SELF", "You cannot disable your own signed-in account.", 400);
    }
    const target = this.db.prepare("SELECT id, email FROM staff_users WHERE id = ?").get(targetId);
    if (!target) throw dbError("USER_NOT_FOUND", "Staff account not found.", 404);
    this.inTx(() => {
      this.db.prepare("UPDATE staff_users SET is_active = ? WHERE id = ?").run(active ? 1 : 0, targetId);
      if (!active) {
        this.db.prepare("DELETE FROM staff_sessions WHERE user_id = ?").run(targetId);
      }
      this.logSecurityEvent(
        "STAFF_UPDATED",
        active ? "info" : "warn",
        actorUser.email,
        ip,
        (active ? "Enabled" : "Revoked") + " access for " + target.email
      );
    });
  }

  startTotpSetup(user) {
    const secret = sec.generateTotpSecret();
    this.db.prepare("UPDATE staff_users SET totp_secret = ?, totp_enabled = 0 WHERE id = ?").run(secret, user.id);
    return {
      secret,
      otpauthUrl: sec.totpOtpAuthUrl(secret, user.email, "Lost & Found Station · " + this.libraryName)
    };
  }

  enableTotp(user, code, ip) {
    const row = this.db.prepare("SELECT totp_secret FROM staff_users WHERE id = ?").get(user.id);
    if (!row || !row.totp_secret) {
      throw dbError("TOTP_NOT_STARTED", "Generate a 2FA secret first.");
    }
    if (!sec.verifyTotp(row.totp_secret, code)) {
      throw dbError("INVALID_TOTP", "Authenticator code did not match. Check your device clock and try again.");
    }
    this.db.prepare("UPDATE staff_users SET totp_enabled = 1 WHERE id = ?").run(user.id);
    this.logSecurityEvent("2FA_ENABLED", "info", user.email, ip, "Enabled 2FA TOTP authenticator protection.");
  }

  disableTotp(user, password, ip) {
    const row = this.db.prepare("SELECT password_hash FROM staff_users WHERE id = ?").get(user.id);
    if (!row || !sec.verifyPassword(password, row.password_hash)) {
      throw dbError("INVALID_CREDENTIALS", "Incorrect current password.", 401);
    }
    this.db.prepare("UPDATE staff_users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?").run(user.id);
    this.logSecurityEvent("2FA_DISABLED", "warn", user.email, ip, "Disabled 2FA protection.");
  }

  changePassword(user, currentPassword, newPassword, ip) {
    const row = this.db.prepare("SELECT password_hash FROM staff_users WHERE id = ?").get(user.id);
    if (!row || !sec.verifyPassword(currentPassword, row.password_hash)) {
      throw dbError("INVALID_CREDENTIALS", "Current password is incorrect.", 401);
    }
    const pwErr = sec.validatePasswordStrength(newPassword);
    if (pwErr) throw dbError("WEAK_PASSWORD", pwErr);
    this.db.prepare("UPDATE staff_users SET password_hash = ? WHERE id = ?").run(sec.hashPassword(newPassword), user.id);
    this.logSecurityEvent("PASSWORD_CHANGED", "info", user.email, ip, "Updated staff password.");
  }

  /* ------------------------------------------------------------------ */
  /* Public Read APIs                                                    */
  /* ------------------------------------------------------------------ */

  listPublicItems() {
    return this.db.prepare(`
      SELECT
        id, ref, category, title, description, photo,
        found_location, found_date, status,
        created_at, received_at, returned_at
      FROM items
      WHERE status NOT IN ('pending_dropoff', 'archived')
      ORDER BY created_at DESC
    `).all();
  }

  listPublicLostReports() {
    return this.db.prepare(`
      SELECT
        id, lost_ref, category, title, description,
        lost_location, lost_date, urgency, photo, status,
        matched_item_ref, staff_response, responded_at, created_at, updated_at
      FROM lost_reports
      WHERE status <> 'closed'
      ORDER BY
        CASE urgency WHEN 'urgent' THEN 0 ELSE 1 END,
        created_at DESC
    `).all();
  }

  getPublicStats() {
    const items = this.listPublicItems();
    const lost = this.listPublicLostReports();
    const stats = {
      atLibrary: 0,
      returned: 0,
      review: 0,
      lostActive: 0,
      lostMatched: 0,
      total: items.length
    };
    for (const item of items) {
      if (item.status === "available" || item.status === "claim_pending" || item.status === "ready") {
        stats.atLibrary += 1;
      }
      if (item.status === "returned") stats.returned += 1;
      if (item.status === "claim_pending") stats.review += 1;
    }
    for (const rep of lost) {
      if (rep.status === "open" || rep.status === "investigating") stats.lostActive += 1;
      if (rep.status === "matched" || rep.status === "resolved") stats.lostMatched += 1;
    }
    return stats;
  }

  /* ------------------------------------------------------------------ */
  /* Smart Matching (Lost <-> Found)                                     */
  /* ------------------------------------------------------------------ */

  findSmartMatchesForLost(lostInput) {
    const keywords = tokenizeKeywords((lostInput.title || "") + " " + (lostInput.description || ""));
    const candidates = this.db.prepare(`
      SELECT ref, category, title, description, found_location, found_date, status, photo
      FROM items
      WHERE status IN ('available', 'claim_pending', 'ready')
      ORDER BY created_at DESC
    `).all();

    return candidates
      .map((item) => {
        let score = 0;
        if (item.category === lostInput.category) score += 3;
        if (item.found_location === lostInput.location || item.found_location === lostInput.lost_location) score += 2;
        const text = (item.title + " " + item.description).toLowerCase();
        for (const kw of keywords) {
          if (text.includes(kw)) score += 2;
        }
        return { item, score };
      })
      .filter((entry) => entry.score >= 3)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map((entry) => entry.item);
  }

  findSmartMatchesForItem(itemInput) {
    const keywords = tokenizeKeywords((itemInput.title || "") + " " + (itemInput.description || ""));
    const candidates = this.db.prepare(`
      SELECT id, lost_ref, category, title, description, lost_location, lost_date, urgency, status
      FROM lost_reports
      WHERE status IN ('open', 'investigating')
      ORDER BY created_at DESC
    `).all();

    return candidates
      .map((rep) => {
        let score = 0;
        if (rep.category === itemInput.category) score += 3;
        if (rep.lost_location === itemInput.found_location) score += 2;
        const text = (rep.title + " " + rep.description).toLowerCase();
        for (const kw of keywords) {
          if (text.includes(kw)) score += 2;
        }
        return { report: rep, score };
      })
      .filter((entry) => entry.score >= 3)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((entry) => entry.report);
  }

  /* ------------------------------------------------------------------ */
  /* Public Write APIs                                                   */
  /* ------------------------------------------------------------------ */

  validateItemFields(fields) {
    const category = String(fields.category || "").trim();
    const title = sec.cleanText(fields.title, 90);
    const description = sec.cleanText(fields.description, 300);
    const location = String(fields.location || "").trim();
    const foundDate = String(fields.found_date || "").trim();
    const finderName = sec.cleanText(fields.finder_name || "", 80);
    const finderContact = sec.cleanText(fields.finder_contact || "", 20);
    const staffNotes = sec.cleanText(fields.staff_notes || "", 500);
    const photo = sec.validatePhotoDataUrl(fields.photo || "");

    if (!CATEGORIES.has(category)) throw dbError("INVALID_CATEGORY", "Please choose a valid category.");
    if (title.length < 3) throw dbError("INVALID_TITLE", "Please enter a slightly longer item name.");
    if (description.length < 8) throw dbError("INVALID_DESCRIPTION", "Please add a little more detail about the item.");
    if (!LOCATIONS.has(location)) throw dbError("INVALID_LOCATION", "Please choose a valid location.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(foundDate) || foundDate > localDateIso()) {
      throw dbError("INVALID_DATE", "The date cannot be in the future.");
    }
    if (finderContact && !sec.isValidPhone(finderContact)) {
      throw dbError("INVALID_CONTACT", "Please enter a valid phone number (7–15 digits).");
    }

    return { category, title, description, location, foundDate, finderName, finderContact, staffNotes, photo };
  }

  reportFoundItem(fields, ip) {
    const v = this.validateItemFields(fields);
    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    const result = this.inTx(() => {
      const ref = this.nextSeqRef("item_seq", "LF");
      this.db.prepare(`
        INSERT INTO items (
          id, ref, category, title, description, found_location, found_date,
          status, finder_name, finder_contact, photo, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_dropoff', ?, ?, ?, ?, ?)
      `).run(id, ref, v.category, v.title, v.description, v.location, v.foundDate, v.finderName, v.finderContact, v.photo, now, now);
      this.logSecurityEvent("ITEM_REPORTED", "info", "public", ip, "Found item reported: " + ref + " (" + v.title + ")");
      return { item_id: id, ref };
    });

    this.scheduleBackup(false);
    return result;
  }

  submitClaim(ref, fields, ip) {
    const cleanRef = sec.cleanText(ref, 20).toUpperCase();
    const name = sec.cleanText(fields.name, 80);
    const contact = sec.cleanText(fields.contact, 20);
    const proof = sec.cleanText(fields.proof, 400);

    if (name.length < 2) throw dbError("INVALID_NAME", "Please enter your full name.");
    if (!sec.isValidPhone(contact)) throw dbError("INVALID_CONTACT", "Please enter a valid phone number (7–15 digits).");
    if (proof.length < 12) throw dbError("INVALID_PROOF", "Please add a little more proof of ownership.");

    const now = new Date().toISOString();
    const claimId = crypto.randomUUID();

    const result = this.inTx(() => {
      const item = this.db.prepare("SELECT * FROM items WHERE upper(ref) = ?").get(cleanRef);
      if (!item) throw dbError("ITEM_NOT_FOUND", "Item not found.", 404);
      if (item.status !== "available") throw dbError("ITEM_NOT_AVAILABLE", "This item is not available to claim.", 409);

      const code = this.uniqueCode("claims", "claim_code", 8);
      this.db.prepare(`
        INSERT INTO claims (id, item_id, claim_code, claimant_name, claimant_contact, proof, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
      `).run(claimId, item.id, code, name, contact, proof, now, now);

      this.db.prepare("UPDATE items SET status = 'claim_pending', updated_at = ? WHERE id = ?").run(now, item.id);
      this.logSecurityEvent("CLAIM_SUBMITTED", "info", name, ip, "Claim " + code + " submitted for " + item.ref);

      return {
        claim_code: code,
        claim_id: claimId,
        item_ref: item.ref,
        item_title: item.title
      };
    });

    this.scheduleBackup(false);
    return result;
  }

  getClaimStatus(code) {
    const cleanCode = sec.cleanText(code, 20).toUpperCase();
    if (!cleanCode) return null;
    return this.db.prepare(`
      SELECT
        c.claim_code,
        c.status AS claim_status,
        c.staff_response,
        c.responded_by,
        i.ref AS item_ref,
        i.title AS item_title,
        i.found_location,
        c.created_at AS submitted_at,
        c.reviewed_at,
        c.updated_at,
        c.collected_at
      FROM claims c
      JOIN items i ON i.id = c.item_id
      WHERE upper(c.claim_code) = ?
      LIMIT 1
    `).get(cleanCode) || null;
  }

  postLostReport(fields, ip) {
    const category = String(fields.category || "").trim();
    const title = sec.cleanText(fields.title, 90);
    const description = sec.cleanText(fields.description, 400);
    const location = String(fields.location || "").trim();
    const lostDate = String(fields.lost_date || "").trim();
    const urgency = URGENCIES.has(fields.urgency) ? fields.urgency : "normal";
    const name = sec.cleanText(fields.reporter_name, 80);
    const contact = sec.cleanText(fields.reporter_contact, 20);
    const photo = sec.validatePhotoDataUrl(fields.photo || "");

    if (!CATEGORIES.has(category)) throw dbError("INVALID_CATEGORY", "Please choose a valid category.");
    if (title.length < 3) throw dbError("INVALID_TITLE", "Please enter what you lost.");
    if (description.length < 8) throw dbError("INVALID_DESCRIPTION", "Please describe distinguishing details.");
    if (!LOCATIONS.has(location)) throw dbError("INVALID_LOCATION", "Please choose where you think you lost it.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lostDate) || lostDate > localDateIso()) {
      throw dbError("INVALID_DATE", "The date lost cannot be in the future.");
    }
    if (name.length < 2) throw dbError("INVALID_NAME", "Please enter your full name (kept private for staff).");
    if (!sec.isValidPhone(contact)) throw dbError("INVALID_CONTACT", "Please enter a valid phone number (7–15 digits).");

    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    const result = this.inTx(() => {
      const lostRef = this.nextSeqRef("lost_seq", "LR");
      const trackCode = this.uniqueCode("lost_reports", "track_code", 8);
      this.db.prepare(`
        INSERT INTO lost_reports (
          id, lost_ref, track_code, category, title, description, lost_location, lost_date,
          urgency, photo, reporter_name, reporter_contact, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
      `).run(id, lostRef, trackCode, category, title, description, location, lostDate, urgency, photo, name, contact, now, now);

      this.logSecurityEvent("LOST_POSTED", "info", name, ip, "Lost item posted: " + lostRef + " (" + title + ")");
      return { id, lost_ref: lostRef, track_code: trackCode, title };
    });

    const possibleMatches = this.findSmartMatchesForLost({ category, title, description, lost_location: location });
    this.scheduleBackup(false);
    return { ...result, possible_matches: possibleMatches };
  }

  getLostReportStatus(code) {
    const cleanCode = sec.cleanText(code, 20).toUpperCase();
    if (!cleanCode) return null;
    const report = this.db.prepare(`
      SELECT
        id, lost_ref, track_code, category, title, description,
        lost_location, lost_date, urgency, photo, status,
        matched_item_ref, staff_response, responded_by, responded_at,
        created_at, updated_at
      FROM lost_reports
      WHERE upper(track_code) = ? OR upper(lost_ref) = ?
      LIMIT 1
    `).get(cleanCode, cleanCode);

    if (!report) return null;

    // Only expose private message thread and full tracking details when searched by secret track_code!
    const unlocked = report.track_code.toUpperCase() === cleanCode;
    const messages = unlocked
      ? this.db.prepare(`
          SELECT id, sender_role, sender_name, message, created_at
          FROM lost_messages
          WHERE lost_report_id = ?
          ORDER BY created_at ASC
        `).all(report.id)
      : [];

    let matchedItem = null;
    if (report.matched_item_ref) {
      matchedItem = this.db.prepare(`
        SELECT ref, category, title, description, found_location, found_date, status, photo
        FROM items
        WHERE upper(ref) = ? AND status NOT IN ('pending_dropoff', 'archived')
      `).get(report.matched_item_ref.toUpperCase()) || null;
    }

    const suggestedMatches = this.findSmartMatchesForLost(report);

    return {
      kind: "lost",
      unlocked,
      lost_ref: report.lost_ref,
      track_code: unlocked ? report.track_code : undefined,
      category: report.category,
      title: report.title,
      description: report.description,
      lost_location: report.lost_location,
      lost_date: report.lost_date,
      urgency: report.urgency,
      status: report.status,
      matched_item_ref: report.matched_item_ref,
      matched_item: matchedItem,
      suggested_matches: suggestedMatches,
      staff_response: report.staff_response,
      responded_by: report.responded_by,
      responded_at: report.responded_at,
      messages,
      created_at: report.created_at,
      updated_at: report.updated_at
    };
  }

  addOwnerLostReply(trackCode, message, ip) {
    const cleanCode = sec.cleanText(trackCode, 20).toUpperCase();
    const cleanMsg = sec.cleanText(message, 400);
    if (cleanMsg.length < 3) throw dbError("INVALID_MESSAGE", "Please write a brief message.");

    const report = this.db.prepare("SELECT * FROM lost_reports WHERE upper(track_code) = ?").get(cleanCode);
    if (!report) throw dbError("REPORT_NOT_FOUND", "Lost item report not found.", 404);
    if (report.status === "closed") throw dbError("REPORT_CLOSED", "This lost report is closed.");

    const now = new Date().toISOString();
    this.inTx(() => {
      this.db.prepare(`
        INSERT INTO lost_messages (id, lost_report_id, sender_role, sender_name, message, created_at)
        VALUES (?, ?, 'owner', ?, ?, ?)
      `).run(crypto.randomUUID(), report.id, report.reporter_name, cleanMsg, now);
      this.db.prepare("UPDATE lost_reports SET updated_at = ? WHERE id = ?").run(now, report.id);
      this.logSecurityEvent("OWNER_REPLIED", "info", report.reporter_name, ip, "Owner sent message on " + report.lost_ref);
    });

    this.scheduleBackup(false);
    return this.getLostReportStatus(cleanCode);
  }

  /* ------------------------------------------------------------------ */
  /* Staff Operations (Protected)                                        */
  /* ------------------------------------------------------------------ */

  listAllItems() {
    return this.db.prepare("SELECT * FROM items ORDER BY created_at DESC").all();
  }

  listAllClaims() {
    const claims = this.db.prepare("SELECT * FROM claims ORDER BY created_at DESC").all();
    const itemsById = new Map();
    for (const item of this.listAllItems()) {
      itemsById.set(item.id, item);
    }
    return claims.map((c) => ({
      ...c,
      items: itemsById.get(c.item_id) || null
    }));
  }

  listAllLostReports() {
    const reports = this.db.prepare("SELECT * FROM lost_reports ORDER BY created_at DESC").all();
    const msgs = this.db.prepare("SELECT * FROM lost_messages ORDER BY created_at ASC").all();
    const msgMap = new Map();
    for (const m of msgs) {
      if (!msgMap.has(m.lost_report_id)) msgMap.set(m.lost_report_id, []);
      msgMap.get(m.lost_report_id).push(m);
    }
    return reports.map((r) => ({
      ...r,
      messages: msgMap.get(r.id) || [],
      suggested_matches: this.findSmartMatchesForLost(r)
    }));
  }

  staffLogItem(actorUser, fields, ip) {
    const v = this.validateItemFields(fields);
    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    const result = this.inTx(() => {
      const ref = this.nextSeqRef("item_seq", "LF");
      this.db.prepare(`
        INSERT INTO items (
          id, ref, category, title, description, found_location, found_date,
          status, finder_name, finder_contact, staff_notes, photo,
          created_at, received_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'available', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, ref, v.category, v.title, v.description, v.location, v.foundDate,
        v.finderName, v.finderContact, v.staffNotes, v.photo, now, now, now
      );
      this.logSecurityEvent("ITEM_LOGGED", "info", actorUser.email, ip, "Staff logged item " + ref + " (" + v.title + ")");
      return { item_id: id, ref };
    });

    const matches = this.findSmartMatchesForItem({
      category: v.category,
      title: v.title,
      description: v.description,
      found_location: v.location
    });
    this.scheduleBackup(false);
    return { ...result, matching_lost_reports: matches };
  }

  staffUpdateItem(actorUser, id, fields, ip) {
    const v = this.validateItemFields(fields);
    const now = new Date().toISOString();

    const updated = this.inTx(() => {
      const existing = this.db.prepare("SELECT * FROM items WHERE id = ?").get(id);
      if (!existing) throw dbError("ITEM_NOT_FOUND", "Item not found.", 404);
      this.db.prepare(`
        UPDATE items
        SET category = ?, title = ?, description = ?, photo = ?,
            found_location = ?, found_date = ?, finder_name = ?,
            finder_contact = ?, staff_notes = ?, updated_at = ?
        WHERE id = ?
      `).run(
        v.category, v.title, v.description, v.photo,
        v.location, v.foundDate, v.finderName, v.finderContact, v.staffNotes, now, id
      );
      this.logSecurityEvent("ITEM_UPDATED", "info", actorUser.email, ip, "Updated item " + existing.ref);
      return this.db.prepare("SELECT * FROM items WHERE id = ?").get(id);
    });

    this.scheduleBackup(false);
    return updated;
  }

  confirmItemReceived(actorUser, id, ip) {
    const now = new Date().toISOString();
    const item = this.inTx(() => {
      const row = this.db.prepare("SELECT * FROM items WHERE id = ?").get(id);
      if (!row) throw dbError("ITEM_NOT_FOUND", "Item not found.", 404);
      if (row.status !== "pending_dropoff") throw dbError("ALREADY_RECEIVED", "This item has already been received.");
      this.db.prepare("UPDATE items SET status = 'available', received_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
      this.logSecurityEvent("ITEM_RECEIVED", "info", actorUser.email, ip, "Received " + row.ref + " at library desk.");
      return this.db.prepare("SELECT * FROM items WHERE id = ?").get(id);
    });
    this.scheduleBackup(false);
    return item;
  }

  reviewClaim(actorUser, claimId, decision, staffResponse, ip) {
    if (decision !== "approved" && decision !== "rejected") {
      throw dbError("BAD_DECISION", "Unknown review decision.");
    }
    const cleanReply = sec.cleanText(staffResponse || "", 400);
    const now = new Date().toISOString();

    const updated = this.inTx(() => {
      const claim = this.db.prepare("SELECT * FROM claims WHERE id = ?").get(claimId);
      if (!claim) throw dbError("CLAIM_NOT_FOUND", "Claim not found.", 404);
      if (claim.status !== "pending") throw dbError("ALREADY_REVIEWED", "This claim has already been reviewed.");

      const item = this.db.prepare("SELECT * FROM items WHERE id = ?").get(claim.item_id);
      if (!item) throw dbError("ITEM_NOT_FOUND", "Item not found.", 404);

      if (decision === "approved") {
        this.db.prepare(`
          UPDATE claims
          SET status = 'approved', staff_response = ?, responded_by = ?, reviewed_at = ?, updated_at = ?
          WHERE id = ?
        `).run(cleanReply, actorUser.display_name, now, now, claimId);
        this.db.prepare(`
          UPDATE claims
          SET status = 'rejected', reviewed_at = ?, updated_at = ?
          WHERE item_id = ? AND id <> ? AND status = 'pending'
        `).run(now, now, claim.item_id, claimId);
        this.db.prepare("UPDATE items SET status = 'ready', updated_at = ? WHERE id = ?").run(now, claim.item_id);
      } else {
        this.db.prepare(`
          UPDATE claims
          SET status = 'rejected', staff_response = ?, responded_by = ?, reviewed_at = ?, updated_at = ?
          WHERE id = ?
        `).run(cleanReply, actorUser.display_name, now, now, claimId);
        const otherPending = this.db.prepare("SELECT 1 FROM claims WHERE item_id = ? AND status = 'pending'").get(claim.item_id);
        if (!otherPending && item.status === "claim_pending") {
          this.db.prepare("UPDATE items SET status = 'available', updated_at = ? WHERE id = ?").run(now, claim.item_id);
        }
      }

      this.logSecurityEvent(
        "CLAIM_REVIEWED",
        "info",
        actorUser.email,
        ip,
        "Claim " + claim.claim_code + " " + decision + " for " + item.ref
      );
      return this.db.prepare("SELECT * FROM claims WHERE id = ?").get(claimId);
    });

    this.scheduleBackup(false);
    return updated;
  }

  markItemReturned(actorUser, itemId, verifyClaimCode, ip) {
    const now = new Date().toISOString();
    const item = this.inTx(() => {
      const row = this.db.prepare("SELECT * FROM items WHERE id = ?").get(itemId);
      if (!row) throw dbError("ITEM_NOT_FOUND", "Item not found.", 404);
      if (row.status === "claim_pending") throw dbError("CLAIM_IN_REVIEW", "Review the pending claim before closing this item.");
      if (row.status !== "ready" && row.status !== "available") throw dbError("NOT_RETURNABLE", "This item cannot be marked as returned.");

      if (row.status === "ready") {
        const approved = this.db.prepare("SELECT * FROM claims WHERE item_id = ? AND status = 'approved' LIMIT 1").get(itemId);
        if (approved) {
          const cleanCode = sec.cleanText(verifyClaimCode || "", 20).toUpperCase();
          if (!cleanCode || cleanCode !== approved.claim_code.toUpperCase()) {
            throw dbError("CLAIM_CODE_MISMATCH", "Verification claim code is required and must match the approved claim.");
          }
          this.db.prepare("UPDATE claims SET status = 'collected', collected_at = ?, updated_at = ? WHERE id = ?").run(now, now, approved.id);
        }
      }

      this.db.prepare("UPDATE items SET status = 'returned', returned_at = ?, updated_at = ? WHERE id = ?").run(now, now, itemId);
      this.logSecurityEvent("ITEM_RETURNED", "info", actorUser.email, ip, "Marked " + row.ref + " returned to owner.");
      return this.db.prepare("SELECT * FROM items WHERE id = ?").get(itemId);
    });

    this.scheduleBackup(false);
    return item;
  }

  archiveItem(actorUser, itemId, ip) {
    const now = new Date().toISOString();
    const item = this.inTx(() => {
      const row = this.db.prepare("SELECT * FROM items WHERE id = ?").get(itemId);
      if (!row) throw dbError("ITEM_NOT_FOUND", "Item not found.", 404);
      if (row.status === "claim_pending" || row.status === "ready") {
        throw dbError("ITEM_BUSY", "Resolve the claim before archiving this item.");
      }
      this.db.prepare("UPDATE items SET status = 'archived', updated_at = ? WHERE id = ?").run(now, itemId);
      this.logSecurityEvent("ITEM_ARCHIVED", "info", actorUser.email, ip, "Archived item " + row.ref);
      return this.db.prepare("SELECT * FROM items WHERE id = ?").get(itemId);
    });
    this.scheduleBackup(false);
    return item;
  }

  respondToLostReport(actorUser, lostId, { status, matchedItemRef, message }, ip) {
    const cleanMsg = sec.cleanText(message || "", 500);
    const cleanRef = sec.cleanText(matchedItemRef || "", 20).toUpperCase();
    const now = new Date().toISOString();

    if (!cleanMsg && !status && !cleanRef) {
      throw dbError("EMPTY_RESPONSE", "Please enter a response or update status.");
    }
    if (status && !LOST_STATUSES.has(status)) {
      throw dbError("INVALID_STATUS", "Unknown lost report status.");
    }

    const updated = this.inTx(() => {
      const report = this.db.prepare("SELECT * FROM lost_reports WHERE id = ?").get(lostId);
      if (!report) throw dbError("REPORT_NOT_FOUND", "Lost item report not found.", 404);

      if (cleanRef) {
        const foundItem = this.db.prepare("SELECT ref FROM items WHERE upper(ref) = ?").get(cleanRef);
        if (!foundItem) throw dbError("ITEM_NOT_FOUND", "Matched found item reference (" + cleanRef + ") was not found.");
      }

      const nextStatus = status || (cleanRef && report.status === "open" ? "matched" : report.status === "open" ? "investigating" : report.status);
      const nextRef = cleanRef || report.matched_item_ref || "";
      const nextResponse = cleanMsg || report.staff_response || "";

      this.db.prepare(`
        UPDATE lost_reports
        SET status = ?, matched_item_ref = ?, staff_response = ?,
            responded_by = ?, responded_at = ?, updated_at = ?
        WHERE id = ?
      `).run(nextStatus, nextRef, nextResponse, actorUser.display_name, now, now, lostId);

      if (cleanMsg) {
        this.db.prepare(`
          INSERT INTO lost_messages (id, lost_report_id, sender_role, sender_name, message, created_at)
          VALUES (?, ?, 'library', ?, ?, ?)
        `).run(crypto.randomUUID(), lostId, actorUser.display_name + " (" + this.libraryName + ")", cleanMsg, now);
      }

      this.logSecurityEvent(
        "LIBRARY_RESPONDED",
        "info",
        actorUser.email,
        ip,
        "Responded to " + report.lost_ref + " (status: " + nextStatus + (nextRef ? ", matched " + nextRef : "") + ")"
      );
      return this.db.prepare("SELECT * FROM lost_reports WHERE id = ?").get(lostId);
    });

    this.scheduleBackup(false);
    return updated;
  }

  listSecurityEvents(limit = 60) {
    const safeLimit = Math.min(Math.max(Number(limit) || 60, 1), 200);
    return this.db.prepare("SELECT * FROM security_events ORDER BY id DESC LIMIT ?").all(safeLimit);
  }

  /* ------------------------------------------------------------------ */
  /* Backup, Integrity & Data Preservation                               */
  /* ------------------------------------------------------------------ */

  getIntegrityStatus() {
    const check = this.db.prepare("PRAGMA quick_check").get();
    const counts = {
      items: this.db.prepare("SELECT COUNT(*) AS c FROM items").get().c,
      claims: this.db.prepare("SELECT COUNT(*) AS c FROM claims").get().c,
      lost_reports: this.db.prepare("SELECT COUNT(*) AS c FROM lost_reports").get().c,
      messages: this.db.prepare("SELECT COUNT(*) AS c FROM lost_messages").get().c,
      security_events: this.db.prepare("SELECT COUNT(*) AS c FROM security_events").get().c,
      active_sessions: this.db.prepare("SELECT COUNT(*) AS c FROM staff_sessions WHERE expires_at > ?").get(new Date().toISOString()).c
    };
    return {
      integrity: check && check.quick_check === "ok" ? "ok" : "warning",
      journal_mode: "WAL",
      last_backup_at: this.getMeta("last_backup_at"),
      last_backup_hash: this.getMeta("last_backup_hash"),
      counts,
      backups: this.listBackups()
    };
  }

  listBackups() {
    try {
      const files = fs.readdirSync(this.backupDir)
        .filter((f) => /^lfs-backup-.*\.sqlite$/.test(f))
        .sort()
        .reverse()
        .slice(0, 15);
      return files.map((file) => {
        const full = path.join(this.backupDir, file);
        const stat = fs.statSync(full);
        return {
          name: file,
          size: stat.size,
          created_at: stat.mtime.toISOString()
        };
      });
    } catch {
      return [];
    }
  }

  async createBackupSnapshot(actor = "system", ip = "localhost") {
    if (this.backupPromise) return this.backupPromise;
    this.backupPromise = (async () => {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const filename = "lfs-backup-" + stamp + ".sqlite";
      const dest = path.join(this.backupDir, filename);
      await sqliteBackup(this.db, dest);
      const buf = fs.readFileSync(dest);
      const hash = crypto.createHash("sha256").update(buf).digest("hex");
      const now = new Date().toISOString();
      this.setMeta("last_backup_at", now);
      this.setMeta("last_backup_hash", hash);
      this.lastAutoBackupAt = Date.now();

      // Retain last 15 rolling backups
      const all = fs.readdirSync(this.backupDir)
        .filter((f) => /^lfs-backup-.*\.sqlite$/.test(f))
        .sort()
        .reverse();
      for (const old of all.slice(15)) {
        try {
          fs.unlinkSync(path.join(this.backupDir, old));
        } catch {
          /* ignore */
        }
      }

      if (actor !== "auto") {
        this.logSecurityEvent("BACKUP_CREATED", "info", actor, ip, "Database backup created: " + filename + " (" + buf.length + " bytes)");
      }
      return { name: filename, size: buf.length, sha256: hash, created_at: now };
    })().finally(() => {
      this.backupPromise = null;
    });
    return this.backupPromise;
  }

  scheduleBackup(force = false) {
    const now = Date.now();
    if (!force && now - this.lastAutoBackupAt < 60 * 1000) return;
    this.lastAutoBackupAt = now;
    this.createBackupSnapshot("auto", "localhost").catch(() => {
      /* non-fatal background backup */
    });
  }

  exportFullBackupJson(actorUser, ip) {
    this.logSecurityEvent("BACKUP_EXPORTED", "info", actorUser.email, ip, "Exported full JSON archive.");
    return {
      exported_at: new Date().toISOString(),
      library_name: this.libraryName,
      meta: this.db.prepare("SELECT * FROM meta WHERE key <> 'setup_token_hash'").all(),
      items: this.listAllItems(),
      claims: this.db.prepare("SELECT * FROM claims ORDER BY created_at DESC").all(),
      lost_reports: this.db.prepare("SELECT * FROM lost_reports ORDER BY created_at DESC").all(),
      lost_messages: this.db.prepare("SELECT * FROM lost_messages ORDER BY created_at ASC").all()
    };
  }

  close() {
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
  }
}

module.exports = {
  StationDatabase,
  CATEGORIES,
  LOCATIONS,
  LOST_STATUSES,
  localDateIso
};
