# CampusTask update v9

- Public Explore work cards now show proposal usage as `received / allowed` (for example, `2 / 6 proposals`).
- The public jobs API now explicitly includes the configured proposal limit, capped at six, so other signed-in or public viewers can see the same capacity indicator.
- The work detail page also shows the proposal capacity to visitors.
- Removed the large top Messages workspace heading and subtitle so the inbox/chat area can extend into that space.
- Messages route now uses the full available page width and height; the inbox and chat retain their own independent scrolling areas.
- No other application features or business logic were intentionally changed.

Validation: `node --check public/app.js` and `node --check server.js` passed. ZIP integrity checked after packaging. Full browser/device visual QA still needs to be performed in the deployment environment.
