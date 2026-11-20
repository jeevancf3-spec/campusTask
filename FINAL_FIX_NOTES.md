# CampusTask final fixes

## Included changes

- Added two post types using the existing single-account system:
  - `provider`: user offers a service and a price.
  - `requester`: user asks for help, adds a budget, a deadline, and a required incomplete-work description.
- Explore filters reverse-match the two post types:
  - `I Want to Make Money` shows requester posts.
  - `I Want to Complete My Notes / Assignment` shows provider posts.
  - `All` shows both.
- Added custom category support for `Other`; the entered category is saved and displayed as its real text.
- Added same-college + same-place, same-college, same-place, then other-post ranking. This is ranking, not hiding.
- Kept minimum and maximum budget controls inside the Filter Work panel and retained server-side filtering.
- Removed profile-photo avatars from public work cards and work detail owner lines. Profile photos remain available in Profile and Messages identity areas. Work attachments remain separate.
- Updated Messages to use a two-panel desktop layout, independent inbox/chat scrolling, a mobile inbox-to-chat view, dark received bubbles, dark-green sent bubbles, and stronger neutral borders.
- Added service-request acceptance and provider delivery submission/review handling while retaining the existing requester-post proposal flow.
- Existing posts without a `postType` are treated as `requester` posts for backward compatibility.

## Important

- `data/db.json` is the original database file from the supplied project archive and was not replaced with test records.
- `.env` is not included. Copy your own `.env` into this folder before using Supabase or Google sign-in.
- Do not replace your current cloud database with a test database.

## Run

1. Extract the ZIP.
2. Copy your existing `.env` into the extracted `CampusTask` folder.
3. If your current local database has newer records than the included `data/db.json`, back up the included file and copy your newer database into `data/db.json` before starting.
4. Open the `CampusTask` folder in VS Code.
5. Run `npm install` once, then `npm start`.

## Checks performed

- `node --check server.js`
- `node --check public/app.js`
- Local server start and homepage/API HTTP checks.
- Created provider and requester posts with custom `Other` categories.
- Verified reverse Explore API filters and min/max budget filtering.
- Tested a service request, provider acceptance, provider delivery submission, and requester approval.
- Browser-based visual testing across real phone/laptop viewports was not performed in this environment.

## Profile setup flow correction (2026-11-19)
- First-time email registration and first-time Google sign-in now route to `/profile-setup` instead of the home page or dashboard.
- Incomplete profiles are redirected to the setup page whenever they attempt to open another page.
- Setup is a two-step form: name and place (with optional district/state), followed by college and course details (with optional department, semester, skills, and bio).
- The profile is marked complete only after the required name, place, college, and course are saved. The dashboard opens after successful save; later logins skip setup.
- Existing users with a complete name, place, college, and course are not forced through setup.

## 2026-11-19 update
- Chat messages now include a dedicated camera capture button using the device camera input (`capture="environment"`). Captured photos are attached to the same message upload field as gallery files.
- Chat attachment selection supports both gallery/file picker and camera capture, with the existing 8 MB upload limit.
- Image attachments are detected by MIME type as well as filename extension and rendered inline in the chat; image preview uses contain sizing so the full photo is visible.
- First-time profile completion now requires only name, college, and place. Course/degree is optional. The profile gate still redirects incomplete users to Profile Setup and sends them to the dashboard only after the required fields are saved.
- Existing profile and message features were retained.
