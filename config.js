/*
  Lost & Found Station — public configuration
  -------------------------------------------
  When started via `npm start` or `node server.js`, the website connects
  automatically to the live Campus Server (SQLite + hardened staff auth).

  For static-only hosting with Supabase, follow SETUP.md and fill in
  SUPABASE_URL and SUPABASE_ANON_KEY below.
*/
window.LFS_CONFIG = {
  // Optional: fill in only if hosting statically on Netlify/Vercel with Supabase.
  SUPABASE_URL: "",
  SUPABASE_ANON_KEY: "",

  // Set to true only to force local offline preview mode.
  FORCE_DEMO: false,

  // Names shown around the app.
  LIBRARY_NAME: "Central Library",
  COLLEGE_NAME: "",

  // Where students should collect items from.
  COLLECTION_POINT: "Central Library desk"
};
