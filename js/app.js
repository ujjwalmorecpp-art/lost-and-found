/* Lost & Found Station — application logic */
(function () {
  "use strict";

  var D = window.LFS_DATA;
  var cfg = window.LFS_CONFIG || {};
  var $ = function (selector, root) { return (root || document).querySelector(selector); };
  var $$ = function (selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); };
  var esc = D.escapeHtml;

  var state = {
    store: null,
    mode: "demo",
    backend: "local",
    route: "home",
    boardTab: "found",
    publicItems: [],
    publicLost: [],
    filters: { q: "", category: "all", location: "", status: "active" },
    staffTab: "overview",
    staffUser: null,
    staffItems: [],
    staffClaims: [],
    staffLost: [],
    staffUsers: [],
    securityEvents: [],
    integrity: null,
    totpSetup: null,
    itemSearch: "",
    itemStatus: "all",
    claimFilter: "pending",
    lostFilter: "active",
    lastReport: null,
    lastLost: null,
    prefillReport: null,
    pendingTrackCode: null,
    activeTrackCode: null,
    pendingCollection: null
  };

  var lastFocusedElement = null;
  var sseRefreshTimer = null;

  var PAGE_TITLES = {
    home: "Lost & Found Station | Campus Library",
    found: "Live Board | Lost & Found Station",
    lost: "Post a Lost Item | Lost & Found Station",
    report: "Report a Found Item | Lost & Found Station",
    track: "Track & Replies | Lost & Found Station",
    staff: "Library Desk | Lost & Found Station"
  };

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */

  document.addEventListener("DOMContentLoaded", boot);

  async function boot() {
    try {
      setupChrome();
      state.store = await window.LFSStore.createStore();
      state.mode = state.store.mode;
      state.backend = state.store.backend || "local";
      updateModeIndicator();

      if (typeof state.store.subscribeEvents === "function") {
        window.__lfsEventHandler = handleLiveEvent;
        state.store.subscribeEvents(handleLiveEvent);
      }

      window.addEventListener("hashchange", handleRoute);
      await handleRoute();
    } catch (error) {
      console.error(error);
      showBootError(error);
    } finally {
      hideBootLoader();
    }
  }

  function handleLiveEvent(eventName, payload) {
    if (eventName === "staff:alert" && state.route === "staff" && state.staffUser) {
      var msg = "Live desk update";
      if (payload && payload.kind === "lost_posted") msg = "New lost item posted: " + (payload.ref || "") + " (" + (payload.title || "") + ")";
      else if (payload && payload.kind === "found_reported") msg = "New found item reported: " + (payload.ref || "");
      else if (payload && payload.kind === "claim_submitted") msg = "New claim submitted for " + (payload.ref || "");
      else if (payload && payload.kind === "owner_reply") msg = "Owner replied on " + (payload.ref || "");
      toast(msg, "info");
    }

    window.clearTimeout(sseRefreshTimer);
    sseRefreshTimer = window.setTimeout(async function () {
      try {
        if (state.route === "home") await renderHome();
        else if (state.route === "found") await renderFound();
        else if (state.route === "track" && state.activeTrackCode) await lookupTrack(state.activeTrackCode, true);
        else if (state.route === "staff" && state.staffUser && !$("#modal-root").classList.contains("is-open")) {
          await refreshAdmin(true);
        }
      } catch (e) {
        /* ignore background refresh errors */
      }
    }, 250);
  }

  function setupChrome() {
    var year = $("#year");
    if (year) year.textContent = new Date().getFullYear();

    applyConfigLabels();
    populateStaticSelects();

    var today = D.todayInputValue();
    var reportDate = $("#report-date");
    if (reportDate) {
      reportDate.max = today;
      reportDate.value = today;
    }
    var lostDate = $("#lost-date");
    if (lostDate) {
      lostDate.max = today;
      lostDate.value = today;
    }

    var menuToggle = $("#menu-toggle");
    if (menuToggle) {
      menuToggle.addEventListener("click", function () { toggleMenu(); });
    }

    document.addEventListener("click", handleDocumentClick);
    document.addEventListener("submit", handleDocumentSubmit);
    document.addEventListener("input", handleDocumentInput);
    document.addEventListener("change", handleDocumentChange);
    document.addEventListener("keydown", handleDocumentKeydown);

    var modalRoot = $("#modal-root");
    if (modalRoot) {
      modalRoot.addEventListener("click", function (event) {
        if (event.target === modalRoot) closeModal();
      });
    }
  }

  function applyConfigLabels() {
    var library = cfg.LIBRARY_NAME || "Central Library";
    $$("[data-library]").forEach(function (node) {
      node.textContent = library;
    });
  }

  function populateStaticSelects() {
    var reportCat = $("#report-category");
    if (reportCat) reportCat.innerHTML = optionsHtml(D.CATEGORIES, "", "Choose a category");
    var reportLoc = $("#report-location");
    if (reportLoc) reportLoc.innerHTML = optionsHtml(D.LOCATIONS, "", "Choose a location");

    var lostCat = $("#lost-category");
    if (lostCat) lostCat.innerHTML = optionsHtml(D.CATEGORIES, "", "Choose a category");
    var lostLoc = $("#lost-location");
    if (lostLoc) lostLoc.innerHTML = optionsHtml(D.LOCATIONS, "", "Choose a location");

    var foundLoc = $("#found-location");
    if (foundLoc) foundLoc.innerHTML = optionsHtml(D.LOCATIONS, state.filters.location, "All locations");
  }

  function hideBootLoader() {
    var loader = $("#boot-loader");
    if (!loader) return;
    loader.classList.add("is-hidden");
    window.setTimeout(function () {
      if (loader.parentNode) loader.parentNode.removeChild(loader);
    }, 320);
  }

  function showBootError(error) {
    var loader = $("#boot-loader");
    if (!loader) return;
    loader.innerHTML = '<div class="login-wrap"><div class="card login-card">' +
      '<span class="login-icon">' + icon("alert") + '</span>' +
      '<h1>Could not open the app</h1>' +
      '<p>Please refresh the page. If the problem continues, open the browser console for details.</p>' +
      '<div class="login-note">' + icon("info") + '<span>' + esc(error && error.message ? error.message : "Unknown error") + '</span></div>' +
      '</div></div>';
  }

  function toggleMenu(force) {
    var open = typeof force === "boolean" ? force : !document.body.classList.contains("menu-open");
    document.body.classList.toggle("menu-open", open);
    var button = $("#menu-toggle");
    if (button) button.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function closeMenu() {
    toggleMenu(false);
  }

  /* ------------------------------------------------------------------ */
  /* Router                                                              */
  /* ------------------------------------------------------------------ */

  function getRoute() {
    var raw = String(window.location.hash || "").replace(/^#\/?/, "").split("?")[0];
    if (!raw) return "home";
    if (raw.indexOf("staff") === 0) return "staff";
    return ["found", "lost", "report", "track"].indexOf(raw) !== -1 ? raw : "home";
  }

  async function handleRoute() {
    var route = getRoute();
    var previousRoute = state.route;
    state.route = route;

    $$(".view").forEach(function (view) {
      view.classList.toggle("is-active", view.id === "view-" + route);
    });
    $$("[data-nav]").forEach(function (link) {
      link.classList.toggle("is-active", link.getAttribute("data-nav") === route);
    });
    document.title = PAGE_TITLES[route] || PAGE_TITLES.home;
    closeMenu();
    closeModal();
    window.scrollTo(0, 0);

    try {
      if (route === "home") {
        await renderHome();
      } else if (route === "found") {
        await renderFound();
      } else if (route === "staff") {
        await renderStaff();
      } else if (route === "lost") {
        if (state.lastLost) resetLostForm(false);
      } else if (route === "report") {
        if (state.lastReport) resetReportForm(false);
        if (state.prefillReport) {
          applyReportPrefill(state.prefillReport);
          state.prefillReport = null;
        }
      } else if (route === "track") {
        var trackInput = $("#track-code");
        if (state.pendingTrackCode) {
          var pendingCode = state.pendingTrackCode;
          state.pendingTrackCode = null;
          if (trackInput) trackInput.value = pendingCode;
          await lookupTrack(pendingCode);
        } else if (previousRoute !== "track") {
          state.activeTrackCode = null;
          if (trackInput) trackInput.value = "";
          var trackResult = $("#track-result");
          if (trackResult) trackResult.innerHTML = "";
        }
      }
    } catch (error) {
      console.error(error);
      toast(friendlyError(error), "error");
    }
  }

  function updateModeIndicator() {
    var indicator = $("#mode-indicator");
    if (!indicator) return;
    if (state.backend === "server") {
      indicator.className = "mode-indicator";
      indicator.textContent = "Live · Campus SQLite Server (Protected)";
      indicator.title = "Connected to the persistent Campus Server with automatic backups and staff authentication.";
    } else if (state.mode === "live") {
      indicator.className = "mode-indicator";
      indicator.textContent = "Live · Shared Supabase database";
      indicator.title = "Connected to the live Supabase database.";
    } else {
      indicator.className = "mode-indicator demo";
      indicator.textContent = "Local preview · Start server (npm start) for live mode";
      indicator.title = "Opened directly in browser without the backend server. Run npm start for live multi-user persistence.";
    }
  }

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function icon(name, className) {
    return '<svg class="icon' + (className ? " " + className : "") + '" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
  }

  function optionsHtml(items, selected, placeholder) {
    var html = placeholder ? '<option value="">' + esc(placeholder) + "</option>" : "";
    items.forEach(function (item) {
      var value = typeof item === "string" ? item : item.id;
      var label = typeof item === "string" ? item : item.label;
      html += '<option value="' + esc(value) + '"' + (String(value) === String(selected) ? " selected" : "") + ">" + esc(label) + "</option>";
    });
    return html;
  }

  function statusBadge(status) {
    var meta = D.statusMeta(status);
    return '<span class="badge badge-' + meta.tone + '">' + esc(meta.label) + "</span>";
  }

  function claimBadge(status) {
    var meta = D.claimStatusMeta(status);
    return '<span class="badge badge-' + meta.tone + '">' + esc(meta.label) + "</span>";
  }

  function lostBadge(status) {
    var meta = D.lostStatusMeta(status);
    return '<span class="badge badge-' + meta.tone + '">' + esc(meta.label) + "</span>";
  }

  function itemCard(item) {
    var category = D.categoryMeta(item.category);
    var claimable = item.status === "available";
    var photo = D.safePhotoUrl(item.photo);
    return '<article class="item-card' + (photo ? " has-photo" : "") + '">' +
      (photo
        ? '<div class="item-photo"><img src="' + esc(photo) + '" alt="Photo of ' + esc(item.title) + '" loading="lazy"></div>'
        : "") +
      '<div class="item-top">' +
        '<span class="item-icon">' + icon(category.icon) + "</span>" +
        statusBadge(item.status) +
      "</div>" +
      "<div>" +
        '<p class="ref">' + esc(item.ref) + "</p>" +
        "<h3>" + esc(item.title) + "</h3>" +
      "</div>" +
      '<p class="item-desc">' + esc(item.description) + "</p>" +
      '<div class="item-meta">' +
        "<span>" + icon("pin") + " " + esc(item.found_location) + "</span>" +
        "<span>" + icon("calendar") + " " + D.formatDate(item.found_date) + "</span>" +
      "</div>" +
      '<div class="item-footer">' +
        '<span class="item-cat">' + esc(category.label) + "</span>" +
        '<button type="button" class="btn ' + (claimable ? "btn-primary" : "btn-secondary") + ' btn-xs" data-open-item="' + esc(item.ref) + '">' +
          (claimable ? "View &amp; claim" : "View details") +
        "</button>" +
      "</div>" +
    "</article>";
  }

  function lostPublicCard(rep) {
    var category = D.categoryMeta(rep.category);
    var urgent = rep.urgency === "urgent";
    var photo = D.safePhotoUrl(rep.photo);
    return '<article class="item-card' + (photo ? " has-photo" : "") + (urgent ? " is-urgent" : "") + '">' +
      (photo
        ? '<div class="item-photo"><img src="' + esc(photo) + '" alt="Reference photo of ' + esc(rep.title) + '" loading="lazy"></div>'
        : "") +
      '<div class="item-top">' +
        '<span class="item-icon">' + icon(category.icon) + "</span>" +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">' +
          (urgent ? '<span class="badge badge-urgent">Urgent</span>' : "") +
          lostBadge(rep.status) +
        "</div>" +
      "</div>" +
      "<div>" +
        '<p class="ref">' + esc(rep.lost_ref) + (rep.matched_item_ref ? " · Matched " + esc(rep.matched_item_ref) : "") + "</p>" +
        "<h3>" + esc(rep.title) + "</h3>" +
      "</div>" +
      '<p class="item-desc">' + esc(rep.description) + "</p>" +
      (rep.staff_response
        ? '<div class="item-staff-reply"><strong>Library desk update</strong>' + esc(truncate(rep.staff_response, 110)) + "</div>"
        : "") +
      '<div class="item-meta">' +
        "<span>" + icon("pin") + " " + esc(rep.lost_location) + "</span>" +
        "<span>" + icon("calendar") + " " + D.formatDate(rep.lost_date) + "</span>" +
      "</div>" +
      '<div class="item-footer">' +
        '<span class="item-cat">' + esc(category.label) + "</span>" +
        '<button type="button" class="btn btn-secondary btn-xs" data-found-match="' + esc(rep.lost_ref) + '">I found this</button>' +
      "</div>" +
    "</article>";
  }

  function emptyState(title, text, actionHtml) {
    return '<div class="empty-state">' +
      '<span class="empty-icon">' + icon("box") + "</span>" +
      "<h3>" + esc(title) + "</h3>" +
      "<p>" + esc(text) + "</p>" +
      (actionHtml || "") +
    "</div>";
  }

  function skeletons(count) {
    var html = "";
    for (var i = 0; i < count; i += 1) html += '<div class="item-skeleton"></div>';
    return html;
  }

  function statHtml(iconName, tone, value, label) {
    return '<div class="stat">' +
      '<span class="stat-icon ' + (tone || "") + '">' + icon(iconName) + "</span>" +
      "<div><strong>" + esc(value) + "</strong><span>" + esc(label) + "</span></div>" +
    "</div>";
  }

  /* ------------------------------------------------------------------ */
  /* Home                                                                */
  /* ------------------------------------------------------------------ */

  async function renderHome() {
    var statsEl = $("#home-stats");
    var recentEl = $("#home-recent");
    if (!statsEl || !recentEl) return;

    try {
      var results = await Promise.all([
        state.store.listPublicItems(),
        state.store.getPublicStats(),
        typeof state.store.listPublicLostReports === "function" ? state.store.listPublicLostReports() : Promise.resolve([])
      ]);
      var items = results[0];
      var stats = results[1];
      state.publicItems = items;
      state.publicLost = results[2] || [];

      statsEl.innerHTML =
        statHtml("library", "", stats.atLibrary, "Items held at library") +
        statHtml("search", "orange", stats.lostActive || 0, "Active lost requests") +
        statHtml("check", "blue", stats.returned, "Returned to owners");

      var active = items.filter(function (item) {
        return D.ACTIVE_STATUSES.indexOf(item.status) !== -1;
      });
      var recent = active.slice(0, 3);

      recentEl.innerHTML = recent.length
        ? recent.map(itemCard).join("")
        : emptyState(
            "No found items on the board yet",
            "Lost something? Post a lost item request so library staff can respond. Found something? Report it and hand it to the library desk.",
            '<div class="btn-row" style="justify-content:center"><a class="btn btn-accent btn-sm" href="#/lost">I lost something</a><a class="btn btn-primary btn-sm" href="#/report">Report found item</a></div>'
          );
    } catch (error) {
      console.error(error);
      statsEl.innerHTML =
        statHtml("library", "", "—", "Items held at library") +
        statHtml("search", "orange", "—", "Active lost requests") +
        statHtml("check", "blue", "—", "Returned to owners");
      recentEl.innerHTML = emptyState(
        "Could not load the board",
        friendlyError(error),
        '<button type="button" class="btn btn-secondary btn-sm" data-retry-route>Try again</button>'
      );
    }
  }

  /* ------------------------------------------------------------------ */
  /* Found & Lost public board                                           */
  /* ------------------------------------------------------------------ */

  async function renderFound() {
    var grid = $("#found-grid");
    var count = $("#found-count");
    if (!grid) return;

    grid.innerHTML = skeletons(3);
    if (count) count.textContent = "Loading board…";

    try {
      var results = await Promise.all([
        state.store.listPublicItems(),
        typeof state.store.listPublicLostReports === "function" ? state.store.listPublicLostReports() : Promise.resolve([])
      ]);
      state.publicItems = results[0] || [];
      state.publicLost = results[1] || [];
    } catch (error) {
      console.error(error);
      grid.innerHTML = emptyState(
        "Could not load the board",
        friendlyError(error),
        '<button type="button" class="btn btn-secondary btn-sm" data-retry-route>Try again</button>'
      );
      if (count) count.textContent = "";
      return;
    }

    updateBoardTabs();
    renderCategoryChips();
    syncFoundControls();
    applyFoundFilters();
  }

  function updateBoardTabs() {
    var foundCount = state.publicItems.filter(function (i) { return D.ACTIVE_STATUSES.indexOf(i.status) !== -1; }).length;
    var lostCount = state.publicLost.filter(function (r) { return r.status !== "resolved" && r.status !== "closed"; }).length;
    var fp = $("#board-found-pill");
    var lp = $("#board-lost-pill");
    if (fp) fp.textContent = foundCount;
    if (lp) lp.textContent = lostCount;

    $$("[data-board-tab]").forEach(function (btn) {
      var active = btn.getAttribute("data-board-tab") === state.boardTab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });

    var statusSelect = $("#found-status");
    if (statusSelect) {
      statusSelect.style.display = state.boardTab === "found" ? "" : "none";
    }
  }

  function renderCategoryChips() {
    var container = $("#found-categories");
    if (!container) return;
    var html = '<button type="button" class="chip-btn ' + (state.filters.category === "all" ? "is-active" : "") + '" data-category-filter="all">All items</button>';
    D.CATEGORIES.forEach(function (category) {
      html += '<button type="button" class="chip-btn ' + (state.filters.category === category.id ? "is-active" : "") +
        '" data-category-filter="' + esc(category.id) + '">' + esc(category.label) + "</button>";
    });
    container.innerHTML = html;
  }

  function syncFoundControls() {
    var search = $("#found-search");
    if (search) search.value = state.filters.q;
    var location = $("#found-location");
    if (location) location.value = state.filters.location;
    var status = $("#found-status");
    if (status) status.value = state.filters.status;
  }

  function applyFoundFilters() {
    var grid = $("#found-grid");
    var count = $("#found-count");
    if (!grid) return;

    var filters = state.filters;
    var query = String(filters.q || "").trim().toLowerCase();

    if (state.boardTab === "lost") {
      var lostList = state.publicLost.slice();
      if (filters.category !== "all") {
        lostList = lostList.filter(function (rep) { return rep.category === filters.category; });
      }
      if (filters.location) {
        lostList = lostList.filter(function (rep) { return rep.lost_location === filters.location; });
      }
      if (query) {
        lostList = lostList.filter(function (rep) {
          var category = D.categoryMeta(rep.category).label;
          var haystack = [rep.lost_ref, rep.title, rep.description, rep.lost_location, category].join(" ").toLowerCase();
          return haystack.indexOf(query) !== -1;
        });
      }
      if (count) count.textContent = lostList.length === 1 ? "1 lost request" : lostList.length + " lost requests";
      if (!lostList.length) {
        grid.innerHTML = !state.publicLost.length
          ? emptyState(
              "No active lost item requests",
              "If you lost something on campus, post a lost item request and library staff will respond.",
              '<a class="btn btn-primary btn-sm" href="#/lost">Post a lost item</a>'
            )
          : emptyState(
              "No lost requests match those filters",
              "Try a different search, category, or location.",
              '<button type="button" class="btn btn-secondary btn-sm" data-clear-filters>Clear filters</button>'
            );
        return;
      }
      grid.innerHTML = lostList.map(lostPublicCard).join("");
      return;
    }

    var items = state.publicItems.slice();
    if (filters.status === "active") {
      items = items.filter(function (item) { return D.ACTIVE_STATUSES.indexOf(item.status) !== -1; });
    } else if (filters.status !== "all") {
      items = items.filter(function (item) { return item.status === filters.status; });
    }
    if (filters.category !== "all") {
      items = items.filter(function (item) { return item.category === filters.category; });
    }
    if (filters.location) {
      items = items.filter(function (item) { return item.found_location === filters.location; });
    }
    if (query) {
      items = items.filter(function (item) {
        var category = D.categoryMeta(item.category).label;
        var haystack = [item.ref, item.title, item.description, item.found_location, category].join(" ").toLowerCase();
        return haystack.indexOf(query) !== -1;
      });
    }

    if (count) {
      count.textContent = items.length === 1 ? "1 item found" : items.length + " items found";
    }

    if (!items.length) {
      if (!state.publicItems.length) {
        grid.innerHTML = emptyState(
          "No found items on the board right now",
          "Items appear here after library staff confirm receipt. Lost something? Post a lost item request so staff can reply.",
          '<div class="btn-row" style="justify-content:center"><a class="btn btn-accent btn-sm" href="#/lost">I lost something</a><a class="btn btn-primary btn-sm" href="#/report">Report found item</a></div>'
        );
      } else {
        grid.innerHTML = emptyState(
          "No items match those filters",
          "Try a different search, category, or location.",
          '<button type="button" class="btn btn-secondary btn-sm" data-clear-filters>Clear filters</button>'
        );
      }
      return;
    }

    grid.innerHTML = items.map(itemCard).join("");
  }

  function resetFoundFilters() {
    state.filters = { q: "", category: "all", location: "", status: "active" };
    renderCategoryChips();
    syncFoundControls();
    applyFoundFilters();
  }

  /* ------------------------------------------------------------------ */
  /* Modal                                                               */
  /* ------------------------------------------------------------------ */

  function openModal(options) {
    var root = $("#modal-root");
    if (!root) return;
    if (!root.classList.contains("is-open")) {
      lastFocusedElement = document.activeElement;
    }
    root.innerHTML = '<div class="modal' + (options.wide ? " modal-wide" : "") + '" role="dialog" aria-modal="true" aria-labelledby="modal-title">' +
      '<div class="modal-head">' +
        "<div>" +
          (options.eyebrow ? '<span class="eyebrow">' + esc(options.eyebrow) + "</span>" : "") +
          '<h2 id="modal-title">' + (options.title || "") + "</h2>" +
          (options.subtitle ? "<p>" + options.subtitle + "</p>" : "") +
        "</div>" +
        '<button type="button" class="modal-close" data-close-modal aria-label="Close dialog">' + icon("close") + "</button>" +
      "</div>" +
      '<div class="modal-body">' + (options.body || "") + "</div>" +
    "</div>";
    root.classList.add("is-open");
    root.setAttribute("aria-hidden", "false");
    document.body.classList.add("is-locked");

    void root.offsetWidth;
    var firstField = root.querySelector(".modal-body input, .modal-body select, .modal-body textarea, .modal-actions .btn-primary, .modal-close");
    if (firstField) {
      try { firstField.focus(); } catch (error) { /* ignore */ }
    }

    window.setTimeout(function () {
      if (!root.classList.contains("is-open")) return;
      if (root.contains(document.activeElement)) return;
      var focusTarget = root.querySelector(".modal-body input, .modal-body select, .modal-body textarea, .modal-actions .btn-primary, .modal-close");
      if (focusTarget) focusTarget.focus();
    }, 120);
  }

  function closeModal() {
    var root = $("#modal-root");
    if (!root || !root.classList.contains("is-open")) return;
    root.classList.remove("is-open");
    root.setAttribute("aria-hidden", "true");
    document.body.classList.remove("is-locked");
    window.setTimeout(function () {
      if (!root.classList.contains("is-open")) root.innerHTML = "";
    }, 220);
    if (lastFocusedElement && document.contains(lastFocusedElement)) {
      try { lastFocusedElement.focus(); } catch (error) { /* ignore */ }
    }
    lastFocusedElement = null;
    state.pendingCollection = null;
  }

  function openConfirm(options) {
    openModal({
      eyebrow: options.eyebrow || "Please confirm",
      title: options.title || "Are you sure?",
      body: '<p class="confirm-text">' + options.message + "</p>" +
        (options.extraHtml || "") +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-secondary" data-close-modal>Cancel</button>' +
          '<button type="button" class="btn ' + (options.danger ? "btn-danger" : "btn-primary") + '" id="modal-confirm">' + esc(options.confirmLabel || "Confirm") + "</button>" +
        "</div>"
    });
    var confirmButton = $("#modal-confirm");
    if (!confirmButton) return;
    confirmButton.addEventListener("click", async function () {
      var replyEl = $("#confirm-staff-reply");
      var replyVal = replyEl ? replyEl.value.trim() : "";
      setBusy(confirmButton, true, "Working…");
      try {
        await options.onConfirm(replyVal);
        closeModal();
      } catch (error) {
        console.error(error);
        setBusy(confirmButton, false);
        toast(friendlyError(error), "error");
      }
    });
  }

  function trapFocus(event, root) {
    var focusable = $$('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', root);
    if (!focusable.length) return;
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Item detail + claim                                                 */
  /* ------------------------------------------------------------------ */

  function findPublicItem(ref) {
    var clean = String(ref || "").toUpperCase();
    var item = state.publicItems.find(function (row) { return String(row.ref).toUpperCase() === clean; });
    if (item) return item;
    return state.staffItems.find(function (row) { return String(row.ref).toUpperCase() === clean; }) || null;
  }

  async function openItemModal(ref) {
    var item = findPublicItem(ref);
    if (!item && state.store) {
      try {
        state.publicItems = await state.store.listPublicItems();
        item = findPublicItem(ref);
      } catch (e) { /* ignore */ }
    }
    if (!item) {
      toast("That item could not be found. Refresh the board and try again.", "error");
      return;
    }
    var category = D.categoryMeta(item.category);
    var meta = D.statusMeta(item.status);
    var photo = D.safePhotoUrl(item.photo);
    var body = (photo
        ? '<div class="detail-photo"><img src="' + esc(photo) + '" alt="Photo of ' + esc(item.title) + '"></div>'
        : "") +
      '<div class="detail-badges">' + statusBadge(item.status) + '<span class="item-cat">' + esc(category.label) + "</span></div>" +
      '<p class="detail-desc">' + esc(item.description) + "</p>" +
      '<div class="detail-grid">' +
        "<div><span>Found at</span><strong>" + esc(item.found_location) + "</strong></div>" +
        "<div><span>Date found</span><strong>" + D.formatDate(item.found_date) + "</strong></div>" +
        "<div><span>Reference</span><strong>" + esc(item.ref) + "</strong></div>" +
        "<div><span>Collection point</span><strong>" + esc(cfg.LIBRARY_NAME || "Central Library") + " desk</strong></div>" +
      "</div>" +
      claimSection(item);

    openModal({
      eyebrow: "Found item · " + item.ref,
      title: esc(item.title),
      subtitle: esc(category.label) + " · " + esc(meta.label),
      body: body
    });
  }

  function claimSection(item) {
    if (item.status === "available") {
      return '<div class="claim-section">' +
        "<h3>Is this yours?</h3>" +
        "<p>Submit a claim with details only the owner would know. Library staff will verify it and respond.</p>" +
        '<form id="claim-form" data-ref="' + esc(item.ref) + '">' +
          '<div class="form-field"><label for="claim-name">Full name *</label><input type="text" id="claim-name" name="name" maxlength="80" autocomplete="name" required></div>' +
          '<div class="form-field"><label for="claim-contact">Phone number *</label><input type="tel" id="claim-contact" name="contact" maxlength="20" inputmode="tel" autocomplete="tel" placeholder="e.g. +91 98765 43210" required><span class="help">Only library staff can see this. It is never shown publicly.</span></div>' +
          '<div class="form-field"><label for="claim-proof">Distinguishing details *</label><textarea id="claim-proof" name="proof" maxlength="400" placeholder="Something only the owner would know: a mark, contents, a sticker, or a detail not shown above." required></textarea><span class="help">Do not include ID numbers or sensitive documents here.</span></div>' +
          '<div class="form-error" id="claim-error" role="alert"></div>' +
          '<button type="submit" class="btn btn-primary btn-block" id="claim-submit">Submit claim</button>' +
          '<p class="modal-note">A claim is not a handover. The library approves it only after checking your proof of ownership.</p>' +
        "</form>" +
      "</div>";
    }
    if (item.status === "claim_pending") {
      return '<div class="claim-section"><div class="track-note">A claim for this item is already under review. If you are the owner, visit the library desk with proof of ownership and your claim code.</div></div>';
    }
    if (item.status === "ready") {
      return '<div class="claim-section"><div class="track-note">This item has been approved for collection. Bring your claim code to the ' + esc(cfg.LIBRARY_NAME || "Central Library") + " desk.</div></div>";
    }
    if (item.status === "returned") {
      return '<div class="claim-section"><div class="track-note">This item has already been returned to its owner.</div></div>';
    }
    return "";
  }

  async function handleClaimSubmit(form) {
    clearFormError("claim-error");
    var name = form.elements.name.value.trim();
    var contact = form.elements.contact.value.trim();
    var proof = form.elements.proof.value.trim();
    var ref = form.getAttribute("data-ref");

    if (!name || !contact || !proof) {
      setFormError("claim-error", "Please enter your name, phone number, and details that prove the item is yours.");
      return;
    }
    if (!D.isValidPhone(contact)) {
      setFormError("claim-error", "Please enter a valid phone number (7–15 digits).");
      return;
    }
    if (proof.length < 12) {
      setFormError("claim-error", "Please add a little more detail so library staff can verify your claim.");
      return;
    }

    var submit = $("#claim-submit");
    setBusy(submit, true, "Submitting claim…");
    try {
      var result = await state.store.submitClaim(ref, { name: name, contact: contact, proof: proof });
      var localItem = findPublicItem(ref);
      if (localItem) localItem.status = "claim_pending";
      if (state.route === "found") applyFoundFilters();
      if (state.route === "home") await renderHome();
      openClaimSuccess(result);
    } catch (error) {
      console.error(error);
      setFormError("claim-error", friendlyError(error));
    } finally {
      setBusy(submit, false);
    }
  }

  function openClaimSuccess(result) {
    var code = result.claim_code;
    openModal({
      eyebrow: "Claim submitted",
      title: "Keep this claim code safe.",
      body: '<div class="claim-success">' +
        '<span class="success-icon">' + icon("check") + "</span>" +
        "<p>Your claim for <strong>" + esc(result.item_title) + "</strong> is now with library staff. Use this code to track updates and read staff responses.</p>" +
        '<div class="code-box"><strong>' + esc(code) + '</strong><button type="button" class="btn btn-secondary btn-xs" data-copy="' + esc(code) + '">' + icon("copy") + " Copy</button></div>" +
        '<div class="btn-row">' +
          '<button type="button" class="btn btn-primary" data-track-code="' + esc(code) + '">Track this claim</button>' +
          '<button type="button" class="btn btn-secondary" data-close-modal>Done</button>' +
        "</div>" +
        '<p class="modal-note">If approved, collect the item from the ' + esc(cfg.LIBRARY_NAME || "Central Library") + " desk and bring this code. Do not share the code publicly.</p>" +
      "</div>"
    });
  }

  /* ------------------------------------------------------------------ */
  /* Post a Lost Item (#/lost)                                           */
  /* ------------------------------------------------------------------ */

  async function handleLostSubmit(form) {
    clearFormError("lost-error");
    var category = form.elements.category.value;
    var lostDate = form.elements.lost_date.value;
    var title = form.elements.title.value.trim();
    var description = form.elements.description.value.trim();
    var location = form.elements.location.value;
    var urgency = form.elements.urgency.value || "normal";
    var photo = form.elements.photo ? form.elements.photo.value : "";
    var reporterName = form.elements.reporter_name.value.trim();
    var reporterContact = form.elements.reporter_contact.value.trim();

    if (!category || !lostDate || !title || !description || !location || !reporterName || !reporterContact) {
      setFormError("lost-error", "Please fill in all required fields including your name and phone number (kept private).");
      return;
    }
    if (title.length < 3) {
      setFormError("lost-error", "Please enter a slightly longer item name.");
      return;
    }
    if (description.length < 8) {
      setFormError("lost-error", "Please add more identifying details so library staff can match it.");
      return;
    }
    if (lostDate > D.todayInputValue()) {
      setFormError("lost-error", "The date lost cannot be in the future.");
      return;
    }
    if (!D.isValidPhone(reporterContact)) {
      setFormError("lost-error", "Please enter a valid phone number (7–15 digits).");
      return;
    }

    var submit = $("#lost-submit");
    setBusy(submit, true, "Posting lost item…");
    try {
      var result = await state.store.postLostReport({
        category: category,
        lost_date: lostDate,
        title: title,
        description: description,
        location: location,
        urgency: urgency,
        photo: photo,
        reporter_name: reporterName,
        reporter_contact: reporterContact
      });
      state.lastLost = result;
      showLostSuccess();
      toast("Lost item posted (" + result.lost_ref + "). Library desk notified!", "success");
    } catch (error) {
      console.error(error);
      setFormError("lost-error", friendlyError(error));
    } finally {
      setBusy(submit, false);
    }
  }

  function showLostSuccess() {
    var lost = state.lastLost;
    if (!lost) return;
    var layout = $("#view-lost .split-layout");
    var success = $("#lost-success");
    if (layout) layout.hidden = true;
    if (!success) return;

    var matches = lost.possible_matches || [];
    var matchesHtml = matches.length
      ? '<div class="match-panel">' +
          "<h3>" + icon("spark") + " Good news — " + matches.length + " possible match(es) already at the library!</h3>" +
          "<p>Check if one of these items held at " + esc(cfg.LIBRARY_NAME || "Central Library") + " belongs to you:</p>" +
          '<div class="match-list">' +
            matches.map(function (m) {
              return '<div class="match-row"><div><strong>' + esc(m.ref) + " · " + esc(m.title) + "</strong><small>Found at " + esc(m.found_location) + " · " + D.formatDate(m.found_date) + "</small></div>" +
                '<button type="button" class="btn btn-primary btn-xs" data-open-item="' + esc(m.ref) + '">View &amp; claim</button></div>';
            }).join("") +
          "</div>" +
        "</div>"
      : "";

    success.hidden = false;
    success.innerHTML =
      '<span class="success-icon">' + icon("check") + "</span>" +
      '<span class="eyebrow">Lost request posted · ' + esc(lost.lost_ref) + "</span>" +
      "<h2>Library staff are notified.</h2>" +
      "<p>Save your private tracking code below. Only someone with this code can read staff responses and reply privately.</p>" +
      '<div class="ref-box">' +
        "<div><span>Private tracking code</span><strong>" + esc(lost.track_code) + "</strong></div>" +
        '<div class="ref-box-actions">' +
          '<button type="button" class="btn btn-secondary btn-sm" data-copy="' + esc(lost.track_code) + '">' + icon("copy") + " Copy code</button>" +
          '<button type="button" class="btn btn-primary btn-sm" data-track-code="' + esc(lost.track_code) + '">' + icon("message") + " Track &amp; read replies</button>" +
        "</div>" +
      "</div>" +
      matchesHtml +
      '<div class="btn-row">' +
        '<button type="button" class="btn btn-secondary" data-lost-another>Post another lost item</button>' +
        '<a class="btn btn-ghost" href="#/found">Browse live board</a>' +
      "</div>";
    success.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function resetLostForm(focusField) {
    var form = $("#lost-form");
    var layout = $("#view-lost .split-layout");
    var success = $("#lost-success");
    if (form) {
      form.reset();
      var date = $("#lost-date");
      if (date) {
        date.max = D.todayInputValue();
        date.value = D.todayInputValue();
      }
      var picker = form.querySelector("[data-photo-picker]");
      if (picker) {
        setPhotoPreview(picker, "");
        var fi = picker.querySelector(".photo-input");
        if (fi) fi.value = "";
      }
      clearFormError("lost-error");
    }
    if (layout) layout.hidden = false;
    if (success) {
      success.hidden = true;
      success.innerHTML = "";
    }
    state.lastLost = null;
    if (focusField) {
      var title = $("#lost-title");
      if (title) window.setTimeout(function () { title.focus(); }, 250);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Report a found item (#/report)                                      */
  /* ------------------------------------------------------------------ */

  function applyReportPrefill(prefill) {
    var form = $("#report-form");
    if (!form || !prefill) return;
    if (prefill.category && form.elements.category) form.elements.category.value = prefill.category;
    if (prefill.location && form.elements.location) form.elements.location.value = prefill.location;
    if (prefill.title && form.elements.title) form.elements.title.value = prefill.title;
    if (prefill.note && form.elements.description) {
      form.elements.description.value = prefill.note;
    }
  }

  async function handleReportSubmit(form) {
    clearFormError("report-error");
    var category = form.elements.category.value;
    var title = form.elements.title.value.trim();
    var description = form.elements.description.value.trim();
    var location = form.elements.location.value;
    var foundDate = form.elements.found_date.value;
    var finderName = form.elements.finder_name.value.trim();
    var finderContact = form.elements.finder_contact.value.trim();
    var photo = form.elements.photo ? form.elements.photo.value : "";
    var confirmed = form.elements.dropoff_confirm.checked;

    if (!category || !title || !description || !location || !foundDate) {
      setFormError("report-error", "Please fill in the category, item name, description, location, and date found.");
      return;
    }
    if (title.length < 3) {
      setFormError("report-error", "Please enter a slightly longer item name.");
      return;
    }
    if (description.length < 8) {
      setFormError("report-error", "Please add a little more detail about the item.");
      return;
    }
    if (foundDate > D.todayInputValue()) {
      setFormError("report-error", "The date found cannot be in the future.");
      return;
    }
    if (finderContact && !D.isValidPhone(finderContact)) {
      setFormError("report-error", "Please enter a valid phone number (7–15 digits), or leave it blank.");
      return;
    }
    if (!confirmed) {
      setFormError("report-error", "Please confirm that you will hand the item to the library desk.");
      return;
    }

    var submit = $("#report-submit");
    setBusy(submit, true, "Creating reference…");
    try {
      var result = await state.store.reportItem({
        category: category,
        title: title,
        description: description,
        photo: photo,
        location: location,
        found_date: foundDate,
        finder_name: finderName,
        finder_contact: finderContact
      });
      state.lastReport = {
        ref: result.ref,
        item_id: result.item_id,
        category: category,
        title: title,
        description: description,
        photo: photo,
        location: location,
        found_date: foundDate,
        finder_name: finderName,
        finder_contact: finderContact
      };
      showReportSuccess();
      toast("Reference created. Hand the item to the library desk.", "success");
    } catch (error) {
      console.error(error);
      setFormError("report-error", friendlyError(error));
    } finally {
      setBusy(submit, false);
    }
  }

  function showReportSuccess() {
    var report = state.lastReport;
    if (!report) return;
    var layout = $("#view-report .split-layout");
    var success = $("#report-success");
    if (layout) layout.hidden = true;
    if (!success) return;
    success.hidden = false;
    success.innerHTML =
      '<span class="success-icon">' + icon("check") + "</span>" +
      '<span class="eyebrow">Reference created</span>' +
      "<h2>Your item is tagged.</h2>" +
      "<p>Write this number on the tag, attach it to the item, and hand it to the <strong>" + esc(cfg.LIBRARY_NAME || "Central Library") + "</strong> desk.</p>" +
      '<div class="ref-box">' +
        "<div><span>Reference number</span><strong>" + esc(report.ref) + "</strong></div>" +
        '<div class="ref-box-actions">' +
          '<button type="button" class="btn btn-secondary btn-sm" data-copy="' + esc(report.ref) + '">' + icon("copy") + " Copy</button>" +
          '<button type="button" class="btn btn-primary btn-sm" data-print-tag>' + icon("printer") + " Print tag</button>" +
        "</div>" +
      "</div>" +
      (D.safePhotoUrl(report.photo)
        ? '<div class="report-photo-preview"><img src="' + esc(D.safePhotoUrl(report.photo)) + '" alt="Photo attached to ' + esc(report.ref) + '"><span>' + icon("camera") + " Photo attached to this report</span></div>"
        : "") +
      '<ul class="info-list">' +
        "<li>" + icon("check") + "Hand the item to the library desk during library hours.</li>" +
        "<li>" + icon("check") + "Library staff confirm receipt and publish a safe description on the board.</li>" +
        "<li>" + icon("check") + "The owner can then submit a claim with proof of ownership.</li>" +
      "</ul>" +
      '<div class="report-notice"><svg class="icon"><use href="#i-info"></use></svg><div><strong>Not on the board yet.</strong><p>Your item is tagged as <strong>' + esc(report.ref) + '</strong> and is waiting for the library desk to receive it. Once staff confirm receipt, it will appear on the Found Items board for the owner to claim.</p></div></div>' +
      '<div class="btn-row">' +
        '<button type="button" class="btn btn-secondary" data-report-another>Report another item</button>' +
        '<a class="btn btn-ghost" href="#/found">View the board</a>' +
      "</div>";
    success.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function resetReportForm(focusField) {
    var form = $("#report-form");
    var layout = $("#view-report .split-layout");
    var success = $("#report-success");
    if (form) {
      form.reset();
      var date = $("#report-date");
      if (date) {
        date.max = D.todayInputValue();
        date.value = D.todayInputValue();
      }
      var picker = form.querySelector("[data-photo-picker]");
      if (picker) {
        setPhotoPreview(picker, "");
        var fi = picker.querySelector(".photo-input");
        if (fi) fi.value = "";
      }
      clearFormError("report-error");
    }
    if (layout) layout.hidden = false;
    if (success) {
      success.hidden = true;
      success.innerHTML = "";
    }
    state.lastReport = null;
    if (focusField) {
      var view = $("#view-report");
      if (view) view.scrollIntoView({ behavior: "smooth", block: "start" });
      var title = $("#report-title");
      if (title) window.setTimeout(function () { title.focus(); }, 300);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Track Claim OR Lost Report + Two-Way Library Responses (#/track)     */
  /* ------------------------------------------------------------------ */

  async function handleTrackSubmit(form) {
    var input = form.elements.code;
    var code = input.value.trim().toUpperCase();
    if (code.length < 4) {
      $("#track-result").innerHTML = '<div class="track-note error">Please enter your Claim Code or Lost Tracking Code.</div>';
      input.focus();
      return;
    }
    input.value = code;
    await lookupTrack(code);
  }

  async function lookupTrack(code, silent) {
    var result = $("#track-result");
    if (!result) return;
    state.activeTrackCode = code;
    if (!silent) {
      result.innerHTML = '<div class="track-status"><div class="staff-loading"><div class="spinner"></div><p>Checking status &amp; library responses…</p></div></div>';
    }
    try {
      var claim = await state.store.getClaimStatus(code);
      if (claim) {
        result.innerHTML = claimStatusTemplate(claim);
        return;
      }
      if (typeof state.store.getLostReportStatus === "function") {
        var lost = await state.store.getLostReportStatus(code);
        if (lost) {
          result.innerHTML = lostStatusTemplate(lost);
          return;
        }
      }
      result.innerHTML = '<div class="track-status">' +
        '<div class="track-note error"><strong>No record found.</strong> Check the code and try again, or visit the library desk.</div>' +
      "</div>";
    } catch (error) {
      console.error(error);
      if (!silent) {
        result.innerHTML = '<div class="track-status"><div class="track-note error">' + esc(friendlyError(error)) + "</div></div>";
      }
    }
  }

  function claimStatusTemplate(claim) {
    var status = claim.claim_status;
    var rejected = status === "rejected";
    var doneReview = status === "approved" || status === "collected";
    var doneReady = status === "collected";
    var currentReview = status === "pending" || rejected;
    var currentReady = status === "approved";

    var submittedClass = "is-done";
    var reviewClass = rejected ? "is-rejected" : doneReview ? "is-done" : currentReview ? "is-current" : "";
    var readyClass = doneReady ? "is-done" : currentReady ? "is-current" : "";
    var collectedClass = status === "collected" ? "is-done" : "";

    var reviewCopy = rejected
      ? "Not approved"
      : claim.reviewed_at ? "Reviewed " + D.formatDateTime(claim.reviewed_at) : "Waiting for staff";
    var readyCopy = status === "approved" ? "Collect from the library" : status === "collected" ? "Collected" : "After approval";
    var collectedCopy = claim.collected_at ? D.formatDateTime(claim.collected_at) : "—";

    var note;
    if (status === "pending") {
      note = "<strong>Under review.</strong> Library staff are checking your details. Keep your claim code safe.";
    } else if (status === "approved") {
      note = "<strong>Approved.</strong> Collect the item from the " + esc(cfg.LIBRARY_NAME || "Central Library") + " desk and bring this claim code.";
    } else if (status === "collected") {
      note = "<strong>Collected.</strong> This claim is closed. Thank you for using the lost and found system.";
    } else {
      note = "<strong>Not approved.</strong> Visit the library desk if you think this is a mistake and bring proof of ownership.";
    }

    var replyHtml = claim.staff_response
      ? '<div class="message-thread-box"><h3>' + icon("message") + ' Library staff response</h3>' +
          '<div class="message-bubble is-library">' +
            '<div class="message-meta"><strong>' + esc(claim.responded_by || (cfg.LIBRARY_NAME || "Central Library")) + '</strong><span>' + D.formatDateTime(claim.reviewed_at || claim.updated_at) + '</span></div>' +
            '<p>' + esc(claim.staff_response) + '</p>' +
          '</div>' +
        '</div>'
      : "";

    return '<div class="track-status">' +
      '<div class="track-status-head">' +
        "<div>" +
          '<span class="ref">Claim ' + esc(claim.claim_code) + "</span>" +
          "<h2>" + esc(claim.item_title) + "</h2>" +
          "<p>Item " + esc(claim.item_ref) + " · Submitted " + D.formatDateTime(claim.submitted_at) + "</p>" +
        "</div>" +
        claimBadge(status) +
      "</div>" +
      '<div class="timeline">' +
        timelineStep("Submitted", D.formatDateTime(claim.submitted_at), submittedClass) +
        timelineStep("Under review", reviewCopy, reviewClass) +
        timelineStep("Ready to collect", readyCopy, readyClass) +
        timelineStep("Collected", collectedCopy, collectedClass) +
      "</div>" +
      '<div class="track-note' + (rejected ? " error" : "") + '">' + note + "</div>" +
      replyHtml +
    "</div>";
  }

  function lostStatusTemplate(rep) {
    var status = rep.status;
    var step1 = "is-done";
    var step2 = status === "open" ? "is-current" : "is-done";
    var step3 = status === "matched" ? "is-current" : (status === "resolved" || status === "closed") ? "is-done" : "";
    var step4 = (status === "resolved" || status === "closed") ? "is-done" : "";

    var matchedHtml = "";
    if (rep.matched_item) {
      var m = rep.matched_item;
      matchedHtml = '<div class="match-panel">' +
        "<h3>" + icon("link") + " Library matched item " + esc(m.ref) + "</h3>" +
        '<div class="match-row" style="margin-top:10px">' +
          "<div><strong>" + esc(m.ref) + " · " + esc(m.title) + "</strong><small>" + esc(m.description) + "</small><small>Found at " + esc(m.found_location) + " · " + D.formatDate(m.found_date) + "</small></div>" +
          (m.status === "available"
            ? '<button type="button" class="btn btn-primary btn-xs" data-open-item="' + esc(m.ref) + '">View &amp; claim</button>'
            : statusBadge(m.status)) +
        "</div>" +
      "</div>";
    } else if (rep.suggested_matches && rep.suggested_matches.length) {
      matchedHtml = '<div class="match-panel">' +
        "<h3>" + icon("spark") + " Possible matches currently at the library</h3>" +
        '<div class="match-list">' +
          rep.suggested_matches.map(function (m) {
            return '<div class="match-row"><div><strong>' + esc(m.ref) + " · " + esc(m.title) + "</strong><small>Found at " + esc(m.found_location) + "</small></div>" +
              '<button type="button" class="btn btn-secondary btn-xs" data-open-item="' + esc(m.ref) + '">Inspect</button></div>';
          }).join("") +
        "</div>" +
      "</div>";
    }

    var threadHtml = "";
    if (!rep.unlocked) {
      threadHtml = '<div class="track-note" style="margin-top:16px">' +
        "<strong>Private replies hidden.</strong> You searched by public reference <strong>" + esc(rep.lost_ref) + "</strong>. Enter your 8-character secret tracking code to read library messages and reply." +
      "</div>";
    } else {
      var msgs = rep.messages || [];
      var bubbles = msgs.length
        ? msgs.map(function (msg) {
            var isLib = msg.sender_role === "library";
            return '<div class="message-bubble ' + (isLib ? "is-library" : "") + '">' +
              '<div class="message-meta"><strong>' + esc(msg.sender_name) + (isLib ? " · Library" : " · You") + '</strong><span>' + D.formatDateTime(msg.created_at) + "</span></div>" +
              "<p>" + esc(msg.message) + "</p>" +
            "</div>";
          }).join("")
        : '<div class="empty-inline">No messages yet. When library staff inspect your post, their response will appear here.</div>';

      var replyFormHtml = rep.status !== "closed"
        ? '<form id="owner-reply-form" class="reply-form" data-track-code="' + esc(rep.track_code) + '">' +
            '<textarea name="message" maxlength="400" placeholder="Send an update or extra clue to the library desk…" required></textarea>' +
            '<div class="form-error" id="owner-reply-error" role="alert"></div>' +
            '<div style="display:flex;justify-content:flex-end"><button type="submit" class="btn btn-primary btn-sm" id="owner-reply-submit">Send reply to library</button></div>' +
          "</form>"
        : "";

      threadHtml = '<div class="message-thread-box">' +
        "<h3>" + icon("message") + " Conversation with " + esc(cfg.LIBRARY_NAME || "Central Library") + "</h3>" +
        '<div class="message-thread">' + bubbles + "</div>" +
        replyFormHtml +
      "</div>";
    }

    return '<div class="track-status">' +
      '<div class="track-status-head">' +
        "<div>" +
          '<span class="ref">Lost request · ' + esc(rep.lost_ref) + "</span>" +
          "<h2>" + esc(rep.title) + "</h2>" +
          "<p>Lost at " + esc(rep.lost_location) + " · " + D.formatDate(rep.lost_date) + "</p>" +
        "</div>" +
        lostBadge(status) +
      "</div>" +
      '<div class="timeline">' +
        timelineStep("Posted", D.formatDateTime(rep.created_at), step1) +
        timelineStep("Library checking", rep.responded_at ? "Responded" : "Waiting", step2) +
        timelineStep("Match found", rep.matched_item_ref || "Pending", step3) +
        timelineStep("Resolved", status === "resolved" || status === "closed" ? "Closed" : "—", step4) +
      "</div>" +
      (rep.staff_response
        ? '<div class="track-note"><strong>Latest library response:</strong> ' + esc(rep.staff_response) + "</div>"
        : '<div class="track-note">Library staff have received your request and will respond here once checked.</div>') +
      matchedHtml +
      threadHtml +
    "</div>";
  }

  async function handleOwnerReplySubmit(form) {
    clearFormError("owner-reply-error");
    var code = form.getAttribute("data-track-code");
    var msg = form.elements.message.value.trim();
    if (msg.length < 3) {
      setFormError("owner-reply-error", "Please enter a brief reply message.");
      return;
    }
    var btn = $("#owner-reply-submit");
    setBusy(btn, true, "Sending…");
    try {
      var updated = await state.store.replyLostReport(code, msg);
      var result = $("#track-result");
      if (result && updated) result.innerHTML = lostStatusTemplate(updated);
      toast("Message sent to the library desk.", "success");
    } catch (error) {
      console.error(error);
      setFormError("owner-reply-error", friendlyError(error));
    } finally {
      setBusy(btn, false);
    }
  }

  function timelineStep(label, copy, className) {
    var dot = "";
    if (className.indexOf("is-done") !== -1) dot = icon("check");
    if (className.indexOf("is-rejected") !== -1) dot = icon("alert");
    return '<div class="timeline-step ' + className + '">' +
      '<span class="timeline-dot">' + dot + "</span>" +
      '<div class="timeline-copy"><strong>' + esc(label) + "</strong><small>" + esc(copy) + "</small></div>" +
    "</div>";
  }

  function goToTrack(code) {
    state.pendingTrackCode = code;
    closeModal();
    if (getRoute() === "track") {
      state.pendingTrackCode = null;
      var input = $("#track-code");
      if (input) input.value = code;
      lookupTrack(code);
    } else {
      window.location.hash = "#/track";
    }
  }

  /* ------------------------------------------------------------------ */
  /* Print tag                                                           */
  /* ------------------------------------------------------------------ */

  function printTag(data) {
    var area = $("#print-area");
    if (!area || !data) return;
    var category = D.categoryMeta(data.category).label;
    area.innerHTML = '<div class="print-tag">' +
      '<div class="print-tag-head">' +
        '<span class="print-tag-brand">Lost &amp; Found Station</span>' +
        '<span class="print-tag-label">Found item tag</span>' +
      "</div>" +
      '<div class="print-tag-ref">' + esc(data.ref) + "</div>" +
      '<div class="print-tag-item">' + esc(data.title) + "</div>" +
      '<div class="print-tag-meta">' + esc(category) + " · Found at " + esc(data.location) + " · " + D.formatDate(data.found_date) + "</div>" +
      '<div class="print-tag-note"><strong>Please hand this item to the library desk.</strong><br>Keep this tag with the item. The number helps the owner find it and collect it.</div>' +
      '<div class="print-tag-foot"><span>' + esc(cfg.LIBRARY_NAME || "Central Library") + '</span><span>Do not remove this tag</span></div>' +
    "</div>";

    var cleanup = function () {
      area.innerHTML = "";
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    window.setTimeout(function () {
      window.print();
    }, 80);
  }

  /* ------------------------------------------------------------------ */
  /* Photo compression + camera                                          */
  /* ------------------------------------------------------------------ */

  function compressPhoto(file, maxWidth, quality) {
    maxWidth = maxWidth || 1200;
    quality = quality || 0.72;
    return new Promise(function (resolve) {
      if (!file || (file.type && file.type.indexOf("image/") !== 0)) {
        toast("Please choose an image file (JPG, PNG, or WebP).", "error");
        resolve(null);
        return;
      }
      var objectUrl = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var canvas = document.createElement("canvas");
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          if (!w || !h) {
            URL.revokeObjectURL(objectUrl);
            resolve(null);
            return;
          }
          if (w > maxWidth) {
            h = Math.round(h * (maxWidth / w));
            w = maxWidth;
          }
          canvas.width = w;
          canvas.height = h;
          var ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob(function (blob) {
            URL.revokeObjectURL(objectUrl);
            if (!blob) {
              toast("Could not process that image format. Try JPG or PNG.", "error");
              resolve(null);
              return;
            }
            var reader = new FileReader();
            reader.onloadend = function () { resolve(reader.result || null); };
            reader.onerror = function () { resolve(null); };
            reader.readAsDataURL(blob);
          }, "image/jpeg", quality);
        } catch (err) {
          URL.revokeObjectURL(objectUrl);
          resolve(null);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(objectUrl);
        toast("Could not load that image file.", "error");
        resolve(null);
      };
      img.src = objectUrl;
    });
  }

  function setPhotoPreview(picker, dataUrl) {
    if (!picker) return;
    var hidden = picker.querySelector('input[name="photo"]');
    var preview = picker.querySelector("[data-photo-preview]");
    var img = preview ? preview.querySelector("img") : null;
    var status = picker.querySelector("[data-photo-status]");
    if (hidden) hidden.value = dataUrl || "";
    if (preview && img) {
      img.src = dataUrl || "";
      if (dataUrl) {
        preview.hidden = false;
        if (status) status.textContent = "Photo ready";
      } else {
        preview.hidden = true;
        if (status) status.textContent = "";
      }
    }
  }

  function openCamera() {
    return new Promise(function (resolve) {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
        toast("Live camera requires HTTPS or localhost. Choose a photo file instead.", "error");
        resolve(null);
        return;
      }

      var root = document.createElement("div");
      root.className = "camera-modal";
      root.innerHTML =
        '<div class="camera-backdrop"></div>' +
        '<div class="camera-panel">' +
          '<video class="camera-video" autoplay playsinline muted></video>' +
          '<button type="button" class="camera-shutter" id="camera-shutter" aria-label="Take photo"></button>' +
          '<button type="button" class="camera-close" id="camera-close" aria-label="Close camera">' + icon("close") + "</button>" +
          '<div class="camera-capture" id="camera-capture" hidden>' +
            '<img class="camera-capture-img" id="camera-capture-img" alt="Captured photo">' +
            '<div class="camera-actions">' +
              '<button type="button" class="camera-btn camera-retake" id="camera-retake">' + icon("refresh") + " Retake</button>" +
              '<button type="button" class="camera-btn camera-use" id="camera-use">' + icon("check") + " Use photo</button>" +
            "</div>" +
          "</div>" +
        "</div>";
      document.body.appendChild(root);

      var video = root.querySelector(".camera-video");
      var shutter = root.querySelector("#camera-shutter");
      var closeBtn = root.querySelector("#camera-close");
      var capture = root.querySelector("#camera-capture");
      var capImg = root.querySelector("#camera-capture-img");
      var retake = root.querySelector("#camera-retake");
      var useBtn = root.querySelector("#camera-use");
      var backdrop = root.querySelector(".camera-backdrop");
      var stream = null;
      var closed = false;

      function onEsc(e) {
        if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        }
      }

      function close() {
        if (closed) return;
        closed = true;
        document.removeEventListener("keydown", onEsc);
        if (stream) {
          stream.getTracks().forEach(function (track) { track.stop(); });
          stream = null;
        }
        if (root.parentNode) root.parentNode.removeChild(root);
      }

      function cancel() {
        close();
        resolve(null);
      }

      document.addEventListener("keydown", onEsc);

      function start() {
        navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } })
          .catch(function () { return navigator.mediaDevices.getUserMedia({ video: true }); })
          .then(function (s) {
            if (closed) {
              s.getTracks().forEach(function (t) { t.stop(); });
              return;
            }
            stream = s;
            video.srcObject = stream;
            video.play().catch(function () {});
          })
          .catch(function () {
            toast("Camera is not available on this device. Choose a photo file instead.", "error");
            cancel();
          });
      }

      function snap() {
        var vw = video.videoWidth || 640;
        var vh = video.videoHeight || 480;
        var maxW = 1200;
        if (vw > maxW) {
          vh = Math.round(vh * (maxW / vw));
          vw = maxW;
        }
        video.pause();
        var canvas = document.createElement("canvas");
        canvas.width = vw;
        canvas.height = vh;
        canvas.getContext("2d").drawImage(video, 0, 0, vw, vh);
        canvas.toBlob(function (blob) {
          if (!blob) {
            toast("Could not capture image.", "error");
            video.play().catch(function () {});
            return;
          }
          var reader = new FileReader();
          reader.onloadend = function () {
            capImg.src = reader.result || "";
            capture.hidden = false;
            shutter.style.display = "none";
          };
          reader.readAsDataURL(blob);
        }, "image/jpeg", 0.72);
      }

      shutter.addEventListener("click", snap);
      retake.addEventListener("click", function () {
        capture.hidden = true;
        shutter.style.display = "";
        video.play().catch(function () {});
      });
      useBtn.addEventListener("click", function () {
        var val = capImg.src || null;
        close();
        resolve(val);
      });
      closeBtn.addEventListener("click", cancel);
      backdrop.addEventListener("click", cancel);

      start();
    });
  }

  /* ------------------------------------------------------------------ */
  /* Feedback helpers                                                    */
  /* ------------------------------------------------------------------ */

  function toast(message, type) {
    var root = $("#toast-root");
    if (!root) return;
    while (root.children.length >= 3) root.removeChild(root.firstElementChild);
    var kind = type || "success";
    var iconName = kind === "error" ? "alert" : kind === "info" ? "info" : "check";
    var node = document.createElement("div");
    node.className = "toast toast-" + kind;
    node.setAttribute("role", "status");
    node.innerHTML = icon(iconName) + "<span>" + esc(message) + "</span>";
    root.appendChild(node);
    window.setTimeout(function () {
      node.style.opacity = "0";
      node.style.transform = "translateY(4px)";
      window.setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 220);
    }, 3600);
  }

  function setBusy(button, busy, label) {
    if (!button) return;
    if (busy) {
      if (!button.getAttribute("data-original-label")) {
        button.setAttribute("data-original-label", button.innerHTML);
      }
      button.disabled = true;
      button.innerHTML = '<span class="spinner spinner-sm"></span> ' + esc(label || "Please wait…");
    } else {
      button.disabled = false;
      var original = button.getAttribute("data-original-label");
      if (original) {
        button.innerHTML = original;
        button.removeAttribute("data-original-label");
      }
    }
  }

  function setFormError(id, message) {
    var node = document.getElementById(id);
    if (!node) return;
    node.innerHTML = icon("alert") + "<span>" + esc(message) + "</span>";
    node.classList.add("is-visible");
  }

  function clearFormError(id) {
    var node = document.getElementById(id);
    if (!node) return;
    node.classList.remove("is-visible");
    node.innerHTML = "";
  }

  function friendlyError(error) {
    var raw = String((error && (error.message || error.error_description || error.details)) || "");
    var code = String((error && error.code) || "");
    if (raw && !/^[A-Z0-9_]+$/.test(raw) && raw.length > 3 && !/Failed to fetch/i.test(raw)) {
      return raw;
    }
    var text = code + " " + raw;
    if (/ITEM_NOT_FOUND/i.test(text)) return "We couldn't find an item with that reference number.";
    if (/INVALID_TITLE|INVALID_DESCRIPTION/i.test(text)) return "Please check the item name and description.";
    if (/INVALID_DATE/i.test(text)) return "The date cannot be in the future.";
    if (/INVALID_LOCATION|INVALID_CATEGORY/i.test(text)) return "Please choose a valid category and location.";
    if (/INVALID_NAME/i.test(text)) return "Please enter your full name.";
    if (/INVALID_CONTACT/i.test(text)) return "Please enter a valid phone number (7–15 digits).";
    if (/INVALID_PROOF/i.test(text)) return "Please add a little more proof of ownership.";
    if (/CLAIM_CODE_MISMATCH/i.test(text)) return "Claim verification code does not match.";
    if (/ALREADY_COLLECTED|ALREADY_RETURNED/i.test(text)) return "This item has already been returned.";
    if (/ITEM_NOT_AVAILABLE/i.test(text)) return "This item is not available to claim.";
    if (/CLAIM_NOT_FOUND/i.test(text)) return "That claim could not be found.";
    if (/ALREADY_REVIEWED/i.test(text)) return "This claim has already been reviewed.";
    if (/ALREADY_RECEIVED/i.test(text)) return "This item has already been received at the library.";
    if (/CLAIM_IN_REVIEW/i.test(text)) return "Review the pending claim before closing this item.";
    if (/ITEM_BUSY/i.test(text)) return "Resolve the claim before archiving this item.";
    if (/NOT_AUTHORIZED|JWT|permission denied/i.test(text)) return "Please sign in as library staff.";
    if (/TOTP_REQUIRED/i.test(text)) return "Enter the 6-digit authenticator code.";
    if (/INVALID_TOTP/i.test(text)) return "Invalid 2FA authenticator code.";
    if (/INVALID_CREDENTIALS|Invalid login credentials/i.test(text)) return "Incorrect email or password.";
    if (/Failed to fetch|NetworkError|Load failed/i.test(text)) return "Could not reach the server. Check your connection and try again.";
    if (/STORAGE_FULL/i.test(text)) return "Browser storage is full.";
    return "Something went wrong. Please try again.";
  }

  async function copyText(text) {
    var value = String(text || "");
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
    } catch (error) {
      var field = document.createElement("textarea");
      field.value = value;
      field.setAttribute("readonly", "readonly");
      field.style.position = "fixed";
      field.style.left = "-9999px";
      document.body.appendChild(field);
      field.select();
      try { document.execCommand("copy"); } catch (copyError) { /* ignore */ }
      field.remove();
    }
    toast("Copied " + value + " to the clipboard.", "info");
  }

  /* ------------------------------------------------------------------ */
  /* Library desk — setup, login and dashboard                           */
  /* ------------------------------------------------------------------ */

  async function renderStaff() {
    var root = $("#staff-root");
    if (!root) return;
    root.innerHTML = '<div class="staff-loading"><div class="spinner"></div><p>Checking library credentials…</p></div>';

    var session = null;
    try {
      session = await state.store.getSession();
    } catch (error) {
      console.error(error);
    }

    if (!session) {
      state.staffUser = null;
      if (state.store.setupRequired) {
        root.innerHTML = staffSetupTemplate();
      } else {
        root.innerHTML = staffLoginTemplate();
      }
      return;
    }

    state.staffUser = session.user || { email: "staff", display_name: "Library Staff", role: "staff" };
    root.innerHTML = dashboardTemplate();
    await refreshAdmin();
  }

  function staffSetupTemplate() {
    var isServer = state.backend === "server";
    return '<div class="login-wrap"><div class="card login-card">' +
      '<span class="login-icon">' + icon("key") + "</span>" +
      "<h1>First-Time Library Setup</h1>" +
      "<p>Create your secure Library Administrator account. No default password is shipped in code.</p>" +
      '<div class="login-badge"><span class="badge badge-' + (isServer ? "teal" : "orange") + '">' + (isServer ? "Live Campus Server" : "Local Preview") + "</span></div>" +
      '<form id="staff-setup-form">' +
        (isServer
          ? '<div class="form-field"><label for="setup-code">One-time Setup Code *</label><input type="text" id="setup-code" name="setup_code" required autocomplete="off" placeholder="Shown in your server terminal"></div>'
          : "") +
        '<div class="form-field"><label for="setup-name">Your name *</label><input type="text" id="setup-name" name="display_name" required placeholder="e.g. Head Librarian"></div>' +
        '<div class="form-field"><label for="setup-email">Staff email *</label><input type="email" id="setup-email" name="email" required placeholder="librarian@college.edu"></div>' +
        '<div class="form-field"><label for="setup-password">Strong password *</label><input type="password" id="setup-password" name="password" required minlength="10" placeholder="Min 10 chars, letter + number"></div>' +
        '<div class="form-error" id="setup-error" role="alert"></div>' +
        '<button type="submit" class="btn btn-primary btn-block btn-lg" id="setup-submit">Create Admin Account</button>' +
      "</form>" +
      (isServer
        ? '<div class="setup-banner">Check your terminal window (or <code>data/SETUP_TOKEN.txt</code>) for the one-time Setup Code. Once you create the admin account, setup locks permanently so outsiders cannot register.</div>'
        : '<div class="setup-banner">Local preview mode without server. Run <code>npm start</code> for real database persistence and server-side security.</div>') +
      '<div class="login-back"><a href="#/">← Back to the website</a></div>' +
    "</div></div>";
  }

  function staffLoginTemplate() {
    var isServer = state.backend === "server";
    return '<div class="login-wrap"><div class="card login-card">' +
      '<span class="login-icon">' + icon("lock") + "</span>" +
      "<h1>Library desk</h1>" +
      "<p>Authorized library staff only. All attempts are monitored and rate-limited.</p>" +
      '<div class="login-badge"><span class="badge badge-' + (state.mode === "live" ? "teal" : "orange") + '">' +
        (isServer ? "Protected Server Auth" : state.mode === "live" ? "Supabase Auth" : "Local Preview") +
      "</span></div>" +
      '<form id="staff-login-form">' +
        '<div class="form-field"><label for="staff-email">Staff email</label><input type="email" id="staff-email" name="email" required autocomplete="username" placeholder="librarian@college.edu"></div>' +
        '<div class="form-field"><label for="staff-password">Password</label><input type="password" id="staff-password" name="password" required autocomplete="current-password" placeholder="Your staff password"></div>' +
        (isServer
          ? '<div class="form-field"><label for="staff-totp">2FA Authenticator Code <span class="optional">(if enabled)</span></label><input type="text" id="staff-totp" name="totp_code" maxlength="6" inputmode="numeric" autocomplete="one-time-code" placeholder="6-digit code"></div>'
          : "") +
        '<div class="form-error" id="login-error" role="alert"></div>' +
        '<button type="submit" class="btn btn-primary btn-block btn-lg" id="login-submit">Sign in securely</button>' +
      "</form>" +
      '<div class="login-note">' + icon("shield") + "<span>" +
        (isServer
          ? "Protected by scrypt hashing, HttpOnly session cookies, CSRF validation, and automatic brute-force IP lockout."
          : state.mode === "live"
            ? "Protected by Supabase staff allowlist authentication."
            : "Local offline preview. Start the Campus Server (npm start) for multi-device security.") +
      "</span></div>" +
      '<div class="login-back"><a href="#/">← Back to the website</a></div>' +
    "</div></div>";
  }

  async function handleStaffSetup(form) {
    clearFormError("setup-error");
    var setupCode = form.elements.setup_code ? form.elements.setup_code.value.trim().toUpperCase() : "";
    var displayName = form.elements.display_name.value.trim();
    var email = form.elements.email.value.trim();
    var password = form.elements.password.value;

    if (!displayName || !email || !password || (state.backend === "server" && !setupCode)) {
      setFormError("setup-error", "Please complete all fields.");
      return;
    }

    var submit = $("#setup-submit");
    setBusy(submit, true, "Securing portal…");
    try {
      await state.store.setupAdmin({
        setup_code: setupCode,
        display_name: displayName,
        email: email,
        password: password
      });
      toast("Library Admin created and signed in!", "success");
      await renderStaff();
    } catch (error) {
      console.error(error);
      setFormError("setup-error", friendlyError(error));
    } finally {
      setBusy(submit, false);
    }
  }

  async function handleStaffLogin(form) {
    clearFormError("login-error");
    var email = form.elements.email ? form.elements.email.value.trim() : "";
    var password = form.elements.password.value;
    var totpCode = form.elements.totp_code ? form.elements.totp_code.value.trim() : "";

    if (!email || !password) {
      setFormError("login-error", "Please enter your staff email and password.");
      return;
    }

    var submit = $("#login-submit");
    setBusy(submit, true, "Verifying…");
    try {
      await state.store.signIn(email, password, totpCode);
      toast("Signed in securely to the library desk.", "success");
      await renderStaff();
    } catch (error) {
      console.error(error);
      setFormError("login-error", friendlyError(error));
    } finally {
      setBusy(submit, false);
    }
  }

  function dashboardTemplate() {
    var today = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
    var userLabel = state.staffUser ? (state.staffUser.display_name || state.staffUser.email) : "Library Staff";
    var isServer = state.backend === "server";

    return '<div class="admin-top">' +
      "<div>" +
        '<span class="eyebrow">Library desk · ' + esc(userLabel) + "</span>" +
        "<h1>Manage &amp; respond.</h1>" +
        "<p>" + esc(today) + " · Respond to lost reports, verify claims, and keep records safe.</p>" +
      "</div>" +
      '<div class="admin-actions">' +
        '<button type="button" class="btn btn-secondary btn-sm" data-refresh-staff>' + icon("refresh") + " Refresh</button>" +
        '<button type="button" class="btn btn-ghost btn-sm" data-logout>' + icon("log-out") + " Sign out</button>" +
      "</div>" +
    "</div>" +
    (state.mode === "demo"
      ? '<div class="demo-banner">' + icon("alert") +
          "<div><strong>Local browser preview.</strong> Start the Campus Server (<code>npm start</code>) for multi-device sharing and database backups. " +
          '<button type="button" class="text-button" data-reset-demo>Reset local data</button></div></div>'
      : "") +
    '<div class="admin-shell">' +
      '<aside class="admin-sidebar" aria-label="Library desk sections">' +
        '<button type="button" class="admin-tab" data-staff-tab="overview">' + icon("grid") + " Overview</button>" +
        '<button type="button" class="admin-tab" data-staff-tab="lost">' + icon("search") + ' Lost requests <span class="count" id="count-lost">0</span></button>' +
        '<button type="button" class="admin-tab" data-staff-tab="claims">' + icon("clipboard") + ' Claims <span class="count" id="count-claims">0</span></button>' +
        '<button type="button" class="admin-tab" data-staff-tab="items">' + icon("box") + ' Found items <span class="count" id="count-items">0</span></button>' +
        (isServer
          ? '<button type="button" class="admin-tab" data-staff-tab="security">' + icon("shield") + " Security &amp; Backups</button>"
          : "") +
      "</aside>" +
      '<div class="admin-main" id="admin-main">' +
        '<div class="staff-loading"><div class="spinner"></div><p>Loading records…</p></div>' +
      "</div>" +
    "</div>";
  }

  async function refreshAdmin(silent) {
    var main = $("#admin-main");
    if (!main) return;
    if (!silent) {
      main.innerHTML = '<div class="staff-loading"><div class="spinner"></div><p>Loading records…</p></div>';
    }
    try {
      await loadStaffData();
      updateAdminCounts();
      renderStaffTab();
    } catch (error) {
      console.error(error);
      if (error && error.status === 401) {
        await renderStaff();
        return;
      }
      main.innerHTML = '<div class="panel"><div class="empty-inline">' +
        esc(friendlyError(error)) +
        '<div style="margin-top:12px"><button type="button" class="btn btn-secondary btn-sm" data-refresh-staff>Try again</button></div>' +
      "</div></div>";
    }
  }

  async function loadStaffData() {
    if (typeof state.store.loadDashboard === "function") {
      var dash = await state.store.loadDashboard();
      state.staffItems = dash.items || [];
      state.staffClaims = dash.claims || [];
      state.staffLost = dash.lostReports || [];
      state.staffUsers = dash.staffUsers || [];
      state.securityEvents = dash.securityEvents || [];
      state.integrity = dash.integrity || null;
      return;
    }
    var results = await Promise.all([
      state.store.listItems(),
      state.store.listClaims(),
      typeof state.store.listLostReports === "function" ? state.store.listLostReports() : Promise.resolve([])
    ]);
    state.staffItems = results[0] || [];
    state.staffClaims = results[1] || [];
    state.staffLost = results[2] || [];
  }

  function updateAdminCounts() {
    var itemsCount = state.staffItems.filter(function (item) { return item.status !== "archived"; }).length;
    var pendingClaims = state.staffClaims.filter(function (claim) { return claim.status === "pending"; }).length;
    var activeLost = state.staffLost.filter(function (r) { return r.status === "open" || r.status === "investigating"; }).length;

    var itemNode = $("#count-items");
    var claimNode = $("#count-claims");
    var lostNode = $("#count-lost");
    if (itemNode) itemNode.textContent = itemsCount;
    if (claimNode) {
      claimNode.textContent = pendingClaims;
      claimNode.classList.toggle("hot", pendingClaims > 0);
    }
    if (lostNode) {
      lostNode.textContent = activeLost;
      lostNode.classList.toggle("hot", activeLost > 0);
    }
  }

  function renderStaffTab() {
    var main = $("#admin-main");
    if (!main) return;
    var validTabs = ["overview", "lost", "claims", "items", "security"];
    if (validTabs.indexOf(state.staffTab) === -1) state.staffTab = "overview";
    if (state.staffTab === "security" && state.backend !== "server") state.staffTab = "overview";

    $$(".admin-sidebar .admin-tab").forEach(function (button) {
      button.classList.toggle("is-active", button.getAttribute("data-staff-tab") === state.staffTab);
    });

    if (state.staffTab === "items") main.innerHTML = itemsTabTemplate();
    else if (state.staffTab === "claims") main.innerHTML = claimsTabTemplate();
    else if (state.staffTab === "lost") main.innerHTML = lostTabTemplate();
    else if (state.staffTab === "security") main.innerHTML = securityTabTemplate();
    else main.innerHTML = overviewTabTemplate();
  }

  /* ------------------------------------------------------------------ */
  /* Library desk — Overview                                             */
  /* ------------------------------------------------------------------ */

  function overviewTabTemplate() {
    var pendingDrop = state.staffItems.filter(function (item) { return item.status === "pending_dropoff"; });
    var openLost = state.staffLost.filter(function (rep) { return rep.status === "open" || rep.status === "investigating"; });
    var pendingClaims = state.staffClaims.filter(function (claim) { return claim.status === "pending"; });
    var returned = state.staffItems
      .filter(function (item) { return item.status === "returned"; })
      .slice()
      .sort(function (a, b) { return new Date(b.returned_at || 0) - new Date(a.returned_at || 0); });

    var dropHtml = pendingDrop.length
      ? '<div class="attention-list">' + pendingDrop.slice(0, 6).map(function (item) {
          return '<div class="attention-item"><div><strong>' + esc(item.ref) + " · " + esc(item.title) + "</strong><small>Reported " + D.formatDateTime(item.created_at) + "</small></div>" +
            '<button type="button" class="btn btn-primary btn-xs" data-admin-action="receive" data-id="' + esc(item.id) + '">Receive</button></div>';
        }).join("") + "</div>"
      : '<div class="attention-empty">Nothing is waiting for drop-off.</div>';

    var lostHtml = openLost.length
      ? '<div class="attention-list">' + openLost.slice(0, 6).map(function (rep) {
          return '<div class="attention-item"><div><strong>' + esc(rep.lost_ref) + " · " + esc(rep.title) + (rep.urgency === "urgent" ? ' <span class="badge badge-urgent">Urgent</span>' : "") + "</strong><small>" + esc(rep.reporter_name) + " · Lost at " + esc(rep.lost_location) + "</small></div>" +
            '<button type="button" class="btn btn-primary btn-xs" data-respond-lost="' + esc(rep.id) + '">Respond</button></div>';
        }).join("") + "</div>"
      : '<div class="attention-empty">No lost requests waiting for a library reply.</div>';

    var claimHtml = pendingClaims.length
      ? '<div class="attention-list">' + pendingClaims.slice(0, 6).map(function (claim) {
          var item = claimItemFor(claim);
          return '<div class="attention-item"><div><strong>' + esc(claim.claim_code) + " · " + esc(item ? item.title : "Item") + "</strong><small>" + esc(claim.claimant_name) + " · " + D.formatDateTime(claim.created_at) + "</small></div>" +
            '<button type="button" class="btn btn-secondary btn-xs" data-tab-jump="claims">Review</button></div>';
        }).join("") + "</div>"
      : '<div class="attention-empty">No claims are waiting for review.</div>';

    var returnedHtml = returned.length
      ? '<div class="attention-list">' + returned.slice(0, 6).map(function (item) {
          var claim = state.staffClaims.find(function (c) { return c.item_id === item.id && c.status === "collected"; });
          return '<div class="attention-item"><div><strong>' + esc(item.ref) + " · " + esc(item.title) + "</strong><small>Collected " + D.formatDateTime(item.returned_at) + "</small></div>" +
            (claim ? '<span class="cell-sub">Claim ' + esc(claim.claim_code) + "</span>" : "") +
          "</div>";
        }).join("") + "</div>"
      : '<div class="attention-empty">No items have been returned yet.</div>';

    return '<div class="overview-grid">' +
      '<div class="panel">' +
        '<div class="panel-head"><div><h2>Lost requests needing reply</h2><p>Students waiting for library confirmation or matches.</p></div><span class="badge badge-orange">' + openLost.length + "</span></div>" +
        lostHtml +
      "</div>" +
      '<div class="panel">' +
        '<div class="panel-head"><div><h2>Items to receive</h2><p>Reported by finders, waiting at the desk.</p></div><span class="badge badge-orange">' + pendingDrop.length + "</span></div>" +
        dropHtml +
      "</div>" +
      '<div class="panel">' +
        '<div class="panel-head"><div><h2>Claims to review</h2><p>Check proof, then approve or reject.</p></div><span class="badge badge-amber">' + pendingClaims.length + "</span></div>" +
        claimHtml +
      "</div>" +
      '<div class="panel">' +
        '<div class="panel-head"><div><h2>Returned items</h2><p>Recently collected by owners.</p></div><span class="badge badge-gray">' + returned.length + "</span></div>" +
        returnedHtml +
      "</div>" +
    "</div>";
  }

  /* ------------------------------------------------------------------ */
  /* Library desk — Lost Item Requests + Library Responses               */
  /* ------------------------------------------------------------------ */

  function lostTabTemplate() {
    var counts = {
      active: state.staffLost.filter(function (r) { return r.status === "open" || r.status === "investigating"; }).length,
      matched: state.staffLost.filter(function (r) { return r.status === "matched"; }).length,
      resolved: state.staffLost.filter(function (r) { return r.status === "resolved" || r.status === "closed"; }).length,
      all: state.staffLost.length
    };
    var filter = state.lostFilter || "active";
    var list = state.staffLost.filter(function (r) {
      if (filter === "active") return r.status === "open" || r.status === "investigating";
      if (filter === "matched") return r.status === "matched";
      if (filter === "resolved") return r.status === "resolved" || r.status === "closed";
      return true;
    });

    var filterHtml = [
      { id: "active", label: "Needs reply" },
      { id: "matched", label: "Matched" },
      { id: "resolved", label: "Resolved / Closed" },
      { id: "all", label: "All requests" }
    ].map(function (tab) {
      return '<button type="button" class="' + (filter === tab.id ? "is-active" : "") + '" data-lost-filter="' + tab.id + '">' +
        esc(tab.label) + " (" + counts[tab.id] + ")</button>";
    }).join("");

    var body = list.length
      ? '<div class="claim-list">' + list.map(lostStaffCardTemplate).join("") + "</div>"
      : '<div class="empty-inline">No lost item requests in this view.</div>';

    return '<div class="panel">' +
      '<div class="panel-head">' +
        '<div><h2>Lost item requests</h2><p>Respond to students, link found items, and resolve inquiries.</p></div>' +
        '<div class="claim-filter">' + filterHtml + "</div>" +
      "</div>" +
      body +
    "</div>";
  }

  function lostStaffCardTemplate(rep) {
    var matches = rep.suggested_matches || [];
    var urgent = rep.urgency === "urgent";
    var photo = D.safePhotoUrl(rep.photo);

    return '<article class="claim-card ' + (rep.status === "open" || rep.status === "investigating" ? "is-pending" : rep.status === "matched" ? "is-approved" : "") + '">' +
      '<div class="claim-top">' +
        "<div>" +
          '<span class="ref">' + esc(rep.lost_ref) + (rep.matched_item_ref ? " · Linked to " + esc(rep.matched_item_ref) : "") + "</span>" +
          "<h3>" + esc(rep.title) + (urgent ? ' <span class="badge badge-urgent">Urgent</span>' : "") + "</h3>" +
          "<p>Lost at " + esc(rep.lost_location) + " on " + D.formatDate(rep.lost_date) + " · Posted " + D.formatDateTime(rep.created_at) + "</p>" +
        "</div>" +
        lostBadge(rep.status) +
      "</div>" +
      '<div class="claim-grid">' +
        "<div><span>Owner (private)</span><strong>" + esc(rep.reporter_name) + "</strong></div>" +
        "<div><span>Phone (private)</span><strong>" + esc(rep.reporter_contact) + "</strong></div>" +
        "<div><span>Category</span><strong>" + esc(D.categoryMeta(rep.category).label) + "</strong></div>" +
      "</div>" +
      '<blockquote class="claim-proof">' + esc(rep.description) + "</blockquote>" +
      (photo ? '<div class="report-photo-preview"><img src="' + esc(photo) + '" alt="Reference photo"><span>Reference photo attached</span></div>' : "") +
      (rep.staff_response
        ? '<div class="item-staff-reply" style="margin-top:12px"><strong>Last library response (' + esc(rep.responded_by || "Staff") + ')</strong>' + esc(rep.staff_response) + "</div>"
        : "") +
      (matches.length
        ? '<div class="match-panel" style="margin-top:12px;padding:12px 14px"><h3>' + icon("spark") + " Suggested inventory matches (" + matches.length + ")</h3>" +
            '<div class="match-list">' + matches.map(function (m) {
              return '<div class="match-row"><div><strong>' + esc(m.ref) + " · " + esc(m.title) + "</strong><small>" + esc(m.found_location) + " · " + esc(m.description) + "</small></div>" +
                '<button type="button" class="btn btn-primary btn-xs" data-respond-lost="' + esc(rep.id) + '" data-prefill-match="' + esc(m.ref) + '">Link ' + esc(m.ref) + " &amp; reply</button></div>";
            }).join("") + "</div></div>"
        : "") +
      '<div class="claim-actions">' +
        '<button type="button" class="btn btn-primary btn-xs" data-respond-lost="' + esc(rep.id) + '">' + icon("message") + " Respond / Update status</button>" +
      "</div>" +
    "</article>";
  }

  function openLostRespondModal(lostId, prefillMatchRef) {
    var rep = state.staffLost.find(function (r) { return r.id === lostId; });
    if (!rep) {
      toast("Lost report not found. Refresh and try again.", "error");
      return;
    }
    var availableItems = state.staffItems.filter(function (i) {
      return i.status === "available" || i.status === "claim_pending" || i.status === "ready";
    });
    var chosenMatch = prefillMatchRef || rep.matched_item_ref || "";
    var defaultStatus = prefillMatchRef ? "matched" : (rep.status === "open" ? "investigating" : rep.status);
    var defaultMsg = prefillMatchRef
      ? "We found a matching item (" + prefillMatchRef + ") at the " + (cfg.LIBRARY_NAME || "Central Library") + " desk! Open it on the board or visit us with proof of ownership to collect it."
      : "";

    var msgs = rep.messages || [];
    var threadHtml = msgs.length
      ? '<div class="message-thread" style="max-height:200px;overflow-y:auto;margin-bottom:14px">' +
          msgs.map(function (m) {
            return '<div class="message-bubble ' + (m.sender_role === "library" ? "is-library" : "") + '">' +
              '<div class="message-meta"><strong>' + esc(m.sender_name) + '</strong><span>' + D.formatDateTime(m.created_at) + "</span></div>" +
              "<p>" + esc(m.message) + "</p>" +
            "</div>";
          }).join("") +
        "</div>"
      : "";

    var matchOptions = '<option value="">None linked yet</option>' +
      availableItems.map(function (item) {
        return '<option value="' + esc(item.ref) + '"' + (item.ref === chosenMatch ? " selected" : "") + ">" +
          esc(item.ref) + " — " + esc(item.title) + " (" + esc(item.found_location) + ")</option>";
      }).join("");

    var statusOptions = [
      { id: "open", label: "Searching (Open)" },
      { id: "investigating", label: "Library checking" },
      { id: "matched", label: "Match found" },
      { id: "resolved", label: "Resolved" },
      { id: "closed", label: "Closed" }
    ];

    openModal({
      eyebrow: "Respond to " + rep.lost_ref,
      title: esc(rep.title),
      subtitle: "Owner: " + esc(rep.reporter_name) + " · " + esc(rep.reporter_contact),
      wide: true,
      body: threadHtml +
        '<form id="staff-lost-respond-form" data-lost-id="' + esc(rep.id) + '">' +
          '<div class="form-grid">' +
            '<div class="form-field"><label for="resp-status">Update status</label><select id="resp-status" name="status">' +
              optionsHtml(statusOptions, defaultStatus) + "</select></div>" +
            '<div class="form-field"><label for="resp-match">Link found item (optional)</label><select id="resp-match" name="matched_item_ref">' +
              matchOptions + "</select></div>" +
            '<div class="form-field full"><label for="resp-msg">Library response message *</label><textarea id="resp-msg" name="message" maxlength="500" placeholder="Write a helpful response visible when the owner tracks their code…">' + esc(defaultMsg) + "</textarea></div>" +
          "</div>" +
          '<div class="form-error" id="staff-lost-error" role="alert"></div>' +
          '<div class="modal-actions">' +
            '<button type="button" class="btn btn-secondary" data-close-modal>Cancel</button>' +
            '<button type="submit" class="btn btn-primary" id="staff-lost-submit">Send library response</button>' +
          "</div>" +
        "</form>"
    });
  }

  async function handleStaffLostRespondSubmit(form) {
    clearFormError("staff-lost-error");
    var id = form.getAttribute("data-lost-id");
    var status = form.elements.status.value;
    var matchedRef = form.elements.matched_item_ref.value;
    var message = form.elements.message.value.trim();

    if (!message && !matchedRef && !status) {
      setFormError("staff-lost-error", "Please write a message or select a status.");
      return;
    }
    var btn = $("#staff-lost-submit");
    setBusy(btn, true, "Sending reply…");
    try {
      await state.store.respondLostReport(id, {
        status: status,
        matched_item_ref: matchedRef,
        message: message
      });
      closeModal();
      toast("Response sent to owner!", "success");
      await refreshAdmin();
    } catch (error) {
      console.error(error);
      setFormError("staff-lost-error", friendlyError(error));
    } finally {
      setBusy(btn, false);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Library desk — Found Items                                          */
  /* ------------------------------------------------------------------ */

  function itemsTabTemplate() {
    var filtered = filteredAdminItems();
    return '<div class="panel">' +
      '<div class="panel-head">' +
        '<div><h2>Found items register</h2><p>' + state.staffItems.length + " total records · manage every item in one place.</p></div>" +
        '<div class="table-actions">' +
          '<button type="button" class="btn btn-secondary btn-sm" data-export-csv>' + icon("download") + " Export CSV</button>" +
          '<button type="button" class="btn btn-primary btn-sm" data-add-item>' + icon("plus") + " Log an item</button>" +
        "</div>" +
      "</div>" +
      '<div class="toolbar">' +
        '<div class="search-mini">' + icon("search") + '<input type="search" id="admin-item-search" placeholder="Search reference, item, or place…" value="' + esc(state.itemSearch) + '"></div>' +
        '<select id="admin-item-status" aria-label="Filter items by status">' +
          '<option value="all"' + (state.itemStatus === "all" ? " selected" : "") + '>All statuses</option>' +
          '<option value="pending_dropoff"' + (state.itemStatus === "pending_dropoff" ? " selected" : "") + '>Awaiting drop-off</option>' +
          '<option value="available"' + (state.itemStatus === "available" ? " selected" : "") + '>At the library</option>' +
          '<option value="claim_pending"' + (state.itemStatus === "claim_pending" ? " selected" : "") + '>Claim under review</option>' +
          '<option value="ready"' + (state.itemStatus === "ready" ? " selected" : "") + '>Ready to collect</option>' +
          '<option value="returned"' + (state.itemStatus === "returned" ? " selected" : "") + '>Returned</option>' +
          '<option value="archived"' + (state.itemStatus === "archived" ? " selected" : "") + '>Archived</option>' +
        "</select>" +
        '<span class="form-footnote" id="admin-items-shown">' + filtered.length + " shown</span>" +
      "</div>" +
      '<p class="table-scroll-hint">Swipe the table sideways to see all columns and actions.</p>' +
      '<div class="table-wrap" id="admin-items-table-wrap">' + adminItemsTableHtml(filtered) + "</div>" +
    "</div>";
  }

  function filteredAdminItems() {
    var query = state.itemSearch.trim().toLowerCase();
    return state.staffItems.filter(function (item) {
      if (state.itemStatus !== "all" && item.status !== state.itemStatus) return false;
      if (!query) return true;
      var category = D.categoryMeta(item.category).label;
      var haystack = [item.ref, item.title, item.description, item.found_location, category, item.finder_name]
        .join(" ").toLowerCase();
      return haystack.indexOf(query) !== -1;
    });
  }

  function adminItemsTableHtml(items) {
    if (!items.length) {
      return '<div class="empty-inline">No items match this search or status filter.</div>';
    }
    return '<table class="data-table"><thead><tr>' +
      "<th>Reference</th><th>Item</th><th>Found at</th><th>Date</th><th>Status</th><th>Actions</th>" +
      "</tr></thead><tbody>" +
      items.map(function (item) {
        return "<tr>" +
          '<td><span class="cell-title">' + esc(item.ref) + '</span><span class="cell-sub">' + esc(D.categoryMeta(item.category).label) + "</span></td>" +
          '<td><span class="cell-title">' + esc(item.title) + '</span><span class="cell-sub">' + esc(truncate(item.description, 62)) + "</span></td>" +
          "<td>" + esc(item.found_location) + "</td>" +
          "<td>" + D.formatDate(item.found_date) + "</td>" +
          "<td>" + statusBadge(item.status) + "</td>" +
          "<td>" + adminItemActions(item) + "</td>" +
        "</tr>";
      }).join("") +
    "</tbody></table>";
  }

  function adminItemActions(item) {
    var html = "";
    if (item.status === "pending_dropoff") {
      html += '<button type="button" class="btn btn-primary btn-xs" data-admin-action="receive" data-id="' + esc(item.id) + '">Receive</button>';
    }
    if (item.status === "ready") {
      var approved = state.staffClaims.find(function (c) { return c.item_id === item.id && c.status === "approved"; });
      if (approved) {
        html += '<button type="button" class="btn btn-primary btn-xs" data-verify-collect="' + esc(item.id) + '" data-code="' + esc(approved.claim_code) + '">Verify &amp; collect</button>';
      } else {
        html += '<button type="button" class="btn btn-primary btn-xs" data-admin-action="collect" data-id="' + esc(item.id) + '">Mark returned</button>';
      }
    }
    if (item.status === "claim_pending") {
      html += '<button type="button" class="btn btn-secondary btn-xs" data-tab-jump="claims">View claims</button>';
    }
    if (item.status === "available" || item.status === "returned") {
      html += '<button type="button" class="btn btn-danger btn-xs" data-admin-action="archive" data-id="' + esc(item.id) + '">Archive</button>';
    }
    if (item.status !== "archived") {
      html += '<button type="button" class="btn btn-secondary btn-xs" data-edit-item="' + esc(item.id) + '">' + icon("edit") + " Edit</button>";
    }
    return html ? '<div class="table-actions">' + html + "</div>" : '<span class="cell-sub">—</span>';
  }

  function truncate(text, length) {
    var value = String(text || "");
    return value.length > length ? value.slice(0, length - 1) + "…" : value;
  }

  /* ------------------------------------------------------------------ */
  /* Library desk — Claims                                               */
  /* ------------------------------------------------------------------ */

  function claimItemFor(claim) {
    if (claim.items) return claim.items;
    return state.staffItems.find(function (row) { return row.id === claim.item_id; }) || null;
  }

  function claimsTabTemplate() {
    var counts = { pending: 0, approved: 0, rejected: 0, collected: 0, all: 0 };
    state.staffClaims.forEach(function (claim) {
      if (claim.status === "pending") counts.pending += 1;
      else if (claim.status === "approved") counts.approved += 1;
      else if (claim.status === "rejected") counts.rejected += 1;
      else if (claim.status === "collected") counts.collected += 1;
    });
    counts.all = counts.pending + counts.approved + counts.rejected;

    var filter = state.claimFilter || "pending";
    var claims;
    if (filter === "all") {
      claims = state.staffClaims.filter(function (claim) { return claim.status !== "collected"; });
    } else {
      claims = state.staffClaims.filter(function (claim) { return claim.status === filter; });
    }

    var filterHtml = ["pending", "approved", "rejected", "collected", "all"].map(function (key) {
      var label = key === "all" ? "All active" : D.claimStatusMeta(key).label;
      return '<button type="button" class="' + (filter === key ? "is-active" : "") + '" data-claim-filter="' + key + '">' +
        esc(label) + " (" + counts[key] + ")</button>";
    }).join("");

    var listHtml = claims.length
      ? '<div class="claim-list">' + claims.map(claimCardTemplate).join("") + "</div>"
      : '<div class="empty-inline">No claims in this view.</div>';

    return '<div class="panel">' +
      '<div class="panel-head">' +
        '<div><h2>Claims</h2><p>Verify ownership proof, send a library response, and approve collection.</p></div>' +
        '<div class="claim-filter">' + filterHtml + "</div>" +
      "</div>" +
      listHtml +
    "</div>";
  }

  function claimCardTemplate(claim) {
    var item = claimItemFor(claim);
    var actions = "";

    if (claim.status === "pending") {
      actions = '<div class="claim-actions">' +
        '<button type="button" class="btn btn-primary btn-xs" data-review-claim="' + esc(claim.id) + '" data-decision="approved">' + icon("check") + " Approve &amp; reply</button>" +
        '<button type="button" class="btn btn-danger btn-xs" data-review-claim="' + esc(claim.id) + '" data-decision="rejected">' + icon("close") + " Not approved</button>" +
      "</div>";
    } else if (claim.status === "approved" && item) {
      actions = '<div class="claim-actions">' +
        '<button type="button" class="btn btn-primary btn-xs" data-verify-collect="' + esc(item.id) + '" data-code="' + esc(claim.claim_code) + '">' + icon("check") + " Verify &amp; collect</button>" +
      "</div>";
    }

    var itemLine = item ? esc(item.ref) + " · " + esc(item.title) : "Item record missing";

    return '<article class="claim-card ' + (claim.status === "pending" ? "is-pending" : claim.status === "approved" ? "is-approved" : "") + '">' +
      '<div class="claim-top">' +
        "<div>" +
          '<span class="ref">Claim ' + esc(claim.claim_code) + "</span>" +
          "<h3>" + itemLine + "</h3>" +
          "<p>Submitted " + D.formatDateTime(claim.created_at) + "</p>" +
        "</div>" +
        claimBadge(claim.status) +
      "</div>" +
      '<div class="claim-grid">' +
        "<div><span>Claimant</span><strong>" + esc(claim.claimant_name) + "</strong></div>" +
        "<div><span>Contact</span><strong>" + esc(claim.claimant_contact) + "</strong></div>" +
        "<div><span>Item status</span><strong>" + esc(item ? D.statusMeta(item.status).label : "—") + "</strong></div>" +
      "</div>" +
      '<blockquote class="claim-proof">' + esc(claim.proof) + "</blockquote>" +
      (claim.staff_response
        ? '<div class="item-staff-reply" style="margin-top:10px"><strong>Library reply</strong>' + esc(claim.staff_response) + "</div>"
        : "") +
      actions +
    "</article>";
  }

  /* ------------------------------------------------------------------ */
  /* Library desk — Security, 2FA, Backups & Audit Log                   */
  /* ------------------------------------------------------------------ */

  function securityTabTemplate() {
    var integ = state.integrity || { integrity: "ok", journal_mode: "WAL", counts: {}, backups: [] };
    var user = state.staffUser || {};
    var isAdmin = user.role === "admin";

    var backupsHtml = (integ.backups && integ.backups.length)
      ? integ.backups.slice(0, 5).map(function (b) {
          return '<div class="staff-user-row"><div><strong>' + esc(b.name) + "</strong><small>" + D.formatDateTime(b.created_at) + " · " + Math.round(b.size / 1024) + " KB</small></div><span class=\"badge badge-teal\">Verified</span></div>";
        }).join("")
      : '<div class="empty-inline">No backup files yet.</div>';

    var totpSection = user.totp_enabled
      ? '<p style="font-size:0.84rem;color:var(--muted);margin-bottom:10px">2FA Authenticator is <strong style="color:var(--teal)">ENABLED</strong> on your account.</p>' +
        '<form id="disable-2fa-form" style="display:flex;gap:8px;flex-wrap:wrap">' +
          '<input type="password" name="password" placeholder="Current password to disable 2FA" required style="flex:1;min-width:180px;padding:8px 10px;border:1px solid var(--line);border-radius:8px">' +
          '<button type="submit" class="btn btn-danger btn-sm">Disable 2FA</button>' +
        "</form>"
      : state.totpSetup
        ? '<div><p style="font-size:0.82rem;color:var(--muted)">Add this secret key to Google Authenticator / Authy, then enter the 6-digit code:</p>' +
            '<div class="totp-secret-box">' + esc(state.totpSetup.secret) + "</div>" +
            '<form id="enable-2fa-form" style="display:flex;gap:8px;flex-wrap:wrap">' +
              '<input type="text" name="code" maxlength="6" inputmode="numeric" placeholder="6-digit code" required style="flex:1;min-width:140px;padding:8px 10px;border:1px solid var(--line);border-radius:8px">' +
              '<button type="submit" class="btn btn-primary btn-sm">Verify &amp; Enable 2FA</button>' +
            "</form></div>"
        : '<p style="font-size:0.84rem;color:var(--muted);margin-bottom:10px">Add a 6-digit Authenticator app check so even a stolen password cannot enter the library desk.</p>' +
          '<button type="button" class="btn btn-primary btn-sm" data-start-2fa>' + icon("key") + " Setup 2FA Authenticator</button>";

    var staffRows = state.staffUsers.map(function (u) {
      var self = u.id === user.id;
      return '<div class="staff-user-row">' +
        "<div><strong>" + esc(u.display_name) + " (" + esc(u.role) + ")" + (u.totp_enabled ? ' <span class="badge badge-teal">2FA</span>' : "") + "</strong>" +
        "<small>" + esc(u.email) + " · " + (u.is_active ? "Active" : "Revoked") + "</small></div>" +
        (!self && isAdmin
          ? '<button type="button" class="btn ' + (u.is_active ? "btn-danger" : "btn-secondary") + ' btn-xs" data-toggle-staff="' + esc(u.id) + '" data-active="' + (u.is_active ? "0" : "1") + '">' +
              (u.is_active ? "Revoke access" : "Re-enable") + "</button>"
          : '<span class="cell-sub">' + (self ? "You" : "") + "</span>") +
      "</div>";
    }).join("");

    var eventsRows = state.securityEvents.slice(0, 25).map(function (ev) {
      var badgeTone = ev.severity === "critical" ? "red" : ev.severity === "warn" ? "orange" : "teal";
      return "<tr>" +
        '<td><span class="badge badge-' + badgeTone + '">' + esc(ev.event_type) + "</span></td>" +
        "<td>" + esc(ev.actor) + "</td>" +
        "<td>" + esc(ev.ip) + "</td>" +
        "<td>" + esc(ev.details) + "</td>" +
        "<td>" + D.formatDateTime(ev.created_at) + "</td>" +
      "</tr>";
    }).join("");

    return '<div class="security-grid">' +
      '<div class="panel">' +
        '<div class="panel-head"><div><h2>Data protection &amp; Backups</h2><p>ACID SQLite WAL storage with rolling checksummed backups.</p></div><span class="badge badge-' + (integ.integrity === "ok" ? "teal" : "red") + '">Integrity: ' + esc(integ.integrity.toUpperCase()) + "</span></div>" +
        '<div class="sec-kv">' +
          "<div><span>Items / Lost / Claims</span><strong>" + (integ.counts.items || 0) + " / " + (integ.counts.lost_reports || 0) + " / " + (integ.counts.claims || 0) + "</strong></div>" +
          "<div><span>Last snapshot</span><strong>" + (integ.last_backup_at ? D.formatDateTime(integ.last_backup_at) : "Pending") + "</strong></div>" +
        "</div>" +
        '<div class="table-actions" style="margin-bottom:14px">' +
          '<button type="button" class="btn btn-primary btn-sm" data-create-backup>' + icon("database") + " Backup snapshot now</button>" +
          '<button type="button" class="btn btn-secondary btn-sm" data-export-json-backup>' + icon("download") + " Download JSON archive</button>" +
        "</div>" +
        '<div class="staff-chip-row">' + backupsHtml + "</div>" +
      "</div>" +

      '<div class="panel">' +
        '<div class="panel-head"><div><h2>Access &amp; 2FA Protection</h2><p>Defend the library portal against unauthorized access.</p></div>' +
        '<button type="button" class="btn btn-danger btn-xs" data-revoke-sessions>Sign out all devices</button></div>' +
        totpSection +
        '<hr style="border:0;border-top:1px solid var(--line-soft);margin:16px 0">' +
        '<form id="change-password-form" style="display:flex;flex-direction:column;gap:8px">' +
          '<strong style="font-size:0.84rem">Change your staff password</strong>' +
          '<input type="password" name="current_password" placeholder="Current password" required style="padding:8px 10px;border:1px solid var(--line);border-radius:8px">' +
          '<input type="password" name="new_password" minlength="10" placeholder="New password (min 10 chars, letter + number)" required style="padding:8px 10px;border:1px solid var(--line);border-radius:8px">' +
          '<div class="form-error" id="pw-change-error" role="alert"></div>' +
          '<button type="submit" class="btn btn-secondary btn-sm">Update password</button>' +
        "</form>" +
      "</div>" +
    "</div>" +

    '<div class="panel">' +
      '<div class="panel-head"><div><h2>Staff accounts</h2><p>Only active allowlisted staff can sign in.</p></div>' +
      (isAdmin ? '<button type="button" class="btn btn-primary btn-sm" data-open-add-staff>' + icon("plus") + " Add staff member</button>" : "") +
      "</div>" +
      '<div class="staff-chip-row">' + staffRows + "</div>" +
    "</div>" +

    '<div class="panel">' +
      '<div class="panel-head"><div><h2>Live Security &amp; Audit Log</h2><p>Blocked intrusion attempts, lockouts, and library staff actions.</p></div></div>' +
      '<div class="table-wrap"><table class="data-table"><thead><tr><th>Event</th><th>Actor</th><th>IP</th><th>Details</th><th>Time</th></tr></thead><tbody>' +
      (eventsRows || '<tr><td colspan="5">No security events recorded yet.</td></tr>') +
      "</tbody></table></div>" +
    "</div>";
  }

  function openAddStaffModal() {
    openModal({
      eyebrow: "Staff access control",
      title: "Add library staff account",
      body: '<form id="add-staff-form">' +
        '<div class="form-grid">' +
          '<div class="form-field full"><label for="new-staff-name">Full name *</label><input type="text" id="new-staff-name" name="display_name" required></div>' +
          '<div class="form-field full"><label for="new-staff-email">Email *</label><input type="email" id="new-staff-email" name="email" required></div>' +
          '<div class="form-field"><label for="new-staff-role">Role</label><select id="new-staff-role" name="role"><option value="staff">Library Staff</option><option value="admin">Library Admin</option></select></div>' +
          '<div class="form-field"><label for="new-staff-pass">Password *</label><input type="password" id="new-staff-pass" name="password" minlength="10" required placeholder="Min 10 chars, letter + number"></div>' +
        "</div>" +
        '<div class="form-error" id="add-staff-error" role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-secondary" data-close-modal>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" id="add-staff-submit">Create account</button>' +
        "</div>" +
      "</form>"
    });
  }

  /* ------------------------------------------------------------------ */
  /* Library desk — add / edit item                                     */
  /* ------------------------------------------------------------------ */

  function openItemForm(item) {
    var editing = !!item;
    var data = item || {
      category: "",
      title: "",
      description: "",
      found_location: "",
      found_date: D.todayInputValue(),
      finder_name: "",
      finder_contact: "",
      staff_notes: ""
    };

    var body = '<form id="staff-item-form" data-item-id="' + (editing ? esc(item.id) : "") + '">' +
      '<div class="form-grid">' +
        '<div class="form-field"><label for="staff-item-category">Category *</label><select id="staff-item-category" name="category" required>' +
          optionsHtml(D.CATEGORIES, data.category, "Choose a category") + "</select></div>" +
        '<div class="form-field"><label for="staff-item-date">Date found *</label><input type="date" id="staff-item-date" name="found_date" max="' + D.todayInputValue() + '" value="' + esc(data.found_date || D.todayInputValue()) + '" required></div>' +
        '<div class="form-field full"><label for="staff-item-title">Item name *</label><input type="text" id="staff-item-title" name="title" maxlength="90" value="' + esc(data.title) + '" required></div>' +
        '<div class="form-field full"><label for="staff-item-description">Public description *</label><textarea id="staff-item-description" name="description" maxlength="300" required>' + esc(data.description) + "</textarea>" +
          '<span class="help">Shown on the public board. Do not include names, ID numbers, or contact details.</span></div>' +
        '<div class="form-field"><label for="staff-item-location">Found at *</label><select id="staff-item-location" name="location" required>' +
          optionsHtml(D.LOCATIONS, data.found_location, "Choose a location") + "</select></div>" +
        '<div class="form-field"><label for="staff-item-finder">Finder name</label><input type="text" id="staff-item-finder" name="finder_name" maxlength="80" value="' + esc(data.finder_name || "") + '"></div>' +
        '<div class="form-field full"><label for="staff-item-contact">Finder contact</label><input type="text" id="staff-item-contact" name="finder_contact" maxlength="20" inputmode="tel" autocomplete="tel" value="' + esc(data.finder_contact || "") + '"></div>' +
        '<div class="form-field full"><label for="staff-item-photo">Item photo <span class="optional">(optional)</span></label><div class="photo-picker" data-photo-picker style="margin-top:8px"><input type="hidden" name="photo" id="staff-item-photo-value" value=""><input type="file" id="staff-item-photo" class="photo-input" accept="image/*" data-photo-input capture="environment"><label class="photo-drop" for="staff-item-photo"><span class="photo-drop-icon"><svg class="icon"><use href="#i-camera"></use></svg></span><span class="photo-drop-copy"><strong>Add a photo</strong><span>JPG, PNG, or WebP.</span></span></label><button type="button" class="photo-take" id="staff-item-photo-take" data-photo-take title="Open camera and take a photo"><svg class="icon"><use href="#i-camera"></use></svg><span>Take photo</span></button><div class="photo-preview" data-photo-preview hidden><img alt="Selected item photo"><button type="button" class="photo-remove" data-photo-remove aria-label="Remove photo"><svg class="icon"><use href="#i-close"></use></svg></button></div><p class="photo-status" data-photo-status aria-live="polite"></p></div><span class="help">Optional photo of the item.</span></div>' +
        '<div class="form-field full"><label for="staff-item-notes">Staff notes <span class="optional">(private)</span></label><textarea id="staff-item-notes" name="staff_notes" maxlength="500">' + esc(data.staff_notes || "") + "</textarea>" +
          '<span class="help">Only staff can see this. Note the storage shelf or verification details.</span></div>' +
      "</div>" +
      '<div class="form-error" id="staff-item-error" role="alert"></div>' +
      '<div class="modal-actions">' +
        '<button type="button" class="btn btn-secondary" data-close-modal>Cancel</button>' +
        '<button type="submit" class="btn btn-primary" id="staff-item-submit">' + (editing ? "Save changes" : "Log item") + "</button>" +
      "</div>" +
    "</form>";

    openModal({
      eyebrow: editing ? "Edit record · " + item.ref : "New record",
      title: editing ? "Edit item details" : "Log an item at the desk",
      subtitle: editing ? "Changes are saved immediately." : "Use this when an item is handed in without an online report.",
      body: body,
      wide: true
    });
    if (editing && data.photo) {
      var modalRoot = $("#modal-root");
      var picker = modalRoot.querySelector("[data-photo-picker]");
      if (picker) setPhotoPreview(picker, data.photo);
    }
  }

  async function handleStaffItemSubmit(form) {
    clearFormError("staff-item-error");

    var id = form.getAttribute("data-item-id");
    var photoInput = form.querySelector('input[name="photo"][type="hidden"]');
    var fields = {
      category: form.elements.category.value,
      title: form.elements.title.value.trim(),
      description: form.elements.description.value.trim(),
      location: form.elements.location.value,
      found_date: form.elements.found_date.value,
      finder_name: form.elements.finder_name.value.trim(),
      finder_contact: form.elements.finder_contact.value.trim(),
      staff_notes: form.elements.staff_notes.value.trim(),
      photo: photoInput ? photoInput.value : ""
    };

    if (!fields.category || !fields.title || !fields.description || !fields.location || !fields.found_date) {
      setFormError("staff-item-error", "Please fill in the category, item name, description, location, and date found.");
      return;
    }
    if (fields.title.length < 3) {
      setFormError("staff-item-error", "Please enter a slightly longer item name.");
      return;
    }
    if (fields.description.length < 8) {
      setFormError("staff-item-error", "Please add a little more detail about the item.");
      return;
    }
    if (fields.found_date > D.todayInputValue()) {
      setFormError("staff-item-error", "The date found cannot be in the future.");
      return;
    }
    if (fields.finder_contact && !D.isValidPhone(fields.finder_contact)) {
      setFormError("staff-item-error", "Please enter a valid finder phone number (7–15 digits), or leave it blank.");
      return;
    }

    var submit = $("#staff-item-submit");
    setBusy(submit, true, "Saving…");
    try {
      if (id) {
        await state.store.updateItem(id, fields);
        toast("Item record updated.", "success");
      } else {
        var result = await state.store.staffLogItem(fields);
        var msg = "Item logged as " + result.ref + ".";
        if (result.matching_lost_reports && result.matching_lost_reports.length) {
          msg += " (" + result.matching_lost_reports.length + " matching lost request found!)";
        }
        toast(msg, "success");
      }
      closeModal();
      await refreshAdmin();
    } catch (error) {
      console.error(error);
      setFormError("staff-item-error", friendlyError(error));
    } finally {
      setBusy(submit, false);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Library desk — actions                                             */
  /* ------------------------------------------------------------------ */

  function findStaffItem(id) {
    return state.staffItems.find(function (row) { return row.id === id; }) || null;
  }

  function handleAdminAction(button) {
    var action = button.getAttribute("data-admin-action");
    var id = button.getAttribute("data-id");
    var item = findStaffItem(id);

    if (!item) {
      toast("That item could not be found. Refresh the desk and try again.", "error");
      return;
    }

    if (action === "receive") {
      openConfirm({
        eyebrow: "Confirm receipt",
        title: "Receive " + item.ref + " at the library?",
        message: "Check that the item matches <strong>" + esc(item.title) + "</strong>. Once received, it appears on the public board as available to claim.",
        confirmLabel: "Yes, receive item",
        onConfirm: async function () {
          await state.store.confirmReceipt(item.id);
          toast(item.ref + " is now on the public board.", "success");
          await refreshAdmin();
        }
      });
    } else if (action === "collect") {
      openConfirm({
        eyebrow: "Handover",
        title: "Mark " + item.ref + " as collected?",
        message: "Confirm that the owner has collected <strong>" + esc(item.title) + "</strong>.",
        confirmLabel: "Mark as returned",
        onConfirm: async function () {
          await state.store.markReturned(item.id, "");
          toast(item.ref + " has been returned to its owner.", "success");
          await refreshAdmin();
        }
      });
    } else if (action === "archive") {
      openConfirm({
        eyebrow: "Close record",
        title: "Archive " + item.ref + "?",
        message: "Archived items are hidden from the public board. Use this for unclaimed items that are no longer held at the desk.",
        confirmLabel: "Archive item",
        danger: true,
        onConfirm: async function () {
          await state.store.archiveItem(item.id);
          toast(item.ref + " archived.", "info");
          await refreshAdmin();
        }
      });
    }
  }

  function handleReviewClaim(button) {
    var id = button.getAttribute("data-review-claim");
    var decision = button.getAttribute("data-decision");
    var claim = state.staffClaims.find(function (row) { return row.id === id; });
    if (!claim) {
      toast("That claim could not be found. Refresh the desk and try again.", "error");
      return;
    }

    var item = claimItemFor(claim);
    var approve = decision === "approved";
    var defaultReply = approve
      ? "Proof verified! Please collect " + (item ? item.ref : "your item") + " from the " + (cfg.LIBRARY_NAME || "Central Library") + " desk with claim code " + claim.claim_code + "."
      : "The submitted proof did not match the item details on file. Please visit the library desk in person if you need further help.";

    openConfirm({
      eyebrow: approve ? "Approve claim" : "Reject claim",
      title: approve ? "Approve this claim?" : "Mark this claim as not approved?",
      message: approve
        ? "The claimant will see <strong>" + esc(claim.claim_code) + "</strong> as ready to collect for <strong>" + esc(item ? item.title : "this item") + "</strong>."
        : "The claimant will see that their claim was not approved. The item stays available for other claims.",
      extraHtml: '<div class="form-field" style="margin-top:14px"><label for="confirm-staff-reply">Response message to claimant</label><textarea id="confirm-staff-reply" rows="3" maxlength="400" style="width:100%;padding:10px;border:1px solid var(--line);border-radius:10px">' + esc(defaultReply) + "</textarea></div>",
      confirmLabel: approve ? "Approve & send reply" : "Reject & send reply",
      danger: !approve,
      onConfirm: async function (replyVal) {
        await state.store.reviewClaim(id, decision, replyVal);
        toast(
          approve ? "Claim approved and reply sent." : "Claim marked as not approved.",
          approve ? "success" : "info"
        );
        await refreshAdmin();
      }
    });
  }

  function openCollectVerifyModal(item, claim) {
    state.pendingCollection = { itemId: item.id, claimCode: claim.claim_code };
    openModal({
      eyebrow: "Verify collection",
      title: "Mark item as collected",
      body: '<div class="verify-collect">' +
        '<div class="verify-info">' +
          "<p><strong>Item:</strong> " + esc(item ? item.title : "Item") + "</p>" +
          "<p><strong>Reference:</strong> " + esc(item ? item.ref : "") + "</p>" +
          '<p><strong>Expected claim code:</strong> <span class="claim-code-badge">' + esc(claim.claim_code) + "</span></p>" +
          "<p><strong>Claimant:</strong> " + esc(claim.claimant_name) + "</p>" +
          "<p><strong>Phone:</strong> " + esc(claim.claimant_contact) + "</p>" +
        "</div>" +
        '<div class="form-field"><label for="verify-code">Enter the claim code shown by the student *</label><input type="text" id="verify-code" name="code" maxlength="16" placeholder="e.g. ' + esc(claim.claim_code) + '" required></div>' +
        '<div class="form-error" id="verify-error" role="alert"></div>' +
      "</div>",
      wide: false
    });
    var modalRoot = $("#modal-root");
    var modalBody = modalRoot.querySelector(".modal-body");
    var actions = document.createElement("div");
    actions.className = "modal-actions";
    actions.innerHTML =
      '<button type="button" class="btn btn-secondary" data-close-modal>' + icon("close") + " Cancel</button>" +
      '<button type="button" class="btn btn-primary" data-verify-collect-confirm>' + icon("check") + " Verify & Mark Collected</button>";
    modalBody.appendChild(actions);
  }

  async function handleVerifyCollection() {
    clearFormError("verify-error");
    var codeInput = $("#verify-code");
    var entered = codeInput.value.trim().toUpperCase();
    var expected = String(state.pendingCollection && state.pendingCollection.claimCode || "").toUpperCase();
    if (!entered) {
      setFormError("verify-error", "Please enter the claim code.");
      return;
    }
    if (entered !== expected) {
      setFormError("verify-error", "Claim code does not match. Please check and try again.");
      return;
    }
    clearFormError("verify-error");
    var btn = document.querySelector("[data-verify-collect-confirm]");
    setBusy(btn, true, "Verifying…");
    var itemId = state.pendingCollection && state.pendingCollection.itemId;
    try {
      if (!itemId) throw new Error("ITEM_NOT_FOUND");
      await state.store.markReturned(itemId, entered);
      state.pendingCollection = null;
      closeModal();
      toast("Item verified and marked returned to its owner.", "success");
      await refreshAdmin();
    } catch (error) {
      console.error(error);
      setFormError("verify-error", friendlyError(error));
      setBusy(btn, false);
    }
  }

  function exportItemsCsv() {
    if (!state.staffItems.length) {
      toast("There is nothing to export yet.", "info");
      return;
    }

    var headers = ["Reference", "Category", "Item", "Description", "Found at", "Date found", "Status",
      "Finder name", "Finder contact", "Staff notes", "Created", "Received", "Returned"];
    var rows = [headers.map(D.csvEscape).join(",")];

    state.staffItems.forEach(function (item) {
      rows.push([
        item.ref,
        D.categoryMeta(item.category).label,
        item.title,
        item.description,
        item.found_location,
        item.found_date,
        D.statusMeta(item.status).label,
        item.finder_name,
        item.finder_contact,
        item.staff_notes,
        item.created_at,
        item.received_at,
        item.returned_at
      ].map(D.csvEscape).join(","));
    });

    downloadFile("lost-found-items-" + D.todayInputValue() + ".csv", "\ufeff" + rows.join("\r\n"), "text/csv;charset=utf-8;");
    toast("Item register downloaded as CSV (formula-safe).", "success");
  }

  function downloadFile(filename, content, mime) {
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function confirmLogout() {
    openConfirm({
      eyebrow: "Library desk",
      title: "Sign out of the library desk?",
      message: "You will need your staff credentials to sign in again.",
      confirmLabel: "Sign out",
      onConfirm: async function () {
        await state.store.signOut();
        state.staffUser = null;
        toast("Signed out of the library desk.", "info");
        await renderStaff();
      }
    });
  }

  function confirmResetDemo() {
    openConfirm({
      eyebrow: "Local preview",
      title: "Reset local preview data?",
      message: "This clears all locally stored preview items and claims in this browser.",
      confirmLabel: "Reset local data",
      danger: true,
      onConfirm: async function () {
        if (typeof state.store.resetDemoData === "function") {
          state.store.resetDemoData();
        }
        state.staffTab = "overview";
        state.claimFilter = "pending";
        toast("Local preview data cleared.", "success");
        await refreshAdmin();
      }
    });
  }

  function refreshAdminTable() {
    var wrap = $("#admin-items-table-wrap");
    if (!wrap) return;
    var filtered = filteredAdminItems();
    wrap.innerHTML = adminItemsTableHtml(filtered);
    var shown = $("#admin-items-shown");
    if (shown) shown.textContent = filtered.length + " shown";
  }

  /* ------------------------------------------------------------------ */
  /* Delegated event handlers                                            */
  /* ------------------------------------------------------------------ */

  function closestMatch(target, selector) {
    var node = target;
    while (node && node.nodeType === 1) {
      if (node.matches && node.matches(selector)) return node;
      node = node.parentElement;
    }
    return null;
  }

  async function handleDocumentClick(event) {
    var target = event.target;

    if (closestMatch(target, "[data-close-modal]")) {
      event.preventDefault();
      closeModal();
      return;
    }

    var copyButton = closestMatch(target, "[data-copy]");
    if (copyButton) {
      event.preventDefault();
      copyText(copyButton.getAttribute("data-copy"));
      return;
    }

    if (closestMatch(target, "[data-print-tag]")) {
      event.preventDefault();
      printTag(state.lastReport);
      return;
    }

    var takePhoto = closestMatch(target, "[data-photo-take]");
    if (takePhoto) {
      event.preventDefault();
      var picker = closestMatch(takePhoto, ".photo-picker");
      openCamera().then(function (dataUrl) {
        if (dataUrl) setPhotoPreview(picker, dataUrl);
      });
      return;
    }

    var removePhoto = closestMatch(target, "[data-photo-remove]");
    if (removePhoto) {
      event.preventDefault();
      var picker = closestMatch(removePhoto, ".photo-picker");
      setPhotoPreview(picker, "");
      var fileInput = picker ? picker.querySelector(".photo-input") : null;
      if (fileInput) fileInput.value = "";
      return;
    }

    if (closestMatch(target, "[data-report-another]")) {
      event.preventDefault();
      resetReportForm(true);
      return;
    }

    if (closestMatch(target, "[data-lost-another]")) {
      event.preventDefault();
      resetLostForm(true);
      return;
    }

    var boardTab = closestMatch(target, "[data-board-tab]");
    if (boardTab) {
      event.preventDefault();
      state.boardTab = boardTab.getAttribute("data-board-tab") || "found";
      updateBoardTabs();
      applyFoundFilters();
      return;
    }

    var foundMatchBtn = closestMatch(target, "[data-found-match]");
    if (foundMatchBtn) {
      event.preventDefault();
      var ref = foundMatchBtn.getAttribute("data-found-match");
      var rep = state.publicLost.find(function (r) { return r.lost_ref === ref; });
      if (rep) {
        state.prefillReport = {
          category: rep.category,
          location: rep.lost_location,
          title: rep.title,
          note: "Possible match for lost request " + rep.lost_ref + ": " + rep.description
        };
      }
      window.location.hash = "#/report";
      return;
    }

    var trackButton = closestMatch(target, "[data-track-code]");
    if (trackButton) {
      event.preventDefault();
      goToTrack(trackButton.getAttribute("data-track-code"));
      return;
    }

    var openItem = closestMatch(target, "[data-open-item]");
    if (openItem) {
      event.preventDefault();
      openItemModal(openItem.getAttribute("data-open-item"));
      return;
    }

    var categoryChip = closestMatch(target, "[data-category-filter]");
    if (categoryChip) {
      event.preventDefault();
      state.filters.category = categoryChip.getAttribute("data-category-filter");
      renderCategoryChips();
      applyFoundFilters();
      return;
    }

    if (closestMatch(target, "#found-clear") || closestMatch(target, "[data-clear-filters]")) {
      event.preventDefault();
      resetFoundFilters();
      return;
    }

    if (closestMatch(target, "[data-retry-route]")) {
      event.preventDefault();
      handleRoute();
      return;
    }

    var tabButton = closestMatch(target, "[data-staff-tab], [data-tab-jump]");
    if (tabButton) {
      event.preventDefault();
      var jump = tabButton.getAttribute("data-tab-jump");
      state.staffTab = tabButton.getAttribute("data-staff-tab") || jump || "overview";
      if (jump === "claims") state.claimFilter = "pending";
      renderStaffTab();
      return;
    }

    if (closestMatch(target, "[data-refresh-staff]")) {
      event.preventDefault();
      refreshAdmin();
      return;
    }

    if (closestMatch(target, "[data-logout]")) {
      event.preventDefault();
      confirmLogout();
      return;
    }

    if (closestMatch(target, "[data-reset-demo]")) {
      event.preventDefault();
      confirmResetDemo();
      return;
    }

    if (closestMatch(target, "[data-export-csv]")) {
      event.preventDefault();
      exportItemsCsv();
      return;
    }

    if (closestMatch(target, "[data-add-item]")) {
      event.preventDefault();
      openItemForm(null);
      return;
    }

    var editButton = closestMatch(target, "[data-edit-item]");
    if (editButton) {
      event.preventDefault();
      var editItem = findStaffItem(editButton.getAttribute("data-edit-item"));
      if (editItem) openItemForm(editItem);
      return;
    }

    var actionButton = closestMatch(target, "[data-admin-action]");
    if (actionButton) {
      event.preventDefault();
      handleAdminAction(actionButton);
      return;
    }

    var reviewButton = closestMatch(target, "[data-review-claim]");
    if (reviewButton) {
      event.preventDefault();
      handleReviewClaim(reviewButton);
      return;
    }

    var respondLostBtn = closestMatch(target, "[data-respond-lost]");
    if (respondLostBtn) {
      event.preventDefault();
      openLostRespondModal(
        respondLostBtn.getAttribute("data-respond-lost"),
        respondLostBtn.getAttribute("data-prefill-match")
      );
      return;
    }

    var verifyButton = closestMatch(target, "[data-verify-collect]");
    if (verifyButton) {
      event.preventDefault();
      var itemId = verifyButton.getAttribute("data-verify-collect");
      var code = verifyButton.getAttribute("data-code");
      var item = findStaffItem(itemId);
      var claim = state.staffClaims.find(function (c) {
        return c.claim_code === code && c.item_id === itemId;
      });
      if (item && claim) {
        openCollectVerifyModal(item, claim);
      } else {
        toast("That claim could not be found. Refresh the desk and try again.", "error");
      }
      return;
    }

    if (closestMatch(target, "[data-verify-collect-confirm]")) {
      event.preventDefault();
      handleVerifyCollection();
      return;
    }

    var claimFilterButton = closestMatch(target, "[data-claim-filter]");
    if (claimFilterButton) {
      event.preventDefault();
      state.claimFilter = claimFilterButton.getAttribute("data-claim-filter");
      renderStaffTab();
      return;
    }

    var lostFilterButton = closestMatch(target, "[data-lost-filter]");
    if (lostFilterButton) {
      event.preventDefault();
      state.lostFilter = lostFilterButton.getAttribute("data-lost-filter");
      renderStaffTab();
      return;
    }

    if (closestMatch(target, "[data-create-backup]")) {
      event.preventDefault();
      try {
        var snap = await state.store.createBackup();
        toast("Backup snapshot saved: " + snap.name, "success");
        await refreshAdmin();
      } catch (err) {
        toast(friendlyError(err), "error");
      }
      return;
    }

    if (closestMatch(target, "[data-export-json-backup]")) {
      event.preventDefault();
      try {
        var dump = await state.store.exportBackupJson();
        downloadFile(
          "lost-found-backup-" + D.todayInputValue() + ".json",
          JSON.stringify(dump, null, 2),
          "application/json"
        );
        toast("Full JSON backup downloaded.", "success");
      } catch (err) {
        toast(friendlyError(err), "error");
      }
      return;
    }

    if (closestMatch(target, "[data-start-2fa]")) {
      event.preventDefault();
      try {
        state.totpSetup = await state.store.start2FA();
        renderStaffTab();
      } catch (err) {
        toast(friendlyError(err), "error");
      }
      return;
    }

    if (closestMatch(target, "[data-revoke-sessions]")) {
      event.preventDefault();
      openConfirm({
        eyebrow: "Emergency security",
        title: "Sign out all staff devices?",
        message: "This immediately terminates every active library session everywhere, including this browser.",
        confirmLabel: "Revoke all sessions",
        danger: true,
        onConfirm: async function () {
          await state.store.revokeAllSessions();
          state.staffUser = null;
          toast("All sessions revoked.", "info");
          await renderStaff();
        }
      });
      return;
    }

    if (closestMatch(target, "[data-open-add-staff]")) {
      event.preventDefault();
      openAddStaffModal();
      return;
    }

    var toggleStaffBtn = closestMatch(target, "[data-toggle-staff]");
    if (toggleStaffBtn) {
      event.preventDefault();
      var targetId = toggleStaffBtn.getAttribute("data-toggle-staff");
      var active = toggleStaffBtn.getAttribute("data-active") === "1";
      try {
        await state.store.toggleStaffActive(targetId, active);
        toast(active ? "Staff account re-enabled." : "Staff access revoked.", "info");
        await refreshAdmin();
      } catch (err) {
        toast(friendlyError(err), "error");
      }
      return;
    }

    if (closestMatch(target, "[data-nav]")) closeMenu();
  }

  async function handleDocumentSubmit(event) {
    var form = event.target;
    if (!form || form.tagName !== "FORM") return;

    if (form.id === "report-form") {
      event.preventDefault();
      handleReportSubmit(form);
    } else if (form.id === "lost-form") {
      event.preventDefault();
      handleLostSubmit(form);
    } else if (form.id === "claim-form") {
      event.preventDefault();
      handleClaimSubmit(form);
    } else if (form.id === "track-form") {
      event.preventDefault();
      handleTrackSubmit(form);
    } else if (form.id === "owner-reply-form") {
      event.preventDefault();
      handleOwnerReplySubmit(form);
    } else if (form.id === "staff-setup-form") {
      event.preventDefault();
      handleStaffSetup(form);
    } else if (form.id === "staff-login-form") {
      event.preventDefault();
      handleStaffLogin(form);
    } else if (form.id === "staff-item-form") {
      event.preventDefault();
      handleStaffItemSubmit(form);
    } else if (form.id === "staff-lost-respond-form") {
      event.preventDefault();
      handleStaffLostRespondSubmit(form);
    } else if (form.id === "enable-2fa-form") {
      event.preventDefault();
      try {
        await state.store.enable2FA(form.elements.code.value.trim());
        state.totpSetup = null;
        toast("2FA Authenticator enabled!", "success");
        await refreshAdmin();
      } catch (err) {
        toast(friendlyError(err), "error");
      }
    } else if (form.id === "disable-2fa-form") {
      event.preventDefault();
      try {
        await state.store.disable2FA(form.elements.password.value);
        toast("2FA disabled.", "info");
        await refreshAdmin();
      } catch (err) {
        toast(friendlyError(err), "error");
      }
    } else if (form.id === "change-password-form") {
      event.preventDefault();
      clearFormError("pw-change-error");
      try {
        await state.store.changePassword(form.elements.current_password.value, form.elements.new_password.value);
        form.reset();
        toast("Password updated successfully.", "success");
      } catch (err) {
        setFormError("pw-change-error", friendlyError(err));
      }
    } else if (form.id === "add-staff-form") {
      event.preventDefault();
      clearFormError("add-staff-error");
      var btn = $("#add-staff-submit");
      setBusy(btn, true, "Creating…");
      try {
        await state.store.createStaffUser({
          display_name: form.elements.display_name.value.trim(),
          email: form.elements.email.value.trim(),
          role: form.elements.role.value,
          password: form.elements.password.value
        });
        closeModal();
        toast("Staff account created.", "success");
        await refreshAdmin();
      } catch (err) {
        setFormError("add-staff-error", friendlyError(err));
      } finally {
        setBusy(btn, false);
      }
    }
  }

  function handleDocumentInput(event) {
    if (event.target.id === "found-search") {
      state.filters.q = event.target.value;
      applyFoundFilters();
    } else if (event.target.id === "admin-item-search") {
      state.itemSearch = event.target.value;
      refreshAdminTable();
    }
  }

  function handleDocumentChange(event) {
    var id = event.target.id;
    if (id === "found-location") {
      state.filters.location = event.target.value;
      applyFoundFilters();
    } else if (id === "found-status") {
      state.filters.status = event.target.value;
      applyFoundFilters();
    } else if (id === "admin-item-status") {
      state.itemStatus = event.target.value;
      refreshAdminTable();
    } else if (event.target.classList && event.target.classList.contains("photo-input")) {
      var file = event.target.files && event.target.files[0];
      if (!file) return;
      var picker = closestMatch(event.target, ".photo-picker");
      var status = picker ? picker.querySelector("[data-photo-status]") : null;
      if (status) status.textContent = "Resizing photo…";
      compressPhoto(file).then(function (dataUrl) {
        if (dataUrl) {
          setPhotoPreview(picker, dataUrl);
        } else {
          if (status) status.textContent = "";
          event.target.value = "";
        }
      });
    }
  }

  function handleDocumentKeydown(event) {
    var modalRoot = $("#modal-root");
    if (event.key === "Escape") {
      if (modalRoot && modalRoot.classList.contains("is-open")) {
        event.preventDefault();
        closeModal();
        return;
      }
      if (document.body.classList.contains("menu-open")) closeMenu();
      return;
    }
    if (event.key === "Tab" && modalRoot && modalRoot.classList.contains("is-open")) {
      trapFocus(event, modalRoot);
    }
  }
})();
