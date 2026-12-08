/* Shared constants, helpers and formatting for Lost & Found Station. */
(function () {
  "use strict";

  var CATEGORIES = [
    { id: "id-card", label: "ID card", icon: "id" },
    { id: "bottle", label: "Water bottle", icon: "bottle" },
    { id: "calculator", label: "Calculator", icon: "calculator" },
    { id: "umbrella", label: "Umbrella", icon: "umbrella" },
    { id: "lab-coat", label: "Lab coat", icon: "coat" },
    { id: "electronics", label: "Earphones / electronics", icon: "headphones" },
    { id: "stationery", label: "Stationery", icon: "notebook" },
    { id: "other", label: "Other item", icon: "box" }
  ];

  var LOCATIONS = [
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
  ];

  var STATUS = {
    pending_dropoff: {
      label: "Awaiting drop-off",
      tone: "orange",
      public: false,
      help: "Reported online. The item has not reached the library desk yet."
    },
    available: {
      label: "At the library",
      tone: "teal",
      public: true,
      help: "The item is with library staff and can be claimed."
    },
    claim_pending: {
      label: "Claim under review",
      tone: "amber",
      public: true,
      help: "A claim has been submitted and library staff are checking it."
    },
    ready: {
      label: "Ready to collect",
      tone: "blue",
      public: true,
      help: "The claim was approved. The owner can collect the item from the library."
    },
    returned: {
      label: "Returned",
      tone: "gray",
      public: true,
      help: "The item has been returned to its owner."
    },
    archived: {
      label: "Archived",
      tone: "gray",
      public: false,
      help: "The record is closed and hidden from the public board."
    }
  };

  var CLAIM_STATUS = {
    pending: { label: "Under review", tone: "amber" },
    approved: { label: "Ready to collect", tone: "blue" },
    rejected: { label: "Not approved", tone: "red" },
    collected: { label: "Collected", tone: "gray" }
  };

  var LOST_STATUS = {
    open: { label: "Searching", tone: "orange", help: "Posted by the owner. Library staff and campus finders are keeping watch." },
    investigating: { label: "Library checking", tone: "amber", help: "Library staff have seen this post and are checking storage shelves." },
    matched: { label: "Match found", tone: "blue", help: "Library staff linked a found item! Track your code for pickup details." },
    resolved: { label: "Resolved", tone: "teal", help: "The owner and library marked this lost item as resolved." },
    closed: { label: "Closed", tone: "gray", help: "This lost report is closed." }
  };

  var URGENCY = [
    { id: "normal", label: "Standard" },
    { id: "urgent", label: "Urgent (ID card / Exam / Keys)" }
  ];

  var ACTIVE_STATUSES = ["available", "claim_pending", "ready"];

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function parseDate(value) {
    if (!value) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      var parts = value.split("-").map(Number);
      return new Date(parts[0], parts[1] - 1, parts[2]);
    }
    var date = new Date(value);
    return isNaN(date.getTime()) ? null : date;
  }

  function formatDate(value) {
    var date = parseDate(value);
    if (!date) return "—";
    return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  }

  function formatDateTime(value) {
    var date = parseDate(value);
    if (!date) return "—";
    return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) +
      ", " + date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  }

  function todayInputValue() {
    var now = new Date();
    var month = String(now.getMonth() + 1).padStart(2, "0");
    var day = String(now.getDate()).padStart(2, "0");
    return now.getFullYear() + "-" + month + "-" + day;
  }

  function uid(prefix) {
    return (prefix || "id") + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  }

  function makeClaimCode(length) {
    var len = length || 8;
    var alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    var code = "";
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      var arr = new Uint8Array(len);
      window.crypto.getRandomValues(arr);
      for (var i = 0; i < len; i += 1) {
        code += alphabet.charAt(arr[i] % alphabet.length);
      }
      return code;
    }
    for (var j = 0; j < len; j += 1) {
      code += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
    }
    return code;
  }

  function categoryMeta(id) {
    for (var i = 0; i < CATEGORIES.length; i += 1) {
      if (CATEGORIES[i].id === id) return CATEGORIES[i];
    }
    return CATEGORIES[CATEGORIES.length - 1];
  }

  function statusMeta(id) {
    return STATUS[id] || STATUS.archived;
  }

  function claimStatusMeta(id) {
    return CLAIM_STATUS[id] || CLAIM_STATUS.pending;
  }

  function lostStatusMeta(id) {
    return LOST_STATUS[id] || LOST_STATUS.open;
  }

  // Prevents CSV formula injection (CWE-1236) when opened in Excel/Sheets
  function csvEscape(value) {
    var text = String(value == null ? "" : value);
    if (/^[=+\-@\t\r]/.test(text)) {
      text = "'" + text;
    }
    if (/[",\n\r']/.test(text)) {
      return '"' + text.replace(/"/g, '""') + '"';
    }
    return text;
  }

  function safePhotoUrl(value) {
    var url = String(value || "").trim();
    if (!url) return "";
    if (/^data:image\/(?:jpeg|png|webp|gif);base64,[a-z0-9+/=]+$/i.test(url)) return url;
    if (/^assets\/photos\/[a-z0-9._-]+$/i.test(url)) return url;
    return "";
  }

  function isValidPhone(value) {
    var text = String(value || "").trim();
    if (!text) return false;
    if (!/^[+()0-9 .-]+$/.test(text)) return false;
    var digits = text.replace(/\D/g, "");
    return digits.length >= 7 && digits.length <= 15;
  }

  function createSeedData() {
    return {
      items: [],
      claims: [],
      lostReports: [],
      lostMessages: [],
      seq: 0,
      lostSeq: 0
    };
  }

  window.LFS_DATA = {
    CATEGORIES: CATEGORIES,
    LOCATIONS: LOCATIONS,
    STATUS: STATUS,
    CLAIM_STATUS: CLAIM_STATUS,
    LOST_STATUS: LOST_STATUS,
    URGENCY: URGENCY,
    ACTIVE_STATUSES: ACTIVE_STATUSES,
    escapeHtml: escapeHtml,
    formatDate: formatDate,
    formatDateTime: formatDateTime,
    todayInputValue: todayInputValue,
    categoryMeta: categoryMeta,
    statusMeta: statusMeta,
    claimStatusMeta: claimStatusMeta,
    lostStatusMeta: lostStatusMeta,
    makeClaimCode: makeClaimCode,
    uid: uid,
    csvEscape: csvEscape,
    safePhotoUrl: safePhotoUrl,
    isValidPhone: isValidPhone,
    createSeedData: createSeedData
  };
})();
