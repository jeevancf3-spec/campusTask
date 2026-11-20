# CampusTask update v8

This update builds on v7 and keeps the existing app workflows and visual design.

## Changes
- Proposal limit is now restricted to 1–6 in the create-post form and validated by the server.
- The proposal quota counts every submitted proposal, including a proposal later cancelled, so a post cannot receive more submissions than its configured quota.
- Once the quota is reached, the post is closed from public Explore results and remains available in the owner's dashboard. Owners can open the closed post and review/accept proposals already received.
- Accepted posts are excluded from public Explore results, while their assigned work and private chat continue through the existing workflow.
- A student can edit their own pending proposal once. The edit updates its price, delivery date and message; a second edit or editing after acceptance/decline is rejected server-side.
- Proposal edit controls are available in the dashboard and pending proposal card in Messages.
- Messages route now locks the outer page scroll and lets the inbox and chat panels scroll independently.
- Updated static asset version query strings to v8 to avoid stale browser cache.

## Validation
- `node --check server.js`
- `node --check public/app.js`
- Local API integration test: a post with quota 1 accepted one proposal, closed from Explore, remained available for owner acceptance, and was excluded from Explore after acceptance.
- Local API integration test: first proposal edit succeeded; second edit returned HTTP 409.
- Local API integration test: proposal limit 7 returned HTTP 400.
- Original project database was restored after testing; test users and posts were not retained.
