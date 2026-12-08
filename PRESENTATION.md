# Presentation Guide — Lost & Found Station

A ready-to-use script for the DTI project presentation. It follows the same
story as the original slide deck: physical prototype → feedback → library-based
digital system.

- **Class:** Design Thinking & Innovation · Class D
- **Team:** Trivikram, Vaibhav, Vedant D, Vedant B, Vedant P, Samarth, Yash,
  Ujjwal, Yash K, Yogen, Tejas
- **Suggested time:** 8–10 minutes, including a live demo
- **Demo passcode:** `library123` (offline mode)
- **Live staff login:** the staff email and password created in Supabase Authentication

---

## Before you present — 5-minute checklist

1. Open `index.html` or your deployed link.
2. Check the footer status pill:
   - **Demo data** = offline demo. Fine for the presentation.
   - **Live database** = shared Supabase data. Even better.
3. Sign in to **Library desk** once to confirm the passcode/account works.
4. Click **Reset demo data** so the sample items and claims are clean.
5. Sign out, then open the home page.
6. Keep a second tab on the **Library desk** page.
7. If you plan to show the printed tag, open the report success screen once
   and check that **Print tag** opens the print preview.
8. If the venue internet fails, refresh once. The app falls back to demo mode
   automatically. Nothing else needs to be done.

> Important: the demo is saved in the browser. If you reset it, it stays reset.
> If you add items during practice, reset again before presenting.

---

## Slide-by-slide script

### Slide 1 — Title (0:00–0:35)

**On screen:** Lost & Found Station — A campus lost and found system.
Class D · 11 members.

**Say:**

> “Good morning. We are presenting Lost & Found Station. Our project started as
> a physical lost-and-found box and became a working website that uses the
> library as the handover point. I’ll show you the problem, what we learned from
> our first prototype, and then demonstrate the actual system.”

---

### Slide 2 — The problem (0:35–1:35)

**On screen:** What gets misplaced · what happens next · where it breaks down.

**Say:**

> “Students lose small but important things every day: ID cards, water bottles,
> calculators, umbrellas, lab coats, earphones, and stationery. The item is often
> found quickly. The difficult part is reconnecting it with its owner.
>
> Today the search happens through friends, class groups, corridors, and
> different offices. Messages get buried. Finders do not know where to hand
> items in. There is no consistent record of what was found, where it is, or
> who has already asked about it.
>
> Our core problem statement is simple: there is no single, trusted, central
> place to report, store, and reclaim found items.”

---

### Slide 3 — Why it matters (1:35–2:20)

**On screen:** Item lost → search → ask around → no update. Impact on students
and finders.

**Say:**

> “The inconvenience is only part of the cost. Students waste time, feel
> stressed, miss class time, and sometimes pay to replace something they
> already own. Finders also hesitate, because they do not know where to hand
> in an item or how to contact the owner.
>
> This is a small everyday problem, but it repeats constantly across the campus.”

---

### Slide 4 — The first prototype (2:20–3:20)

**On screen:** Physical station with four steps: Deposit, Log, Display, Return.
Indicative budget ₹1,000–1,500.

**Say:**

> “Our first version was deliberately low-tech. We designed a physical station:
> a box or small cabinet, numbered tags, a paper register, and a display board.
>
> The process had four steps. The finder deposits the item. Staff log it with a
> numbered tag. A safe description goes on the display board. The owner
> describes the item and collects it after verification.
>
> The whole prototype could be built for about one thousand to fifteen hundred
> rupees, mostly by reusing materials. The design principle was: reuse first,
> and spend only on secure storage and clear labels.”

---

### Slide 5 — What we learned (3:20–4:20)

**On screen:** “The physical station had one weak point: monitoring.” Before →
After.

**Say:**

> “We tested the idea and received useful feedback. The physical idea was good,
> but it had one weak point: it needed someone to monitor it all the time.
> Someone has to receive items, write the register, update the board, and check
> claims every day.
>
> That is when the question changed. Instead of asking students to come to a new
> station, what if they could interact with a website?
>
> This is the Design Thinking iteration. We did not throw away the prototype. We
> kept its four steps and moved the record online. The library desk already has
> staff and is already known by everyone, so it becomes the handover point. No
> new station and no extra monitoring.”

---

### Slide 6 — The solution (4:20–5:10)

**On screen:** The website home page (“The library becomes the handover point” section).

**Say:**

> “The final system has five steps: report, drop off, verify, claim, and collect.
>
> A finder reports the item online and gets a reference number such as LF-024.
> They hand the item to the library desk with that number. Library staff confirm
> receipt, and only then does a safe description appear on the public board.
>
> The owner submits a claim with details only they would know. Staff verify the
> proof and approve the claim. The owner collects the item from the library with
> their claim code.
>
> Students do not need an account. There is no app to install. It works on any
> phone. Personal details never appear on the public board.”

---

### Slide 7 — Live demonstration (5:10–7:30)

**On screen:** The actual website. Follow **Demo A** below for the shortest
reliable demo, or **Demo B** for the full journey.

#### Demo A — claim lifecycle using sample data (about 90 seconds)

Use this if time is short or typing is risky.

1. Open **Found items**.
2. Point out the filters: search, category chips, location, status.
3. Search **`LF-003`** or open the navy blue umbrella card.
   - Say: “This item is already under review, so a second claim is blocked.”
4. Open **Library desk** in the second tab. Passcode `library123`.
5. Open **Claims**. The pending claim **K7P2QX** is visible with the claimant’s
   proof.
6. Click **Approve claim** → confirm.
7. Switch to **Track a claim**, enter **`K7P2QX`**.
   - The timeline shows **Ready to collect**.
8. Back to **Library desk → Claims → Approved → Mark collected**.
9. Track **`K7P2QX`** again. It shows **Collected**.

**Say while clicking:**

> “Notice that the public board never showed the claimant’s phone number or
> proof. Only staff can see those. The claim code is the student’s receipt.”

#### Demo B — full journey from a new report (about 2–3 minutes)

Use this if you want to show the whole system live.

1. Click **Report a found item**.
2. Fill the form with a safe example:
   - Category: **Other item**
   - Date found: today
   - Item name: **Blue water bottle with a white sticker**
   - Description: **Blue steel bottle, white sticker near the base, small dent
     on the lid.**
   - Found at: **Canteen**
   - Finder name/contact: optional; leave blank or use a demo name
   - Tick the handover confirmation
3. Submit. Point out the reference number, for example **LF-011**.
4. Optional: click **Print tag** and show the printable tag.
5. Open **Library desk → Overview**. The new item is under **Awaiting
   drop-off**.
6. Click **Receive**. Say: “Only now does it become public.”
7. Open **Found items**, search **LF-011**, open the card.
8. Submit a claim:
   - Name: **Demo Student**
   - Contact: **+91 90000 00099**
   - Proof: **White sticker near the base and a dent on the lid.**
9. Submit. A random claim code appears, for example **`Q4M8TX`**. Copy it or
   keep the screen visible.
10. Click **Track this claim**. It shows **Under review**.
11. Library desk → **Claims** → **Approve claim**.
12. Track the code again. It shows **Ready to collect**.
13. Library desk → **Claims → Approved → Mark collected**.
14. Track the code again. It shows **Collected**.

**Say after the demo:**

> “That is the complete chain: finder, library, owner. Every step is recorded,
> and the public board never exposes private information.”

**If something goes wrong:**

- Wrong passcode: it is `library123` in demo mode.
- Claim code lost: use the seeded claim **K7P2QX** and Demo A.
- Data looks messy: sign in and click **Reset demo data**.
- Internet drops: the app automatically uses demo data. Continue the demo.
- Page looks stale: press **Ctrl+F5**.

---

### Slide 8 — Testing and success criteria (7:30–8:20)

**On screen:** Three tests and metrics.

**Say:**

> “We test the system with small, practical checks.
>
> First, findability. With eight to ten sample items, can staff find the right
> record quickly?
>
> Second, the claim process. Can a participant prove ownership without seeing
> private information?
>
> Third, usability. Do students understand where to report an item and how to
> collect it?
>
> We measure time taken to log or retrieve an item, whether the correct owner
> receives the correct item, and what confused users.
>
> Our success criteria are a clear deposit process, a complete record, secure
> storage, and a verified return during the demonstration.”

---

### Slide 9 — Privacy and responsible implementation (8:20–9:00)

**On screen:** Privacy · Security · Ownership checks.

**Say:**

> “Trust is part of the design, not an afterthought.
>
> Privacy: the public board shows a reference number and a general description.
> It never shows names, phone numbers, ID numbers, or claim proofs.
>
> Security: items are kept at a supervised library desk. ID cards and valuables
> stay with authorized staff, not in an open box.
>
> Ownership checks: claimants must describe distinguishing details. Staff
> compare the proof with the item before approving. A claim code alone is not
> enough; the library makes the final handover decision.
>
> In live mode, staff accounts are protected by Supabase authentication. The
> public website uses a restricted key and database rules, so students cannot
> read private records directly.”

---

### Slide 10 — Conclusion and next steps (9:00–9:45)

**On screen:** Team and conclusion card.

**Say:**

> “Our goal was simple: help more belongings find their way home with less
> searching, less confusion, and one trusted place to hand things in.
>
> The next steps are to ask the library for permission, run a one-week pilot,
> and review the results. We would track deposits, returns, unclaimed items, and
> feedback from staff and students.
>
> This project taught us that a small system can solve a real campus problem
> when it is designed around people and places that already exist.
>
> Thank you. We are happy to answer questions.”

---

## Questions teachers may ask — short answers

**“Is this a real working app or just a design?”**
> It is real. You can report an item, receive it at the desk, claim it, approve
> the claim, and track it. It works offline and can connect to a shared online
> database.

**“Why not give every student an account?”**
> Accounts add friction and create more personal data to protect. Students only
> need two things: a reference number to report and a random claim code to
> track. Staff need accounts because they manage private information.

**“How do you stop someone from claiming an item that is not theirs?”**
> The public board hides identifying details. Claimants must write something
> only the owner would know. Staff compare that proof with the item and can
> reject the claim. The claim code is checked at handover.

**“What happens to ID cards and valuables?”**
> They are kept with library staff, not displayed openly. The public description
> omits ID numbers and personal details. The owner collects them after
> verification.

**“What if the internet is down?”**
> The site opens in offline demo mode and keeps working on that device. For real
> operations, the library can keep a paper backup register. The online database
> is only needed for sharing between devices.

**“How much does it cost?”**
> The software uses free tools. The physical prototype was designed for about
> ₹1,000–1,500. In the digital version, the main cost is optional printed tags
> and staff time at an existing desk.

**“Is student data safe online?”**
> The public board is a restricted view with only safe fields. Private item
> fields and claims are readable only by signed-in staff. The website uses the
> public anon key, not the service-role key. Database rules enforce this.

**“What are the limitations?”**
> No email or SMS notifications, and claims are reviewed manually. Those are
> deliberate choices for a first pilot. Notifications are a possible next step
> if the library needs them.

**“How is this different from a WhatsApp group?”**
> A group is not searchable, has no status, no record of who received an item,
> no privacy controls, and no verified handover. This system gives every item a
> reference and every claim a status.

**“What did each team member do?”**
> Adapt this to your team: research and problem definition, prototype and
> budget, visual design, website build, database setup, testing, and
> presentation. Keep it honest and brief.

---

## 30-second version (if you are cut short)

> “Students lose items and have no central place to recover them. Our first
> prototype was a physical lost-and-found station, but it needed constant
> monitoring. We redesigned it as a website that uses the existing library desk
> as the handover point. Finders report an item and get a reference number.
> Staff receive it and publish a safe description. Owners claim it with private
> proof, staff verify, and the owner collects it with a claim code. Students do
> not need accounts. The system works offline and can be shared online.”

---

## What to show in the app (quick map)

| To show | Where to click |
|---|---|
| The story and design thinking | **Home page** (Design Thinking story + handover point) |
| Public board and filters | **Found items** |
| Reporting and reference number | **Report an item** |
| Printable physical tag | Report success → **Print tag** |
| Claim submission | Open an available item → **Is this yours?** |
| Claim tracking | **Track a claim** |
| Staff login | **Library desk** |
| Receive, approve, collect | Library desk → Overview / Items / Claims |
| Export records | Library desk → Items → **Export CSV** |
| Demo reset | Library desk → **Reset demo data** |

Good luck with the presentation.
