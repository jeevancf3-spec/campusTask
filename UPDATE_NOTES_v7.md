# CampusTask update v7

This update keeps the existing CampusTask pages, colours, workflows and desktop layout intact while adding the requested responsive and proposal/message improvements.

## Changes
- Added a configurable proposal limit (1–100, default 6) to the create-post form.
- Automatically closes a post from public Explore listings when its proposal limit is reached. Existing proposal records and proposal notices are retained for the owner and applicants; owners can still review and accept an existing pending proposal.
- Added live message/proposal change events for both participants using the existing authenticated Server-Sent Events channel.
- Kept the chat compose draft while refreshing the conversation after live updates.
- Added a compact mobile filter control that expands the existing filter panel.
- Added a mobile bottom navigation bar and full-width responsive app layout.
- Refined work-card columns and constrained avatar dimensions to prevent oversized profile photos.

## Validation
- `node --check server.js`
- `node --check public/app.js`
- Local API smoke test: a post configured for 2 proposals accepted exactly 2 proposals, closed to further applications, and retained both proposal messages.

## Run
Use Node.js 18 or newer, install dependencies with `npm install` if needed, configure environment values from `.env.example`, then run `npm start`.
