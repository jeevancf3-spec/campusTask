# CampusTask near-instant messages

This build adds authenticated Server-Sent Events (SSE) for private messages.

- The signed-in browser opens `/api/messages/events`.
- The server sends only job/message identifiers and an action name.
- The browser reloads the actual message list through `/api/messages`, which still checks the logged-in user's conversation permissions.
- New messages, edits, deletions, and accepted-chat opening events refresh the participants' UI.
- No Supabase SQL or Realtime publication change is needed for this implementation. Existing Supabase snapshot persistence is unchanged.

The event registry is in the Express process memory, so deploy one server instance for this implementation. For multiple instances, use a shared pub/sub layer or Supabase Realtime.
