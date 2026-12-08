# Setup Guide — Lost & Found Station

This guide is written for someone who has never built a website. Follow the
sections in order. You can stop after **Part 1** if you only need the offline
demo for your presentation. **Part 2** puts it online. **Part 3** connects the
shared library database so every phone sees the same items.

---

## Part 1 — Open the app offline (2 minutes)

1. Open the folder `lost-found-station`.
2. Double-click **`index.html`**.
3. The website opens in your browser. No internet is needed.
4. Click **Library desk** in the top-right corner.
5. Enter the demo staff passcode:

   ```
   library123
   ```

6. You are now in the staff dashboard.

### What works offline

- Report a found item and get a reference number (LF-001, LF-002, …).
- Browse and search the public board.
- Staff receive items, review claims, approve them, and mark items returned.
- Students can submit a claim and track it with a claim code.
- Print an item tag.
- Add, edit, archive, and export items as CSV.
- Reset the sample data at any time.

Everything is saved in **this browser only**. If you open the site on another
phone or laptop, it has its own separate copy. That is fine for a demo. For a
real shared system, complete Part 3.

> To reset the demo: Library desk → **Reset demo data**.

---

## Part 2 — Put it online for free (10 minutes)

Netlify can host this site for free. You do not need to change any code.

1. Go to **https://app.netlify.com/drop** in your browser.
2. Sign in or create a free Netlify account when asked.
3. Drag the whole **`lost-found-station` folder** onto the page.
   - Do not drag only `index.html`; drag the folder.
4. Wait for the upload to finish. Netlify gives you a link like
   `https://something-random.netlify.app`.
5. Open the link. The site should look exactly like the offline version.
6. Optional: in Netlify, open **Site configuration → Change site name** to get
   a cleaner link such as `https://campus-lost-found.netlify.app`.

### Updating the site later

After you change any file (for example `config.js`):

1. Open **https://app.netlify.com/drop** again.
2. Drag the `lost-found-station` folder onto the page again.
3. Choose **Replace site** / deploy to the same site when asked.

### Other free options

The folder is a plain static website, so it also works on:

- **Cloudflare Pages** (free)
- **Vercel** (free)
- **GitHub Pages** (free)

Any host that can serve static files will work. There is no build step.

---

## Part 3 — Connect the shared library database (20 minutes)

This makes the website truly shared: an item reported on one phone appears on
every phone. It uses **Supabase**, a free hosted database with staff login.

### 3.1 Create the Supabase project

1. Go to **https://supabase.com** and create a free account.
2. Click **New project**.
3. Choose your organisation (the default one is fine).
4. Enter a project name, for example `campus-lost-found`.
5. Create a **database password** and save it somewhere safe. You will rarely
   need it, but do not lose it.
6. Choose the region closest to you (for India, **Mumbai** or **Singapore**).
7. Click **Create new project** and wait 1–2 minutes for it to finish setting up.

### 3.2 Create the tables

1. In the Supabase sidebar, open **SQL Editor**.
2. Click **New query**.
3. Open the file `supabase/schema.sql` from this folder.
4. Copy **everything** in that file.
5. Paste it into the SQL Editor.
6. Click **Run** (or press Ctrl+Enter).
7. You should see **Success. No rows returned**. That is correct.

This creates the item table, claim table, safe public view, staff functions,
and security rules.

### 3.3 Create the library staff login

Students never need accounts. Only library staff sign in.

**First, turn off public sign-ups.** This is important:

1. In the Supabase sidebar, open **Authentication**.
2. Open **Sign In / Providers** (in some versions: **Providers**) → **Email**.
3. Turn **off** **Allow new users to sign up**. If you also see **Allow
   anonymous sign-ins**, turn that off too.
4. Save the setting.

With sign-ups disabled, only accounts you create yourself can sign in. If you
leave sign-ups on, anyone who finds your website could create an account and be
treated as library staff.

**Now create the staff account:**

1. In the Supabase sidebar, open **Authentication → Users**.
2. Click **Add user → Create new user**.
3. Enter the staff email and a strong password.
4. Turn on **Auto Confirm User** (so no confirmation email is needed).
5. Click **Create user**.
6. Repeat for each library staff member who needs access.

> Use a real email you can access, or any email you control. The account is
> only used to sign in to the library desk.

### 3.4 Copy the project keys

1. In Supabase, open **Project Settings** (the gear icon).
2. Open **API** (sometimes called **Data API**).
3. Copy the **Project URL**.
4. Copy the **anon public** key.
   - Do **not** copy the `service_role` key. Never put that key in a website.

### 3.5 Paste the keys into `config.js`

Open `config.js` with Notepad or any text editor. It looks like this:

```js
window.LFS_CONFIG = {
  SUPABASE_URL: "",
  SUPABASE_ANON_KEY: "",
  ...
};
```

Paste your values inside the quotes:

```js
window.LFS_CONFIG = {
  SUPABASE_URL: "https://your-project.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOi...",
  ...
};
```

Save the file. Then:

- For the offline copy: double-click `index.html` again and refresh.
- For the online copy: upload the folder to Netlify again.

### 3.6 Check that live mode is working

1. Open the site.
2. Scroll to the footer. The small status pill should say
   **“Live · Shared library database”**.
3. Click **Library desk**.
4. Sign in with the staff email and password you created in Supabase.
5. Log one test item and open the site on another phone. It should appear after
   a refresh.

If the pill says **“Demo data · Saved in this browser”**, see
**Troubleshooting** below.

> **Before presentation day:** free Supabase projects pause after a long period
> of inactivity. Open your Supabase dashboard a day before and check that the
> project is active. If it was paused, click **Restore** / **Resume** and wait a
> minute. Then refresh the website.

### 3.7 Security notes (important)

- The **anon public key** is designed to be visible in a website. It is safe as
  long as the database rules from `schema.sql` are installed.
- The **service_role key** bypasses all security. Never put it in `config.js`,
  never send it to anyone, and never commit it to a public repository.
- Students can only report items, submit claims, and look up a claim by its
  random code. They cannot read staff notes, finder phone numbers, other
  claims, or the private item table directly.
- **Keep public sign-ups disabled** in Supabase. The database treats any
  signed-in account as staff. Only create accounts for library staff, and
  delete accounts for people who leave the library team.
- Keep the number of staff accounts small. Delete accounts for people who
  leave the library team.

---

## Customising the app

Open `config.js`:

| Setting | What it does |
|---|---|
| `LIBRARY_NAME` | Changes “Central Library” everywhere |
| `COLLEGE_NAME` | Optional college name (currently unused, safe to fill) |
| `COLLECTION_POINT` | Optional collection point label |
| `DEMO_STAFF_PASSCODE` | Passcode for offline demo mode only |
| `FORCE_DEMO` | Set `true` to always use demo data, even with keys |

### Change the library name

```js
LIBRARY_NAME: "Central Library",
```

Change it to your library's actual name, for example
`"NMIET Central Library"`. Save and refresh.

### Change the demo passcode

```js
DEMO_STAFF_PASSCODE: "library123",
```

Use something only your team knows. This passcode works only in offline demo
mode. It is not real security, because anyone who opens the website files can
read it. Live mode uses real Supabase staff accounts instead.

### Change categories or locations

Open `js/data.js`. The `CATEGORIES` and `LOCATIONS` lists are near the top. Keep
the same format when adding or removing entries. If you change categories in
live mode, also update the category check constraint in the database (ask for
help with that step, or keep the default list).

---

## Troubleshooting

### The site shows demo mode even though I added keys

Check these in order:

1. **Did you save `config.js`?** Open it and confirm the keys are inside quotes.
2. **Did you run `schema.sql`?** Open Supabase → SQL Editor and run it again.
   It is safe on a new project.
3. **Is the URL exactly right?** It should look like
   `https://abcdefgh.supabase.co` with no trailing slash and no `/rest/v1`.
4. **Is the anon key complete?** It is a long string. Copy it again.
5. **Are you offline?** The app deliberately falls back to demo mode when there
   is no internet.
6. **Hard refresh** the page (Ctrl+F5) after changing `config.js`.

The browser console (F12 → Console) shows a line like:

```
[Lost & Found] Mode: demo (no-config)
```

The reason in brackets tells you what is wrong:

| Reason | Meaning |
|---|---|
| `no-config` | Keys are empty in `config.js` |
| `unreachable` | Browser could not reach Supabase |
| `database-not-ready` | Keys work, but tables/view are missing — run `schema.sql` |
| `offline` | Browser reports no internet |
| `forced` | `FORCE_DEMO` is `true` |

### Staff login says “Invalid login credentials”

- Live mode: use the exact email and password created in
  **Supabase → Authentication → Users**. Check for extra spaces.
- Demo mode: the passcode is `library123` unless you changed it in `config.js`.

### “Please sign in again as library staff”

Your Supabase session expired or the account was removed. Sign out and sign in
again. If it keeps happening, check the user still exists in Supabase.

### A reported item does not appear on the public board

This is intentional. New reports have the status **Awaiting drop-off**. They
appear only after staff click **Receive** in the library desk. This prevents
fake or unverified reports from becoming public.

### The live board is empty

A new Supabase project has no items. Report one item and receive it, or use the
offline demo. Demo sample data is never copied into the live database.

### I forgot the claim code

There is no public “find my claim” search, by design. Visit the library desk
with proof of ownership. Staff can see the claim in the dashboard.

### The page looks outdated after an update

Hard refresh: **Ctrl+F5** on Windows, **Cmd+Shift+R** on Mac. On phones, close
the tab and reopen it.

### I need to clear all offline demo data

Library desk → **Reset demo data**. If you cannot sign in, clear the site data
for that page in your browser settings, or open the site in a private window.

---

## Part 4 — Production deployment (free, online)

This puts the site on the internet so every phone on campus can use it. Netlify
is free and gives you HTTPS (needed for the camera “Take photo” feature).

### 4.1 Deploy to Netlify (10 minutes)

1. Go to **https://app.netlify.com/drop** in your browser.
2. Sign in or create a free account.
3. Drag the whole **`lost-found-station` folder** onto the page.
   - Do not drag only `index.html`; drag the folder.
4. Wait for upload. Netlify gives you a link like
   `https://something-random.netlify.app`.
5. Open the link. It should look exactly like the offline version.
6. Optional: in Netlify, go to **Site configuration → Change site name** to get
   a cleaner link such as `https://campus-lost-found.netlify.app`.

### 4.2 Connect the live database (optional but recommended)

Without this, every phone sees its own separate copy. With Supabase, everyone
sees the same items.

1. Follow **Part 3** of this guide to create the Supabase project and run
   `supabase/schema.sql` — **the schema now includes a `photo` column**.
2. Create a staff user in **Supabase → Authentication → Users**.
3. Turn **off** public sign-ups (Authentication → Providers → Email).
4. Copy the Project URL and anon public key into `config.js`.
5. Upload the folder to Netlify again (drag and drop).
6. The footer should now show **“Live · Shared library database”**.

### 4.3 Security checklist (read before going live)

- [ ] **Never** put the Supabase `service_role` key in `config.js` or any public file.
- [ ] **Turn off** public sign-ups in Supabase. Only staff accounts you create can sign in.
- [ ] **Change** `DEMO_STAFF_PASSCODE` in `config.js` to something only your team knows.
- [ ] **Keep** the number of staff accounts small. Delete accounts for people who leave.
- [ ] **Test** offline mode by disconnecting Wi-Fi — the app should still work.
- [ ] **Test** the camera feature on a phone — it requires HTTPS (Netlify provides this).
- [ ] **Hard refresh** (Ctrl+F5) after any update so users get the latest files.

### 4.4 Updating the site later

After you change any file (for example `config.js`):

1. Go to **https://app.netlify.com/drop** again.
2. Drag the `lost-found-station` folder onto the page.
3. Choose **Replace site** / deploy to the same site when asked.

---

## File guide

```
lost-found-station/
├── index.html              The whole website structure and text
├── styles.css              Colours, layout, responsive design, print styles
├── config.js               Your keys, library name, demo passcode
├── js/
│   ├── data.js             Categories, statuses, demo data, small helpers
│   ├── store.js            Demo storage + Supabase connection
│   └── app.js              All app behaviour (routing, forms, dashboard)
├── assets/
│   ├── fonts/              Local fonts so the site works offline
│   ├── vendor/supabase.js  Local Supabase library
│   └── favicon.svg         Browser tab icon
├── supabase/
│   └── schema.sql          Database setup — paste into Supabase SQL Editor
├── SETUP.md                This guide
├── PRESENTATION.md         Slide-by-slide script and demo walkthrough
└── README.md               Short project overview
```

---

## Recommended presentation setup

1. The night before: open the site, sign in to the library desk, and run one
   full test (report → receive → claim → approve → collect).
2. Reset the demo data so the presentation starts clean.
3. Keep a second browser tab open on the **Library desk** login page.
4. If the venue internet is unreliable, the site automatically falls back to
   the offline demo. Test this by disconnecting Wi-Fi and refreshing once.
5. Print one blank tag or keep the print preview ready to show the physical
   handover idea.

See `PRESENTATION.md` for the exact speaking script and click sequence.
