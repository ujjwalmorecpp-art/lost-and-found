"use strict";

const crypto = require("node:crypto");

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/* ------------------------------------------------------------------ */
/* Password hashing (scrypt + constant-time comparison)                */
/* ------------------------------------------------------------------ */

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return "scrypt$" + salt + "$" + derived.toString("hex");
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const salt = parts[1];
  const expectedHex = parts[2];
  if (!salt || !expectedHex) return false;
  try {
    const expected = Buffer.from(expectedHex, "hex");
    const derived = crypto.scryptSync(String(password), salt, expected.length, { N: 16384, r: 8, p: 1 });
    return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
  } catch {
    return false;
  }
}

function validatePasswordStrength(password) {
  const value = String(password || "");
  if (value.length < 10) {
    return "Password must be at least 10 characters long.";
  }
  if (value.length > 128) {
    return "Password is too long (max 128 characters).";
  }
  if (!/[a-zA-Z]/.test(value) || !/[0-9]/.test(value)) {
    return "Password must include at least one letter and one number.";
  }
  const weak = ["library123", "password123", "admin12345", "1234567890", "qwerty1234"];
  if (weak.indexOf(value.toLowerCase()) !== -1) {
    return "That password is too common. Choose a stronger password.";
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Tokens & random codes                                               */
/* ------------------------------------------------------------------ */

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function constantTimeEqual(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function generateSafeCode(length = 8) {
  let code = "";
  const bytes = crypto.randomBytes(length);
  for (let i = 0; i < length; i += 1) {
    code += CODE_ALPHABET.charAt(bytes[i] % CODE_ALPHABET.length);
  }
  return code;
}

/* ------------------------------------------------------------------ */
/* RFC 6238 TOTP (2FA Authenticator support)                           */
/* ------------------------------------------------------------------ */

function generateTotpSecret(length = 20) {
  const bytes = crypto.randomBytes(length);
  let out = "";
  let bits = 0;
  let value = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function decodeBase32(input) {
  const clean = String(input || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < clean.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function hotp(secretBase32, counter) {
  const key = decodeBase32(secretBase32);
  const buf = Buffer.alloc(8);
  let tmp = BigInt(counter);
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

function verifyTotp(secretBase32, code, windowSteps = 1) {
  const clean = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean) || !secretBase32) return false;
  const currentStep = Math.floor(Date.now() / 1000 / 30);
  for (let delta = -windowSteps; delta <= windowSteps; delta += 1) {
    if (constantTimeEqual(hotp(secretBase32, currentStep + delta), clean)) {
      return true;
    }
  }
  return false;
}

function totpOtpAuthUrl(secret, email, issuer) {
  const label = encodeURIComponent(issuer + ":" + email);
  return (
    "otpauth://totp/" +
    label +
    "?secret=" +
    encodeURIComponent(secret) +
    "&issuer=" +
    encodeURIComponent(issuer) +
    "&algorithm=SHA1&digits=6&period=30"
  );
}

/* ------------------------------------------------------------------ */
/* Rate Limiter & Brute-Force Guard                                    */
/* ------------------------------------------------------------------ */

class RateLimiter {
  constructor() {
    this.buckets = new Map();
  }

  check(key, maxHits, windowMs) {
    const now = Date.now();
    let entry = this.buckets.get(key);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      this.buckets.set(key, entry);
    }
    entry.count += 1;
    if (this.buckets.size > 5000) {
      this.prune(now);
    }
    return {
      allowed: entry.count <= maxHits,
      remaining: Math.max(0, maxHits - entry.count),
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
    };
  }

  reset(key) {
    this.buckets.delete(key);
  }

  prune(now) {
    for (const [key, entry] of this.buckets.entries()) {
      if (now > entry.resetAt) this.buckets.delete(key);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Input & Photo Validation                                            */
/* ------------------------------------------------------------------ */

function cleanText(value, maxLen) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim()
    .slice(0, maxLen);
}

function isValidPhone(value) {
  const text = String(value || "").trim();
  if (!text) return false;
  if (!/^[+()0-9 .-]+$/.test(text)) return false;
  const digits = text.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}

function isValidEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 120;
}

function validatePhotoDataUrl(value) {
  if (!value) return "";
  const str = String(value).trim();
  if (!str) return "";
  if (str.length > 2 * 1024 * 1024) {
    throw Object.assign(new Error("Photo is too large (max 1.5 MB)."), { code: "INVALID_PHOTO", status: 400 });
  }
  const match = /^data:image\/(jpeg|png|webp|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(str);
  if (!match) {
    throw Object.assign(new Error("Unsupported photo format. Use JPG, PNG, WebP, or GIF."), { code: "INVALID_PHOTO", status: 400 });
  }
  const mime = match[1].toLowerCase();
  const raw = Buffer.from(match[2], "base64");
  if (!raw.length || raw.length > 1572864) {
    throw Object.assign(new Error("Photo size exceeds limit."), { code: "INVALID_PHOTO", status: 400 });
  }
  // Verify actual raster magic bytes (prevents polyglot / HTML disguised as image)
  let validMagic = false;
  if (mime === "jpeg" && raw.length >= 3 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff) {
    validMagic = true;
  } else if (
    mime === "png" &&
    raw.length >= 8 &&
    raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47
  ) {
    validMagic = true;
  } else if (
    mime === "gif" &&
    raw.length >= 6 &&
    raw.subarray(0, 3).toString("ascii") === "GIF"
  ) {
    validMagic = true;
  } else if (
    mime === "webp" &&
    raw.length >= 12 &&
    raw.subarray(0, 4).toString("ascii") === "RIFF" &&
    raw.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    validMagic = true;
  }
  if (!validMagic) {
    throw Object.assign(new Error("Invalid image binary header."), { code: "INVALID_PHOTO", status: 400 });
  }
  return str;
}

module.exports = {
  hashPassword,
  verifyPassword,
  validatePasswordStrength,
  randomToken,
  sha256Hex,
  constantTimeEqual,
  generateSafeCode,
  generateTotpSecret,
  verifyTotp,
  totpOtpAuthUrl,
  RateLimiter,
  cleanText,
  isValidPhone,
  isValidEmail,
  validatePhotoDataUrl
};
