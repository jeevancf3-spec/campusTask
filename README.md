# CampusTask — Student Services Marketplace

A responsive student marketplace starter inspired by the supplied blue-and-white design reference. It includes a working Express backend, persistent local JSON database, account registration/login, college-aware job feed, search/filtering, proposals, job selection, private job messaging, delivery review, reviews, notifications, reports, admin tools, and a clearly labelled **demo-only** payment record flow.

## Requirements

- Node.js 18 or newer
- npm
- VS Code (or another code editor)

## Run on Windows (two-account testing mode)

1. Extract the `CampusTask` folder and open it in VS Code.
2. Copy `.env.example` and rename the copy to `.env` (keep `.env` private; it is ignored by Git).
3. Open `.env` and replace both `SET_YOUR_OWN_PASSWORD_HERE` values with your own different passwords of at least 8 characters. Keep the account emails as `hello@example.com` and `testing@example.com` if you want those exact test logins. **Do not leave the example passwords unchanged.**
4. Open **Terminal → New Terminal** and run:

   ```bash
   npm install
   npm start
   ```

5. Open `http://localhost:3000`.
6. Log in using `hello@example.com` and the first password, or `testing@example.com` and the second password. Both test accounts can publish work requests. To test two sessions at once, use a normal browser window for one account and an Incognito window for the other.

Public registration is enabled by default so students can create their own accounts. Set `ALLOW_PUBLIC_SIGNUP=false` in `.env` only if you want to disable new registrations. The home page is a clean marketplace-style landing page and no longer lists recent posts directly on the home page; work listings remain under **Explore work**.

The current `data/db.json` has been reset to an empty database for this testing build. The two accounts are created automatically at startup from `.env`. Data created while testing is saved in `data/db.json`; uploaded files are saved in `uploads/`. Back up both folders if you want to keep test posts and attachments.

## Create an administrator account

For a local development setup, set environment variables before starting the server. Example in PowerShell:

```powershell
$env:ADMIN_EMAIL="admin@example.com"
$env:ADMIN_PASSWORD="Choose-A-Strong-Password-123!"
$env:SESSION_SECRET="replace-with-a-long-random-secret"
npm start
```

The admin user is created only if that email is not already registered. Open the account menu after signing in and choose **Admin dashboard**.

For ordinary local use, you do not need an admin account.

## Included features

- Responsive layout for desktop, tablet, and mobile.
- Student registration and login, password hashing, logout, and password-reset token workflow.
- Student profile with college, location, course, semester, and skills.
- College-aware work feed and job recommendations.
- Job posting with budget, deadline, category, skills, and attachments.
- Search and filters for keyword, college, location, category, and budget.
- Student proposals, price suggestions, and freelancer selection.
- Advance percentage and commission estimates.
- Job-linked private messages after freelancer selection.
- Work submission, revision request, and client approval.
- Reviews for completed jobs.
- Notifications and user reports.
- Earnings / transaction history.
- Admin user management and commission configuration.

## Important payment limitation

The `Record demo advance` button records a **simulated local test entry only**. It does not charge a card, accept UPI, hold funds, pay a freelancer, or transfer money. Real payments require Razorpay (or another approved provider) credentials, server-side signature/webhook verification, and a compliant marketplace settlement design. Do not treat demo payment records as real funds.

## Database note

To keep the project easy to run on a student's Windows computer, this version uses a local JSON document store at `data/db.json`, not PostgreSQL. It is persistent and useful for local prototyping, but it is **not appropriate for a public production service or concurrent high-volume users**. For production, migrate the models to PostgreSQL with Prisma or another robust database, use a production session store, configure HTTPS, add email verification and email-based password reset, secure private file storage, backups, and monitoring.

## Password reset in local development

The endpoint intentionally does not reveal whether an email exists. Since no email provider is configured, a reset token is stored in `data/db.json` as `devResetToken` for local testing. This is a development-only convenience. Remove it and deliver a single-use, time-limited token by verified email before production.

## File uploads

Maximum 5 files per upload and 8 MB per file. Supported types include PDF, DOC/DOCX, TXT, PNG, JPG/JPEG, and WEBP. The current starter uses local disk storage and should be upgraded to private object storage with authorization checks before public deployment.

## Academic integrity

The platform is intended for permitted academic support such as tutoring, note preparation, editing, formatting, presentations, and documentation. Users should follow their institution's academic integrity rules and must not use the service for plagiarism or prohibited assessment completion.

## Troubleshooting

- **`npm` is not recognized:** Install Node.js LTS, close and reopen VS Code, and check `node -v` and `npm -v`.
- **Port 3000 is busy:** In PowerShell run `$env:PORT=3001` before `npm start`, then open `http://localhost:3001`.
- **Want to reset local demo data:** Stop the server, back up and remove `data/db.json`, then start again. A fresh database will be created.
- **Uploaded files missing:** Keep the `uploads` folder beside `server.js`; don't delete it if you need existing attachments.

## Project structure

```text
CampusTask/
├── server.js
├── package.json
├── README.md
├── .env.example
├── data/
│   └── db.json            # created on first run; persistent local database
├── uploads/               # uploaded attachments
└── public/
    ├── index.html
    ├── styles.css
    └── app.js
```


## Focus of this version

CampusTask is focused on three core student services: **Assignment Writing**, **Notes Preparation**, and **Record Writing**. Student work requests are intentionally visible in the public marketplace so other students can submit proposals. Each account's profile and dashboard are private to that login. Open work requests appear in Explore work for other users, while the owner's own posts are kept out of their Explore feed. Applicants can send proposals; only the owner sees proposal details. Private messages become available only after the owner accepts a proposal, and only the owner and selected student can read or send those messages. When testing two accounts at once, use a separate browser or an Incognito window for the second account; one browser profile normally has one active login session at a time.

The home page prioritizes work from the signed-in student's college/location. Stronger text contrast and clearer borders have also been applied for readability on desktop and mobile.


## Recent Messages and Profile improvements
- Messages uses a fixed-height two-pane workspace: incoming proposals with Accept/Decline controls and searchable conversations stay in the left inbox; the selected private chat stays on the right. The inbox and chat scroll independently, not the whole page.
- Profile editing supports taking a photo on compatible devices, choosing an image, previewing it, replacing it, and deleting it. JPG, PNG, and WEBP up to 5 MB are accepted.
- When Supabase is configured, profile images are stored in the existing private `campustask-files` Storage bucket and served through a server-side route. Without Supabase credentials, local development stores them under `uploads/`.
- Copy `.env.example` to `.env` and enter your own Supabase project URL, publishable key, and service-role key. Never commit `.env` or share the service-role key.
- After extracting this ZIP, run `npm install` and then `npm start`.

## Final responsive layout update

This handoff build includes a responsive Explore search/filter layout, a 3-column desktop work-card grid (2 columns on smaller screens and 1 column on phones), a working mobile navigation toggle, and a viewport-fitted two-pane Messages workspace with independent inbox/chat scrolling. The Messages palette uses sage and dark green with charcoal received bubbles. Work cards use initials rather than the profile image; profile images remain available in profile/account and message identity areas.

## AI handoff

Read `AI_HANDOFF_PROMPT.txt` before making the next feature changes. The supplied source currently uses the existing single work-request flow. The two-way provider/requester post system must be implemented end-to-end by the next coding agent if it is not already present; do not assume that the two post types are already implemented just because the UI layout has been updated.

## Near-instant private messaging

Private chat updates use authenticated Server-Sent Events (SSE) from the CampusTask Express server. When a participant sends, edits, or deletes a message, the server sends a small event to the other participant's connected browser. The browser then reloads message content through the existing authenticated `/api/messages` endpoint, so message text and attachments are not exposed in the event stream. The same event also updates a chat when a proposal is accepted and the private conversation opens.

**No Supabase SQL change or Realtime publication change is required for this SSE implementation.** The existing database save path remains responsible for message persistence. Keep one running CampusTask web-server instance for this in-memory SSE connection registry; if the app is later scaled to multiple server instances, add a shared pub/sub service or migrate message events to Supabase Realtime before scaling horizontally. Browsers automatically reconnect after a temporary connection loss, and opening Messages always fetches the latest saved messages.

To test: sign in as two different participants in separate browser profiles, open the same accepted conversation in both, send a message from one side, and confirm it appears on the other side without refreshing. Also test edit/delete and accepting a proposal.
