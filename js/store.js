/* Data layer: Live Campus Server (SQLite), Supabase LiveStore, and local offline fallback. */
(function () {
  "use strict";

  var D = window.LFS_DATA;
  var cfg = window.LFS_CONFIG || {};
  var DEMO_KEY = "lfs_demo_data_v2";
  var DEMO_PASS_HASH_KEY = "lfs_local_passcode_v1";
  var DEMO_SESSION_KEY = "lfs_demo_staff_session";

  function storeError(code, message) {
    var error = new Error(message || code);
    error.code = code;
    return error;
  }

  function byNewest(a, b) {
    return new Date(b.created_at || 0) - new Date(a.created_at || 0);
  }

  function computeStats(items, lostReports) {
    var stats = { atLibrary: 0, returned: 0, review: 0, lostActive: 0, lostMatched: 0, total: 0 };
    (items || []).forEach(function (item) {
      if (D.ACTIVE_STATUSES.indexOf(item.status) !== -1) stats.atLibrary += 1;
      if (item.status === "returned") stats.returned += 1;
      if (item.status === "claim_pending") stats.review += 1;
      stats.total += 1;
    });
    (lostReports || []).forEach(function (rep) {
      if (rep.status === "open" || rep.status === "investigating") stats.lostActive += 1;
      if (rep.status === "matched" || rep.status === "resolved") stats.lostMatched += 1;
    });
    return stats;
  }

  function localMatchLost(lostInput, items) {
    var words = String((lostInput.title || "") + " " + (lostInput.description || ""))
      .toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(function (w) { return w.length >= 3; });
    return (items || [])
      .filter(function (item) { return D.ACTIVE_STATUSES.indexOf(item.status) !== -1; })
      .map(function (item) {
        var score = 0;
        if (item.category === lostInput.category) score += 3;
        if (item.found_location === (lostInput.location || lostInput.lost_location)) score += 2;
        var hay = (item.title + " " + item.description).toLowerCase();
        words.forEach(function (w) { if (hay.indexOf(w) !== -1) score += 2; });
        return { item: item, score: score };
      })
      .filter(function (x) { return x.score >= 3; })
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, 4)
      .map(function (x) { return x.item; });
  }

  /* ------------------------------------------------------------------ */
  /* Live Campus Server Store (Node.js + SQLite + Hardened Auth)         */
  /* ------------------------------------------------------------------ */

  function ServerStore(health) {
    this.mode = "live";
    this.backend = "server";
    this.setupRequired = Boolean(health && health.setupRequired);
    this.csrfToken = "";
    this.currentUser = null;
    this.eventSource = null;
  }

  ServerStore.prototype.init = function () {
    return this;
  };

  ServerStore.prototype.request = async function (url, options) {
    var opts = options || {};
    var method = opts.method || "GET";
    var headers = { Accept: "application/json" };
    if (method !== "GET" && method !== "HEAD") {
      headers["Content-Type"] = "application/json";
      headers["X-LFS-Request"] = "1";
      if (this.csrfToken) {
        headers["X-CSRF-Token"] = this.csrfToken;
      }
    }
    var response = await fetch(url, {
      method: method,
      headers: headers,
      credentials: "same-origin",
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    var payload = null;
    try {
      payload = await response.json();
    } catch (e) {
      payload = null;
    }
    if (!response.ok || (payload && payload.ok === false)) {
      var err = storeError(
        (payload && payload.code) || "REQUEST_FAILED",
        (payload && payload.error) || ("Request failed (" + response.status + ")")
      );
      err.status = response.status;
      throw err;
    }
    return payload;
  };

  ServerStore.prototype.subscribeEvents = function (onEvent) {
    if (typeof window.EventSource !== "function") return null;
    if (this.eventSource) {
      try { this.eventSource.close(); } catch (e) { /* ignore */ }
    }
    var es = new window.EventSource("/api/events");
    es.addEventListener("public:update", function (evt) {
      try { onEvent("public:update", JSON.parse(evt.data)); } catch (e) { /* ignore */ }
    });
    es.addEventListener("staff:alert", function (evt) {
      try { onEvent("staff:alert", JSON.parse(evt.data)); } catch (e) { /* ignore */ }
    });
    this.eventSource = es;
    return es;
  };

  ServerStore.prototype.listPublicItems = async function () {
    var res = await this.request("/api/public/items");
    return res.data || [];
  };

  ServerStore.prototype.listPublicLostReports = async function () {
    var res = await this.request("/api/public/lost");
    return res.data || [];
  };

  ServerStore.prototype.getPublicStats = async function () {
    var res = await this.request("/api/public/stats");
    return res.data || computeStats([], []);
  };

  ServerStore.prototype.reportItem = async function (fields) {
    var res = await this.request("/api/report", { method: "POST", body: fields });
    return res.data;
  };

  ServerStore.prototype.postLostReport = async function (fields) {
    var res = await this.request("/api/lost", { method: "POST", body: fields });
    return res.data;
  };

  ServerStore.prototype.submitClaim = async function (ref, fields) {
    var res = await this.request("/api/claims", {
      method: "POST",
      body: { ref: ref, name: fields.name, contact: fields.contact, proof: fields.proof }
    });
    return res.data;
  };

  ServerStore.prototype.getClaimStatus = async function (code) {
    var res = await this.request("/api/track/claim/" + encodeURIComponent(code));
    return res.data || null;
  };

  ServerStore.prototype.getLostReportStatus = async function (code) {
    var res = await this.request("/api/track/lost/" + encodeURIComponent(code));
    return res.data || null;
  };

  ServerStore.prototype.replyLostReport = async function (code, message) {
    var res = await this.request("/api/track/lost/" + encodeURIComponent(code) + "/reply", {
      method: "POST",
      body: { message: message }
    });
    return res.data;
  };

  ServerStore.prototype.getAuthState = async function () {
    var res = await this.request("/api/auth/session");
    this.setupRequired = Boolean(res.setupRequired);
    if (res.session) {
      this.csrfToken = res.session.csrfToken || "";
      this.currentUser = res.session.user || null;
      return res.session;
    }
    this.csrfToken = "";
    this.currentUser = null;
    return null;
  };

  ServerStore.prototype.getSession = async function () {
    return this.getAuthState();
  };

  ServerStore.prototype.setupAdmin = async function (fields) {
    var res = await this.request("/api/auth/setup", { method: "POST", body: fields });
    this.setupRequired = false;
    this.csrfToken = res.data.csrfToken || "";
    this.currentUser = res.data.user || null;
    this.subscribeEvents(window.__lfsEventHandler || function () {});
    return res.data;
  };

  ServerStore.prototype.signIn = async function (email, password, totpCode) {
    var res = await this.request("/api/auth/login", {
      method: "POST",
      body: { email: email, password: password, totp_code: totpCode || "" }
    });
    this.csrfToken = res.data.csrfToken || "";
    this.currentUser = res.data.user || null;
    this.subscribeEvents(window.__lfsEventHandler || function () {});
    return res.data;
  };

  ServerStore.prototype.signOut = async function () {
    await this.request("/api/auth/logout", { method: "POST", body: {} });
    this.csrfToken = "";
    this.currentUser = null;
    this.subscribeEvents(window.__lfsEventHandler || function () {});
  };

  ServerStore.prototype.loadDashboard = async function () {
    var res = await this.request("/api/staff/dashboard");
    return res.data;
  };

  ServerStore.prototype.listItems = async function () {
    var res = await this.request("/api/staff/items");
    return res.data || [];
  };

  ServerStore.prototype.listClaims = async function () {
    var res = await this.request("/api/staff/claims");
    return res.data || [];
  };

  ServerStore.prototype.listLostReports = async function () {
    var res = await this.request("/api/staff/lost");
    return res.data || [];
  };

  ServerStore.prototype.staffLogItem = async function (fields) {
    var res = await this.request("/api/staff/items", { method: "POST", body: fields });
    return res.data;
  };

  ServerStore.prototype.updateItem = async function (id, fields) {
    var res = await this.request("/api/staff/items/" + encodeURIComponent(id), { method: "PATCH", body: fields });
    return res.data;
  };

  ServerStore.prototype.confirmReceipt = async function (id) {
    var res = await this.request("/api/staff/items/" + encodeURIComponent(id) + "/receive", { method: "POST", body: {} });
    return res.data;
  };

  ServerStore.prototype.reviewClaim = async function (id, decision, staffResponse) {
    var res = await this.request("/api/staff/claims/" + encodeURIComponent(id) + "/review", {
      method: "POST",
      body: { decision: decision, staff_response: staffResponse || "" }
    });
    return res.data;
  };

  ServerStore.prototype.markReturned = async function (id, claimCode) {
    var res = await this.request("/api/staff/items/" + encodeURIComponent(id) + "/return", {
      method: "POST",
      body: { claim_code: claimCode || "" }
    });
    return res.data;
  };

  ServerStore.prototype.archiveItem = async function (id) {
    var res = await this.request("/api/staff/items/" + encodeURIComponent(id) + "/archive", { method: "POST", body: {} });
    return res.data;
  };

  ServerStore.prototype.respondLostReport = async function (id, payload) {
    var res = await this.request("/api/staff/lost/" + encodeURIComponent(id) + "/respond", {
      method: "POST",
      body: payload
    });
    return res.data;
  };

  ServerStore.prototype.createBackup = async function () {
    var res = await this.request("/api/staff/security/backup", { method: "POST", body: {} });
    return res.data;
  };

  ServerStore.prototype.exportBackupJson = async function () {
    var res = await this.request("/api/staff/security/export");
    return res.data;
  };

  ServerStore.prototype.revokeAllSessions = async function () {
    await this.request("/api/staff/security/revoke-all", { method: "POST", body: {} });
    this.csrfToken = "";
    this.currentUser = null;
  };

  ServerStore.prototype.changePassword = async function (currentPassword, newPassword) {
    await this.request("/api/staff/security/password", {
      method: "POST",
      body: { current_password: currentPassword, new_password: newPassword }
    });
  };

  ServerStore.prototype.start2FA = async function () {
    var res = await this.request("/api/staff/security/2fa/start", { method: "POST", body: {} });
    return res.data;
  };

  ServerStore.prototype.enable2FA = async function (code) {
    await this.request("/api/staff/security/2fa/enable", { method: "POST", body: { code: code } });
    if (this.currentUser) this.currentUser.totp_enabled = true;
  };

  ServerStore.prototype.disable2FA = async function (password) {
    await this.request("/api/staff/security/2fa/disable", { method: "POST", body: { password: password } });
    if (this.currentUser) this.currentUser.totp_enabled = false;
  };

  ServerStore.prototype.createStaffUser = async function (fields) {
    var res = await this.request("/api/staff/users", { method: "POST", body: fields });
    return res.data;
  };

  ServerStore.prototype.toggleStaffActive = async function (id, active) {
    await this.request("/api/staff/users/" + encodeURIComponent(id) + "/toggle", {
      method: "POST",
      body: { active: active }
    });
  };

  /* ------------------------------------------------------------------ */
  /* Offline local fallback store (only when opened via file://)         */
  /* ------------------------------------------------------------------ */

  function DemoStore() {
    this.mode = "demo";
    this.backend = "local";
    this.data = null;
    this.setupRequired = false;
  }

  DemoStore.prototype.init = function () {
    var raw = null;
    try { raw = window.localStorage.getItem(DEMO_KEY); } catch (e) { raw = null; }
    if (raw) {
      try { this.data = JSON.parse(raw); } catch (e) { this.data = null; }
    }
    if (!this.data || !Array.isArray(this.data.items) || !Array.isArray(this.data.claims)) {
      this.data = D.createSeedData();
      this.save();
    }
    if (!Array.isArray(this.data.lostReports)) this.data.lostReports = [];
    if (!Array.isArray(this.data.lostMessages)) this.data.lostMessages = [];
    if (typeof this.data.seq !== "number") this.data.seq = this.data.items.length;
    if (typeof this.data.lostSeq !== "number") this.data.lostSeq = this.data.lostReports.length;

    try {
      this.setupRequired = !window.localStorage.getItem(DEMO_PASS_HASH_KEY);
    } catch (e) {
      this.setupRequired = true;
    }
    return this;
  };

  DemoStore.prototype.save = function () {
    try {
      window.localStorage.setItem(DEMO_KEY, JSON.stringify(this.data));
    } catch (error) {
      throw storeError("STORAGE_FULL", "This browser could not save local data.");
    }
  };

  DemoStore.prototype.resetDemoData = function () {
    this.data = D.createSeedData();
    this.save();
  };

  DemoStore.prototype.listPublicItems = function () {
    return this.data.items
      .filter(function (item) { return item.status !== "pending_dropoff" && item.status !== "archived"; })
      .slice()
      .sort(byNewest);
  };

  DemoStore.prototype.listPublicLostReports = function () {
    return this.data.lostReports
      .filter(function (rep) { return rep.status !== "closed"; })
      .slice()
      .sort(byNewest);
  };

  DemoStore.prototype.getPublicStats = function () {
    return computeStats(this.listPublicItems(), this.listPublicLostReports());
  };

  DemoStore.prototype.reportItem = function (fields) {
    this.data.seq += 1;
    var ref = "LF-" + String(this.data.seq).padStart(3, "0");
    var now = new Date().toISOString();
    var item = {
      id: D.uid("item"),
      ref: ref,
      category: fields.category,
      title: fields.title,
      description: fields.description,
      photo: fields.photo || "",
      found_location: fields.location,
      found_date: fields.found_date,
      status: "pending_dropoff",
      finder_name: fields.finder_name || "",
      finder_contact: fields.finder_contact || "",
      staff_notes: "",
      created_at: now,
      received_at: null,
      returned_at: null
    };
    this.data.items.push(item);
    this.save();
    return { item_id: item.id, ref: item.ref };
  };

  DemoStore.prototype.postLostReport = function (fields) {
    this.data.lostSeq += 1;
    var lostRef = "LR-" + String(this.data.lostSeq).padStart(3, "0");
    var code = D.makeClaimCode(8);
    var now = new Date().toISOString();
    var report = {
      id: D.uid("lost"),
      lost_ref: lostRef,
      track_code: code,
      category: fields.category,
      title: fields.title,
      description: fields.description,
      lost_location: fields.location,
      lost_date: fields.lost_date,
      urgency: fields.urgency === "urgent" ? "urgent" : "normal",
      photo: fields.photo || "",
      reporter_name: fields.reporter_name,
      reporter_contact: fields.reporter_contact,
      status: "open",
      matched_item_ref: "",
      staff_response: "",
      responded_by: "",
      responded_at: null,
      created_at: now,
      updated_at: now
    };
    this.data.lostReports.push(report);
    this.save();
    return {
      id: report.id,
      lost_ref: report.lost_ref,
      track_code: report.track_code,
      title: report.title,
      possible_matches: localMatchLost(report, this.listPublicItems())
    };
  };

  DemoStore.prototype.staffLogItem = function (fields) {
    this.data.seq += 1;
    var ref = "LF-" + String(this.data.seq).padStart(3, "0");
    var now = new Date().toISOString();
    var item = {
      id: D.uid("item"),
      ref: ref,
      category: fields.category,
      title: fields.title,
      description: fields.description,
      photo: fields.photo || "",
      found_location: fields.location,
      found_date: fields.found_date,
      status: "available",
      finder_name: fields.finder_name || "",
      finder_contact: fields.finder_contact || "",
      staff_notes: fields.staff_notes || "",
      created_at: now,
      received_at: now,
      returned_at: null
    };
    this.data.items.push(item);
    this.save();
    return { item_id: item.id, ref: item.ref };
  };

  DemoStore.prototype.updateItem = function (id, fields) {
    var item = this.data.items.find(function (row) { return row.id === id; });
    if (!item) throw storeError("ITEM_NOT_FOUND", "Item not found.");
    if (fields.category) item.category = fields.category;
    if (fields.title) item.title = fields.title;
    if (fields.description) item.description = fields.description;
    if (typeof fields.photo === "string") item.photo = fields.photo;
    if (fields.location) item.found_location = fields.location;
    if (fields.found_date) item.found_date = fields.found_date;
    if (typeof fields.finder_name === "string") item.finder_name = fields.finder_name;
    if (typeof fields.finder_contact === "string") item.finder_contact = fields.finder_contact;
    if (typeof fields.staff_notes === "string") item.staff_notes = fields.staff_notes;
    this.save();
    return item;
  };

  DemoStore.prototype.submitClaim = function (ref, fields) {
    var cleanRef = String(ref || "").trim().toUpperCase();
    var item = this.data.items.find(function (row) { return String(row.ref).toUpperCase() === cleanRef; });
    if (!item) throw storeError("ITEM_NOT_FOUND", "Item not found.");
    if (item.status !== "available") throw storeError("ITEM_NOT_AVAILABLE", "This item is not available to claim.");

    var code = D.makeClaimCode(8);
    while (this.data.claims.some(function (claim) { return claim.claim_code === code; })) {
      code = D.makeClaimCode(8);
    }

    var now = new Date().toISOString();
    var claim = {
      id: D.uid("claim"),
      item_id: item.id,
      claim_code: code,
      claimant_name: fields.name,
      claimant_contact: fields.contact,
      proof: fields.proof,
      status: "pending",
      staff_response: "",
      responded_by: "",
      created_at: now,
      reviewed_at: null,
      updated_at: now,
      collected_at: null
    };
    this.data.claims.push(claim);
    item.status = "claim_pending";
    this.save();
    return { claim_code: code, claim_id: claim.id, item_ref: item.ref, item_title: item.title };
  };

  DemoStore.prototype.getClaimStatus = function (code) {
    var cleanCode = String(code || "").trim().toUpperCase();
    var claim = this.data.claims.find(function (row) { return String(row.claim_code).toUpperCase() === cleanCode; });
    if (!claim) return null;
    var item = this.data.items.find(function (row) { return row.id === claim.item_id; });
    return {
      claim_code: claim.claim_code,
      claim_status: claim.status,
      staff_response: claim.staff_response || "",
      responded_by: claim.responded_by || "",
      item_ref: item ? item.ref : "—",
      item_title: item ? item.title : "Item",
      found_location: item ? item.found_location : "",
      submitted_at: claim.created_at,
      reviewed_at: claim.reviewed_at,
      updated_at: claim.updated_at,
      collected_at: claim.collected_at
    };
  };

  DemoStore.prototype.getLostReportStatus = function (code) {
    var clean = String(code || "").trim().toUpperCase();
    var rep = this.data.lostReports.find(function (r) {
      return String(r.track_code).toUpperCase() === clean || String(r.lost_ref).toUpperCase() === clean;
    });
    if (!rep) return null;
    var unlocked = String(rep.track_code).toUpperCase() === clean;
    var messages = unlocked
      ? this.data.lostMessages.filter(function (m) { return m.lost_report_id === rep.id; })
      : [];
    var matchedItem = rep.matched_item_ref
      ? this.listPublicItems().find(function (i) { return i.ref.toUpperCase() === rep.matched_item_ref.toUpperCase(); }) || null
      : null;
    return {
      kind: "lost",
      unlocked: unlocked,
      lost_ref: rep.lost_ref,
      track_code: unlocked ? rep.track_code : undefined,
      category: rep.category,
      title: rep.title,
      description: rep.description,
      lost_location: rep.lost_location,
      lost_date: rep.lost_date,
      urgency: rep.urgency,
      status: rep.status,
      matched_item_ref: rep.matched_item_ref,
      matched_item: matchedItem,
      suggested_matches: localMatchLost(rep, this.listPublicItems()),
      staff_response: rep.staff_response,
      responded_by: rep.responded_by,
      responded_at: rep.responded_at,
      messages: messages,
      created_at: rep.created_at,
      updated_at: rep.updated_at
    };
  };

  DemoStore.prototype.replyLostReport = function (code, message) {
    var clean = String(code || "").trim().toUpperCase();
    var rep = this.data.lostReports.find(function (r) { return String(r.track_code).toUpperCase() === clean; });
    if (!rep) throw storeError("REPORT_NOT_FOUND", "Lost item report not found.");
    var now = new Date().toISOString();
    this.data.lostMessages.push({
      id: D.uid("msg"),
      lost_report_id: rep.id,
      sender_role: "owner",
      sender_name: rep.reporter_name,
      message: message,
      created_at: now
    });
    rep.updated_at = now;
    this.save();
    return this.getLostReportStatus(clean);
  };

  DemoStore.prototype.setupAdmin = function (fields) {
    var pw = String(fields.password || "");
    if (pw.length < 10) throw storeError("WEAK_PASSWORD", "Password must be at least 10 characters.");
    var cleanEmail = String(fields.email || "").trim().toLowerCase();
    var cleanName = String(fields.display_name || "Local Staff").trim();
    try {
      window.localStorage.setItem(DEMO_PASS_HASH_KEY, JSON.stringify({ email: cleanEmail, display_name: cleanName, password: pw }));
      window.sessionStorage.setItem(DEMO_SESSION_KEY, "1");
    } catch (e) { /* ignore */ }
    this.setupRequired = false;
    return { user: { email: cleanEmail, display_name: cleanName, role: "admin" } };
  };

  DemoStore.prototype.signIn = function (email, password) {
    var saved = null;
    try { saved = JSON.parse(window.localStorage.getItem(DEMO_PASS_HASH_KEY) || "null"); } catch (e) { saved = null; }
    var cleanEmail = String(email || "").trim().toLowerCase();
    if (!saved || cleanEmail !== saved.email || String(password || "") !== saved.password) {
      throw storeError("INVALID_CREDENTIALS", "Incorrect email or password.");
    }
    try { window.sessionStorage.setItem(DEMO_SESSION_KEY, "1"); } catch (e) { /* ignore */ }
    return { user: { email: saved.email, display_name: saved.display_name || "Local Staff", role: "admin" } };
  };

  DemoStore.prototype.getSession = function () {
    try {
      if (window.sessionStorage.getItem(DEMO_SESSION_KEY) !== "1") return null;
      var saved = JSON.parse(window.localStorage.getItem(DEMO_PASS_HASH_KEY) || "null");
      return {
        user: {
          email: (saved && saved.email) || "local@library",
          display_name: (saved && saved.display_name) || "Local Staff",
          role: "admin"
        }
      };
    } catch (e) {
      return null;
    }
  };

  DemoStore.prototype.signOut = function () {
    try { window.sessionStorage.removeItem(DEMO_SESSION_KEY); } catch (e) { /* ignore */ }
  };

  DemoStore.prototype.listItems = function () {
    return this.data.items.slice().sort(byNewest);
  };

  DemoStore.prototype.listClaims = function () {
    var items = this.data.items;
    return this.data.claims.map(function (claim) {
      var item = items.find(function (row) { return row.id === claim.item_id; }) || null;
      return Object.assign({}, claim, { items: item });
    }).sort(byNewest);
  };

  DemoStore.prototype.listLostReports = function () {
    var msgs = this.data.lostMessages;
    var pub = this.listPublicItems();
    return this.data.lostReports.map(function (r) {
      return Object.assign({}, r, {
        messages: msgs.filter(function (m) { return m.lost_report_id === r.id; }),
        suggested_matches: localMatchLost(r, pub)
      });
    }).sort(byNewest);
  };

  DemoStore.prototype.confirmReceipt = function (id) {
    var item = this.data.items.find(function (row) { return row.id === id; });
    if (!item) throw storeError("ITEM_NOT_FOUND", "Item not found.");
    if (item.status !== "pending_dropoff") throw storeError("ALREADY_RECEIVED", "This item has already been received.");
    item.status = "available";
    item.received_at = new Date().toISOString();
    this.save();
    return item;
  };

  DemoStore.prototype.reviewClaim = function (id, decision, staffResponse) {
    var claim = this.data.claims.find(function (row) { return row.id === id; });
    if (!claim) throw storeError("CLAIM_NOT_FOUND", "Claim not found.");
    if (claim.status !== "pending") throw storeError("ALREADY_REVIEWED", "This claim has already been reviewed.");
    var item = this.data.items.find(function (row) { return row.id === claim.item_id; });
    if (!item) throw storeError("ITEM_NOT_FOUND", "Item not found.");

    var now = new Date().toISOString();
    claim.staff_response = staffResponse || "";
    claim.responded_by = "Library Staff";
    if (decision === "approved") {
      claim.status = "approved";
      claim.reviewed_at = now;
      claim.updated_at = now;
      this.data.claims.forEach(function (other) {
        if (other.item_id === claim.item_id && other.id !== claim.id && other.status === "pending") {
          other.status = "rejected";
          other.reviewed_at = now;
          other.updated_at = now;
        }
      });
      item.status = "ready";
    } else if (decision === "rejected") {
      claim.status = "rejected";
      claim.reviewed_at = now;
      claim.updated_at = now;
      var stillPending = this.data.claims.some(function (other) {
        return other.item_id === claim.item_id && other.status === "pending";
      });
      if (!stillPending && item.status === "claim_pending") item.status = "available";
    } else {
      throw storeError("BAD_DECISION", "Unknown review decision.");
    }
    this.save();
    return claim;
  };

  DemoStore.prototype.markReturned = function (id, claimCode) {
    var item = this.data.items.find(function (row) { return row.id === id; });
    if (!item) throw storeError("ITEM_NOT_FOUND", "Item not found.");
    if (item.status === "claim_pending") throw storeError("CLAIM_IN_REVIEW", "Review the pending claim before closing this item.");
    if (["ready", "available"].indexOf(item.status) === -1) throw storeError("NOT_RETURNABLE", "This item cannot be marked as returned.");

    if (item.status === "ready") {
      var approved = this.data.claims.find(function (c) { return c.item_id === item.id && c.status === "approved"; });
      if (approved && String(claimCode || "").trim().toUpperCase() !== approved.claim_code.toUpperCase()) {
        throw storeError("CLAIM_CODE_MISMATCH", "Verification claim code does not match.");
      }
    }

    var now = new Date().toISOString();
    item.status = "returned";
    item.returned_at = now;
    this.data.claims.forEach(function (claim) {
      if (claim.item_id === item.id && claim.status === "approved") {
        claim.status = "collected";
        claim.collected_at = now;
        claim.updated_at = now;
      }
    });
    this.save();
    return item;
  };

  DemoStore.prototype.archiveItem = function (id) {
    var item = this.data.items.find(function (row) { return row.id === id; });
    if (!item) throw storeError("ITEM_NOT_FOUND", "Item not found.");
    if (["claim_pending", "ready"].indexOf(item.status) !== -1) throw storeError("ITEM_BUSY", "Resolve the claim before archiving this item.");
    item.status = "archived";
    this.save();
    return item;
  };

  DemoStore.prototype.respondLostReport = function (id, payload) {
    var rep = this.data.lostReports.find(function (r) { return r.id === id; });
    if (!rep) throw storeError("REPORT_NOT_FOUND", "Lost report not found.");
    var now = new Date().toISOString();
    if (payload.status) rep.status = payload.status;
    else if (payload.matched_item_ref && rep.status === "open") rep.status = "matched";
    else if (rep.status === "open") rep.status = "investigating";
    if (payload.matched_item_ref) rep.matched_item_ref = String(payload.matched_item_ref).toUpperCase();
    if (payload.message) {
      rep.staff_response = payload.message;
      rep.responded_by = "Library Staff";
      rep.responded_at = now;
      this.data.lostMessages.push({
        id: D.uid("msg"),
        lost_report_id: rep.id,
        sender_role: "library",
        sender_name: cfg.LIBRARY_NAME || "Central Library",
        message: payload.message,
        created_at: now
      });
    }
    rep.updated_at = now;
    this.save();
    return rep;
  };

  /* ------------------------------------------------------------------ */
  /* Supabase Live store (if static hosting + Supabase configured)       */
  /* ------------------------------------------------------------------ */

  function LiveStore() {
    this.mode = "live";
    this.backend = "supabase";
    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      throw storeError("SDK_MISSING", "Supabase library did not load.");
    }
    this.client = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
    });
  }

  LiveStore.prototype.init = function () { return this; };

  LiveStore.prototype.raise = function (error) {
    if (!error) return;
    var wrapped = new Error(error.message || "REQUEST_FAILED");
    wrapped.code = error.code || "REQUEST_FAILED";
    wrapped.details = error;
    throw wrapped;
  };

  LiveStore.prototype.listPublicItems = function () {
    var self = this;
    return this.client.from("public_items").select("*").order("created_at", { ascending: false })
      .then(function (result) { self.raise(result.error); return result.data || []; });
  };

  LiveStore.prototype.listPublicLostReports = function () {
    var self = this;
    return this.client.from("public_lost_reports").select("*").order("created_at", { ascending: false })
      .then(function (result) { self.raise(result.error); return result.data || []; });
  };

  LiveStore.prototype.getPublicStats = function () {
    var self = this;
    return Promise.all([this.listPublicItems(), this.listPublicLostReports()]).then(function (res) {
      return computeStats(res[0], res[1]);
    });
  };

  LiveStore.prototype.reportItem = function (fields) {
    var self = this;
    return this.client.rpc("report_found_item", {
      p_category: fields.category, p_title: fields.title, p_description: fields.description,
      p_location: fields.location, p_found_date: fields.found_date,
      p_finder_name: fields.finder_name || null, p_finder_contact: fields.finder_contact || null,
      p_photo: fields.photo || null
    }).then(function (result) { self.raise(result.error); return result.data && result.data[0]; });
  };

  LiveStore.prototype.postLostReport = function (fields) {
    var self = this;
    return this.client.rpc("post_lost_report", {
      p_category: fields.category, p_title: fields.title, p_description: fields.description,
      p_location: fields.location, p_lost_date: fields.lost_date, p_urgency: fields.urgency || "normal",
      p_name: fields.reporter_name, p_contact: fields.reporter_contact, p_photo: fields.photo || null
    }).then(function (result) { self.raise(result.error); return result.data && result.data[0]; });
  };

  LiveStore.prototype.staffLogItem = function (fields) {
    var self = this;
    return this.client.rpc("staff_log_item", {
      p_category: fields.category, p_title: fields.title, p_description: fields.description,
      p_location: fields.location, p_found_date: fields.found_date,
      p_finder_name: fields.finder_name || null, p_finder_contact: fields.finder_contact || null,
      p_staff_notes: fields.staff_notes || null, p_photo: fields.photo || null
    }).then(function (result) { self.raise(result.error); return result.data && result.data[0]; });
  };

  LiveStore.prototype.updateItem = function (id, fields) {
    var self = this;
    return this.client.rpc("staff_update_item", {
      p_item_id: id, p_category: fields.category, p_title: fields.title, p_description: fields.description,
      p_location: fields.location, p_found_date: fields.found_date,
      p_finder_name: fields.finder_name || null, p_finder_contact: fields.finder_contact || null,
      p_staff_notes: fields.staff_notes || null, p_photo: fields.photo || null
    }).then(function (result) { self.raise(result.error); return true; });
  };

  LiveStore.prototype.submitClaim = function (ref, fields) {
    var self = this;
    return this.client.rpc("submit_claim", {
      p_ref: ref, p_name: fields.name, p_contact: fields.contact, p_proof: fields.proof
    }).then(function (result) { self.raise(result.error); return result.data && result.data[0]; });
  };

  LiveStore.prototype.getClaimStatus = function (code) {
    var self = this;
    return this.client.rpc("get_claim_status", { p_code: code })
      .then(function (result) { self.raise(result.error); return result.data && result.data[0] ? result.data[0] : null; });
  };

  LiveStore.prototype.getLostReportStatus = function (code) {
    var self = this;
    return this.client.rpc("get_lost_report_status", { p_code: code })
      .then(function (result) { self.raise(result.error); return result.data || null; });
  };

  LiveStore.prototype.replyLostReport = function (code, message) {
    var self = this;
    return this.client.rpc("add_owner_lost_reply", { p_code: code, p_message: message })
      .then(function (result) { self.raise(result.error); return result.data; });
  };

  LiveStore.prototype.signIn = function (email, password) {
    var self = this;
    return this.client.auth.signInWithPassword({ email: email, password: password })
      .then(function (result) { self.raise(result.error); return result.data.session; });
  };

  LiveStore.prototype.getSession = function () {
    return this.client.auth.getSession().then(function (result) { return result.data.session || null; });
  };

  LiveStore.prototype.signOut = function () {
    var self = this;
    return this.client.auth.signOut().then(function (result) { self.raise(result.error); });
  };

  LiveStore.prototype.listItems = function () {
    var self = this;
    return this.client.from("items").select("*").order("created_at", { ascending: false })
      .then(function (result) { self.raise(result.error); return result.data || []; });
  };

  LiveStore.prototype.listClaims = function () {
    var self = this;
    return this.client.from("claims").select("*, items(*)").order("created_at", { ascending: false })
      .then(function (result) { self.raise(result.error); return result.data || []; });
  };

  LiveStore.prototype.listLostReports = function () {
    var self = this;
    return this.client.from("lost_reports").select("*, lost_messages(*)").order("created_at", { ascending: false })
      .then(function (result) {
        self.raise(result.error);
        return (result.data || []).map(function (r) {
          r.messages = r.lost_messages || [];
          return r;
        });
      });
  };

  LiveStore.prototype.confirmReceipt = function (id) {
    var self = this;
    return this.client.rpc("confirm_item_received", { p_item_id: id })
      .then(function (result) { self.raise(result.error); return true; });
  };

  LiveStore.prototype.reviewClaim = function (id, decision, staffResponse) {
    var self = this;
    return this.client.rpc("review_claim", { p_claim_id: id, p_decision: decision, p_response: staffResponse || null })
      .then(function (result) { self.raise(result.error); return true; });
  };

  LiveStore.prototype.markReturned = function (id, claimCode) {
    var self = this;
    return this.client.rpc("mark_item_returned", { p_item_id: id, p_claim_code: claimCode || null })
      .then(function (result) { self.raise(result.error); return true; });
  };

  LiveStore.prototype.archiveItem = function (id) {
    var self = this;
    return this.client.rpc("archive_item", { p_item_id: id })
      .then(function (result) { self.raise(result.error); return true; });
  };

  LiveStore.prototype.respondLostReport = function (id, payload) {
    var self = this;
    return this.client.rpc("staff_respond_lost_report", {
      p_lost_id: id,
      p_status: payload.status || null,
      p_matched_ref: payload.matched_item_ref || null,
      p_message: payload.message || null
    }).then(function (result) { self.raise(result.error); return true; });
  };

  /* ------------------------------------------------------------------ */
  /* Mode detection                                                      */
  /* ------------------------------------------------------------------ */

  async function detectMode() {
    if (cfg.FORCE_DEMO) return { mode: "demo", reason: "forced" };
    try {
      if (new URLSearchParams(window.location.search).get("demo") === "1") {
        return { mode: "demo", reason: "url" };
      }
    } catch (error) {
      /* ignore malformed URLs */
    }

    // 1. Prefer live Campus Server API when served over HTTP/HTTPS
    if (window.location.protocol === "http:" || window.location.protocol === "https:") {
      var controller = new AbortController();
      var timer = setTimeout(function () { controller.abort(); }, 2500);
      try {
        var healthRes = await fetch("/api/health", { credentials: "same-origin", signal: controller.signal });
        clearTimeout(timer);
        if (healthRes.ok) {
          var health = await healthRes.json();
          if (health && health.ok && health.mode === "server") {
            return { mode: "server", reason: "server", health: health };
          }
        }
      } catch (error) {
        clearTimeout(timer);
      }
    }

    // 2. Otherwise check Supabase if configured
    if (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && window.supabase && typeof window.supabase.createClient === "function" && navigator.onLine) {
      var base = String(cfg.SUPABASE_URL).replace(/\/+$/, "");
      var sbCtrl = new AbortController();
      var sbTimer = setTimeout(function () { sbCtrl.abort(); }, 4000);
      try {
        var response = await fetch(base + "/rest/v1/public_items?select=ref&limit=1", {
          headers: { apikey: cfg.SUPABASE_ANON_KEY, Authorization: "Bearer " + cfg.SUPABASE_ANON_KEY },
          signal: sbCtrl.signal
        });
        clearTimeout(sbTimer);
        if (response.ok) return { mode: "live", reason: "connected" };
      } catch (error) {
        clearTimeout(sbTimer);
      }
    }

    return { mode: "demo", reason: "local-preview" };
  }

  async function createStore() {
    var detected = await detectMode();
    var store;
    if (detected.mode === "server") {
      store = new ServerStore(detected.health);
    } else if (detected.mode === "live") {
      try {
        store = new LiveStore();
      } catch (error) {
        store = new DemoStore();
        detected = { mode: "demo", reason: "sdk-missing" };
      }
    } else {
      store = new DemoStore();
    }
    await store.init();
    store.reason = detected.reason;
    window.LFS_MODE = store.mode;
    window.LFS_BACKEND = store.backend;
    return store;
  }

  window.LFSStore = {
    createStore: createStore,
    computeStats: computeStats
  };
})();
