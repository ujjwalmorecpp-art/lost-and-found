"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { StationDatabase } = require("./lib/db");
const sec = require("./lib/security");

const PUBLIC_ROOT = path.resolve(__dirname);
const ALLOWED_PUBLIC_FILES = new Set(["/index.html", "/styles.css", "/config.js"]);
const ALLOWED_PUBLIC_PREFIXES = ["/assets/", "/js/"];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon"
};

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  const parts = String(header).split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function getClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (forwarded && process.env.LFS_TRUST_PROXY === "1") {
    return String(forwarded).split(",")[0].trim();
  }
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

function isHttps(req) {
  return Boolean(req.socket && req.socket.encrypted) ||
    String(req.headers["x-forwarded-proto"] || "").toLowerCase() === "https";
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    let aborted = false;

    req.on("data", (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        reject(Object.assign(new Error("Request payload is too large."), { code: "PAYLOAD_TOO_LARGE", status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (aborted) return;
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(Object.assign(new Error("Expected a JSON object."), { code: "BAD_JSON", status: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error("Malformed JSON body."), { code: "BAD_JSON", status: 400 }));
      }
    });

    req.on("error", () => {
      if (!aborted) {
        reject(Object.assign(new Error("Failed to read request body."), { code: "READ_ERROR", status: 400 }));
      }
    });
  });
}

function applySecurityHeaders(res, isApi = false) {
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://*.supabase.co; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  if (isApi) {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  }
}

function serveStatic(req, res, pathname) {
  const target = pathname === "/" ? "/index.html" : pathname;
  if (target.includes("\0") || target.includes("..")) {
    applySecurityHeaders(res, false);
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  const isAllowedExact = ALLOWED_PUBLIC_FILES.has(target);
  const isAllowedPrefix = ALLOWED_PUBLIC_PREFIXES.some((p) => target.startsWith(p));
  if (!isAllowedExact && !isAllowedPrefix) {
    applySecurityHeaders(res, false);
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }

  const resolved = path.resolve(PUBLIC_ROOT, "." + target);
  if (!resolved.startsWith(PUBLIC_ROOT + path.sep) && resolved !== path.join(PUBLIC_ROOT, "index.html")) {
    applySecurityHeaders(res, false);
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      applySecurityHeaders(res, false);
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";
    applySecurityHeaders(res, false);
    if (target === "/index.html" || target === "/config.js") {
      res.setHeader("Cache-Control", "no-cache, must-revalidate");
    } else {
      res.setHeader("Cache-Control", "public, max-age=3600");
    }
    res.writeHead(200, { "Content-Type": mime, "Content-Length": stat.size });
    fs.createReadStream(resolved).pipe(res);
  });
}

function createApp(options = {}) {
  const libraryName = options.libraryName || process.env.LFS_LIBRARY_NAME || "Central Library";
  const db = new StationDatabase({
    dataDir: options.dataDir || process.env.LFS_DATA_DIR || path.join(__dirname, "data"),
    dbPath: options.dbPath,
    backupDir: options.backupDir,
    libraryName
  });

  // Initial startup backup
  db.createBackupSnapshot("auto", "localhost").catch(() => {});

  const limiter = new sec.RateLimiter();
  const sseClients = new Set();

  function broadcastEvent(eventName, payload, staffOnly = false) {
    const frame = "event: " + eventName + "\ndata: " + JSON.stringify(payload) + "\n\n";
    for (const client of sseClients) {
      if (staffOnly && !client.isStaff) continue;
      try {
        client.res.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function sendJson(res, statusCode, body, extraHeaders = {}) {
    applySecurityHeaders(res, true);
    const json = JSON.stringify(body);
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(json),
      ...extraHeaders
    });
    res.end(json);
  }

  function sendError(res, err) {
    const status = err && err.status ? err.status : 400;
    sendJson(res, status, {
      ok: false,
      code: (err && err.code) || "REQUEST_FAILED",
      error: (err && err.message) || "Request failed."
    });
  }

  function setSessionCookie(req, res, rawToken, maxAgeSec = 8 * 3600) {
    const secureFlag = isHttps(req) ? "; Secure" : "";
    return "lfs_staff_session=" + encodeURIComponent(rawToken) + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=" + maxAgeSec + secureFlag;
  }

  function clearSessionCookie(req, res) {
    const secureFlag = isHttps(req) ? "; Secure" : "";
    return "lfs_staff_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" + secureFlag;
  }

  function requireStaff(req, res, ip, verifyCsrf = false) {
    const cookies = parseCookies(req.headers.cookie);
    const session = db.getSessionByToken(cookies.lfs_staff_session);
    if (!session) {
      db.logSecurityEvent("UNAUTHORIZED_ACCESS", "warn", "anonymous", ip, "Blocked unauthenticated access to " + req.url);
      sendJson(res, 401, { ok: false, code: "NOT_AUTHORIZED", error: "Please sign in as library staff." });
      return null;
    }
    if (verifyCsrf) {
      const sentCsrf = req.headers["x-csrf-token"];
      if (!sentCsrf || !sec.constantTimeEqual(sentCsrf, session.csrfToken)) {
        db.logSecurityEvent("CSRF_BLOCKED", "critical", session.user.email, ip, "CSRF token mismatch on " + req.url);
        sendJson(res, 403, { ok: false, code: "CSRF_INVALID", error: "Security token expired. Refresh and sign in again." });
        return null;
      }
    }
    return session;
  }

  function requireCsrfHeader(req, res, ip) {
    if (req.headers["x-lfs-request"] !== "1") {
      db.logSecurityEvent("CSRF_BLOCKED", "warn", "anonymous", ip, "Missing X-LFS-Request header on " + req.url);
      sendJson(res, 403, { ok: false, code: "CSRF_HEADER_REQUIRED", error: "Invalid request header." });
      return false;
    }
    return true;
  }

  function enforceRateLimit(key, maxHits, windowMs, res, ip, contextLabel) {
    const check = limiter.check(key, maxHits, windowMs);
    if (!check.allowed) {
      db.logSecurityEvent("RATE_LIMITED", "warn", "anonymous", ip, "Rate limit exceeded on " + contextLabel);
      res.setHeader("Retry-After", String(check.retryAfterSec));
      sendJson(res, 429, {
        ok: false,
        code: "RATE_LIMITED",
        error: "Too many attempts. Please wait " + check.retryAfterSec + " seconds and try again."
      });
      return false;
    }
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const ip = getClientIp(req);
    let urlObj;
    try {
      urlObj = new URL(req.url, "http://localhost");
    } catch {
      sendJson(res, 400, { ok: false, error: "Bad URL" });
      return;
    }
    const pathname = urlObj.pathname;
    const method = req.method || "GET";

    if (!pathname.startsWith("/api/")) {
      if (method !== "GET" && method !== "HEAD") {
        applySecurityHeaders(res, false);
        res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Method not allowed");
        return;
      }
      serveStatic(req, res, pathname);
      return;
    }

    // General API rate limit (skip SSE stream reconnect burst slightly higher)
    if (pathname !== "/api/events") {
      if (!enforceRateLimit("global:" + ip, 180, 60 * 1000, res, ip, pathname)) return;
    }

    try {
      /* ---------------- Health & Live Events ---------------- */
      if (method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          mode: "server",
          setupRequired: db.isSetupRequired(),
          libraryName
        });
        return;
      }

      if (method === "GET" && pathname === "/api/events") {
        if (sseClients.size >= 250) {
          sendJson(res, 503, { ok: false, error: "Too many live connections." });
          return;
        }
        const cookies = parseCookies(req.headers.cookie);
        const session = db.getSessionByToken(cookies.lfs_staff_session);
        applySecurityHeaders(res, true);
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Connection": "keep-alive",
          "X-Accel-Buffering": "no"
        });
        res.write("event: ready\ndata: " + JSON.stringify({ isStaff: Boolean(session) }) + "\n\n");

        const client = { res, isStaff: Boolean(session) };
        sseClients.add(client);
        const keepAlive = setInterval(() => {
          try {
            res.write(": ping\n\n");
          } catch {
            clearInterval(keepAlive);
            sseClients.delete(client);
          }
        }, 25000);

        req.on("close", () => {
          clearInterval(keepAlive);
          sseClients.delete(client);
        });
        return;
      }

      /* ---------------- Public Read Endpoints ---------------- */
      if (method === "GET" && pathname === "/api/public/items") {
        sendJson(res, 200, { ok: true, data: db.listPublicItems() });
        return;
      }

      if (method === "GET" && pathname === "/api/public/lost") {
        sendJson(res, 200, { ok: true, data: db.listPublicLostReports() });
        return;
      }

      if (method === "GET" && pathname === "/api/public/stats") {
        sendJson(res, 200, { ok: true, data: db.getPublicStats() });
        return;
      }

      if (method === "GET" && pathname.startsWith("/api/track/claim/")) {
        if (!enforceRateLimit("track:" + ip, 30, 60 * 1000, res, ip, "claim-track")) return;
        const code = decodeURIComponent(pathname.slice("/api/track/claim/".length));
        const claim = db.getClaimStatus(code);
        sendJson(res, 200, { ok: true, data: claim });
        return;
      }

      if (method === "GET" && pathname.startsWith("/api/track/lost/")) {
        if (!enforceRateLimit("track:" + ip, 30, 60 * 1000, res, ip, "lost-track")) return;
        const code = decodeURIComponent(pathname.slice("/api/track/lost/".length));
        const report = db.getLostReportStatus(code);
        sendJson(res, 200, { ok: true, data: report });
        return;
      }

      /* ---------------- Public Write Endpoints ---------------- */
      if (method === "POST" && pathname === "/api/report") {
        if (!requireCsrfHeader(req, res, ip)) return;
        if (!enforceRateLimit("pubwrite:" + ip, 15, 60 * 1000, res, ip, "report-found")) return;
        const body = await readJsonBody(req, 2.2 * 1024 * 1024);
        const result = db.reportFoundItem(body, ip);
        broadcastEvent("staff:alert", { kind: "found_reported", ref: result.ref, title: body.title }, true);
        sendJson(res, 201, { ok: true, data: result });
        return;
      }

      if (method === "POST" && pathname === "/api/lost") {
        if (!requireCsrfHeader(req, res, ip)) return;
        if (!enforceRateLimit("pubwrite:" + ip, 15, 60 * 1000, res, ip, "post-lost")) return;
        const body = await readJsonBody(req, 2.2 * 1024 * 1024);
        const result = db.postLostReport(body, ip);
        broadcastEvent("public:update", { kind: "lost", action: "created", lost_ref: result.lost_ref });
        broadcastEvent("staff:alert", { kind: "lost_posted", ref: result.lost_ref, title: result.title }, true);
        sendJson(res, 201, { ok: true, data: result });
        return;
      }

      if (method === "POST" && pathname === "/api/claims") {
        if (!requireCsrfHeader(req, res, ip)) return;
        if (!enforceRateLimit("pubwrite:" + ip, 15, 60 * 1000, res, ip, "submit-claim")) return;
        const body = await readJsonBody(req, 65536);
        const result = db.submitClaim(body.ref, body, ip);
        broadcastEvent("public:update", { kind: "found", action: "claim_pending", ref: result.item_ref });
        broadcastEvent("staff:alert", { kind: "claim_submitted", ref: result.item_ref, code: result.claim_code }, true);
        sendJson(res, 201, { ok: true, data: result });
        return;
      }

      if (method === "POST" && /^\/api\/track\/lost\/[^/]+\/reply$/.test(pathname)) {
        if (!requireCsrfHeader(req, res, ip)) return;
        if (!enforceRateLimit("pubwrite:" + ip, 20, 60 * 1000, res, ip, "owner-reply")) return;
        const code = decodeURIComponent(pathname.split("/")[4]);
        const body = await readJsonBody(req, 16384);
        const updated = db.addOwnerLostReply(code, body.message, ip);
        broadcastEvent("staff:alert", { kind: "owner_reply", ref: updated.lost_ref }, true);
        sendJson(res, 200, { ok: true, data: updated });
        return;
      }

      /* ---------------- Auth Endpoints ---------------- */
      if (method === "GET" && pathname === "/api/auth/session") {
        const cookies = parseCookies(req.headers.cookie);
        const session = db.getSessionByToken(cookies.lfs_staff_session);
        sendJson(res, 200, {
          ok: true,
          setupRequired: db.isSetupRequired(),
          session: session ? { user: session.user, csrfToken: session.csrfToken, expiresAt: session.expiresAt } : null
        });
        return;
      }

      if (method === "POST" && pathname === "/api/auth/setup") {
        if (!requireCsrfHeader(req, res, ip)) return;
        if (!enforceRateLimit("auth:" + ip, 8, 15 * 60 * 1000, res, ip, "admin-setup")) return;
        const body = await readJsonBody(req, 16384);
        const user = db.createInitialAdmin({
          setupCode: body.setup_code,
          email: body.email,
          displayName: body.display_name,
          password: body.password,
          ip
        });
        const session = db.authenticateStaff({
          email: body.email,
          password: body.password,
          ip,
          userAgent: req.headers["user-agent"] || ""
        });
        limiter.reset("auth:" + ip);
        sendJson(
          res,
          201,
          { ok: true, data: { user: session.user, csrfToken: session.csrfToken, setupUser: user } },
          { "Set-Cookie": setSessionCookie(req, res, session.token) }
        );
        return;
      }

      if (method === "POST" && pathname === "/api/auth/login") {
        if (!requireCsrfHeader(req, res, ip)) return;
        if (!enforceRateLimit("auth:" + ip, 10, 15 * 60 * 1000, res, ip, "staff-login")) return;
        const body = await readJsonBody(req, 16384);
        const session = db.authenticateStaff({
          email: body.email,
          password: body.password,
          totpCode: body.totp_code,
          ip,
          userAgent: req.headers["user-agent"] || ""
        });
        limiter.reset("auth:" + ip);
        sendJson(
          res,
          200,
          { ok: true, data: { user: session.user, csrfToken: session.csrfToken, expiresAt: session.expiresAt } },
          { "Set-Cookie": setSessionCookie(req, res, session.token) }
        );
        return;
      }

      if (method === "POST" && pathname === "/api/auth/logout") {
        if (!requireCsrfHeader(req, res, ip)) return;
        const session = requireStaff(req, res, ip, true);
        if (!session) return;
        const cookies = parseCookies(req.headers.cookie);
        db.deleteSessionByToken(cookies.lfs_staff_session, session.user.email, ip);
        sendJson(res, 200, { ok: true }, { "Set-Cookie": clearSessionCookie(req, res) });
        return;
      }

      /* ---------------- Protected Staff Endpoints ---------------- */
      if (pathname.startsWith("/api/staff/")) {
        const isMutating = method !== "GET";
        if (isMutating && !requireCsrfHeader(req, res, ip)) return;
        const session = requireStaff(req, res, ip, isMutating);
        if (!session) return;
        const actor = session.user;

        if (method === "GET" && pathname === "/api/staff/dashboard") {
          sendJson(res, 200, {
            ok: true,
            data: {
              items: db.listAllItems(),
              claims: db.listAllClaims(),
              lostReports: db.listAllLostReports(),
              staffUsers: db.listStaffUsers(),
              securityEvents: db.listSecurityEvents(80),
              integrity: db.getIntegrityStatus()
            }
          });
          return;
        }

        if (method === "GET" && pathname === "/api/staff/items") {
          sendJson(res, 200, { ok: true, data: db.listAllItems() });
          return;
        }

        if (method === "POST" && pathname === "/api/staff/items") {
          const body = await readJsonBody(req, 2.2 * 1024 * 1024);
          const result = db.staffLogItem(actor, body, ip);
          broadcastEvent("public:update", { kind: "found", action: "logged", ref: result.ref });
          sendJson(res, 201, { ok: true, data: result });
          return;
        }

        const itemEditMatch = /^\/api\/staff\/items\/([^/]+)$/.exec(pathname);
        if (method === "PATCH" && itemEditMatch) {
          const id = decodeURIComponent(itemEditMatch[1]);
          const body = await readJsonBody(req, 2.2 * 1024 * 1024);
          const updated = db.staffUpdateItem(actor, id, body, ip);
          broadcastEvent("public:update", { kind: "found", action: "updated", ref: updated.ref });
          sendJson(res, 200, { ok: true, data: updated });
          return;
        }

        const itemReceiveMatch = /^\/api\/staff\/items\/([^/]+)\/receive$/.exec(pathname);
        if (method === "POST" && itemReceiveMatch) {
          const id = decodeURIComponent(itemReceiveMatch[1]);
          const item = db.confirmItemReceived(actor, id, ip);
          broadcastEvent("public:update", { kind: "found", action: "received", ref: item.ref });
          sendJson(res, 200, { ok: true, data: item });
          return;
        }

        const itemReturnMatch = /^\/api\/staff\/items\/([^/]+)\/return$/.exec(pathname);
        if (method === "POST" && itemReturnMatch) {
          const id = decodeURIComponent(itemReturnMatch[1]);
          const body = await readJsonBody(req, 16384);
          const item = db.markItemReturned(actor, id, body.claim_code, ip);
          broadcastEvent("public:update", { kind: "found", action: "returned", ref: item.ref });
          sendJson(res, 200, { ok: true, data: item });
          return;
        }

        const itemArchiveMatch = /^\/api\/staff\/items\/([^/]+)\/archive$/.exec(pathname);
        if (method === "POST" && itemArchiveMatch) {
          const id = decodeURIComponent(itemArchiveMatch[1]);
          const item = db.archiveItem(actor, id, ip);
          broadcastEvent("public:update", { kind: "found", action: "archived", ref: item.ref });
          sendJson(res, 200, { ok: true, data: item });
          return;
        }

        if (method === "GET" && pathname === "/api/staff/claims") {
          sendJson(res, 200, { ok: true, data: db.listAllClaims() });
          return;
        }

        const claimReviewMatch = /^\/api\/staff\/claims\/([^/]+)\/review$/.exec(pathname);
        if (method === "POST" && claimReviewMatch) {
          const id = decodeURIComponent(claimReviewMatch[1]);
          const body = await readJsonBody(req, 16384);
          const claim = db.reviewClaim(actor, id, body.decision, body.staff_response, ip);
          broadcastEvent("public:update", { kind: "claim", action: body.decision, claim_code: claim.claim_code });
          sendJson(res, 200, { ok: true, data: claim });
          return;
        }

        if (method === "GET" && pathname === "/api/staff/lost") {
          sendJson(res, 200, { ok: true, data: db.listAllLostReports() });
          return;
        }

        const lostRespondMatch = /^\/api\/staff\/lost\/([^/]+)\/respond$/.exec(pathname);
        if (method === "POST" && lostRespondMatch) {
          const id = decodeURIComponent(lostRespondMatch[1]);
          const body = await readJsonBody(req, 16384);
          const updated = db.respondToLostReport(actor, id, {
            status: body.status,
            matchedItemRef: body.matched_item_ref,
            message: body.message
          }, ip);
          broadcastEvent("public:update", { kind: "lost", action: "responded", lost_ref: updated.lost_ref });
          sendJson(res, 200, { ok: true, data: updated });
          return;
        }

        /* ---------------- Security, 2FA & Backups ---------------- */
        if (method === "POST" && pathname === "/api/staff/security/backup") {
          const snap = await db.createBackupSnapshot(actor.email, ip);
          sendJson(res, 201, { ok: true, data: snap });
          return;
        }

        if (method === "GET" && pathname === "/api/staff/security/export") {
          const dump = db.exportFullBackupJson(actor, ip);
          sendJson(res, 200, { ok: true, data: dump });
          return;
        }

        if (method === "POST" && pathname === "/api/staff/security/revoke-all") {
          db.deleteAllSessions(actor.email, ip);
          sendJson(res, 200, { ok: true }, { "Set-Cookie": clearSessionCookie(req, res) });
          return;
        }

        if (method === "POST" && pathname === "/api/staff/security/password") {
          const body = await readJsonBody(req, 16384);
          db.changePassword(actor, body.current_password, body.new_password, ip);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (method === "POST" && pathname === "/api/staff/security/2fa/start") {
          const data = db.startTotpSetup(actor);
          sendJson(res, 200, { ok: true, data });
          return;
        }

        if (method === "POST" && pathname === "/api/staff/security/2fa/enable") {
          const body = await readJsonBody(req, 8192);
          db.enableTotp(actor, body.code, ip);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (method === "POST" && pathname === "/api/staff/security/2fa/disable") {
          const body = await readJsonBody(req, 8192);
          db.disableTotp(actor, body.password, ip);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (method === "POST" && pathname === "/api/staff/users") {
          const body = await readJsonBody(req, 16384);
          const created = db.createStaffUser(actor, {
            email: body.email,
            displayName: body.display_name,
            password: body.password,
            role: body.role
          }, ip);
          sendJson(res, 201, { ok: true, data: created });
          return;
        }

        const staffToggleMatch = /^\/api\/staff\/users\/([^/]+)\/toggle$/.exec(pathname);
        if (method === "POST" && staffToggleMatch) {
          const targetId = decodeURIComponent(staffToggleMatch[1]);
          const body = await readJsonBody(req, 4096);
          db.toggleStaffActive(actor, targetId, Boolean(body.active), ip);
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: "API route not found." });
    } catch (err) {
      sendError(res, err);
    }
  });

  return {
    server,
    db,
    close: () =>
      new Promise((resolve) => {
        for (const client of sseClients) {
          try {
            client.res.end();
          } catch {
            /* ignore */
          }
        }
        sseClients.clear();
        server.close(() => {
          db.close();
          resolve();
        });
      })
  };
}

function getLocalLanAddress() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        return net.address;
      }
    }
  }
  return null;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "0.0.0.0";
  const app = createApp();

  app.server.listen(port, host, () => {
    const lan = getLocalLanAddress();
    console.log("");
    console.log("==============================================================");
    console.log("  Lost & Found Station — Live Campus Server");
    console.log("==============================================================");
    console.log("  Local URL : http://localhost:" + port);
    if (lan) {
      console.log("  Campus LAN: http://" + lan + ":" + port);
    }
    console.log("  Database  : " + app.db.dbPath + " (WAL + Auto-Backup)");
    if (app.db.setupToken) {
      console.log("--------------------------------------------------------------");
      console.log("  FIRST-TIME ADMIN SETUP REQUIRED");
      console.log("  Open #/staff and use this one-time Setup Code:");
      console.log("  >> Setup Code: " + app.db.setupToken + " <<");
      console.log("  (Also saved locally in data/SETUP_TOKEN.txt)");
    } else {
      console.log("  Library Auth: Active (scrypt + HttpOnly + CSRF + Rate Limit)");
    }
    console.log("==============================================================");
    console.log("");
  });

  const shutdown = () => {
    app.close().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

function serverlessFallbackHandler(req, res) {
  let pathname = "/";
  try {
    pathname = new URL(req.url || "/", "http://localhost").pathname;
  } catch {
    applySecurityHeaders(res, true);
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "Bad URL" }));
    return;
  }

  if (pathname.startsWith("/api/")) {
    applySecurityHeaders(res, true);
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, mode: "static", error: "Serverless runtime serves static mode only." }));
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    applySecurityHeaders(res, false);
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method not allowed");
    return;
  }

  serveStatic(req, res, pathname);
}

serverlessFallbackHandler.createApp = createApp;
module.exports = serverlessFallbackHandler;
