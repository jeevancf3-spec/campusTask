const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Load local .env values without requiring an extra dependency. Hosting environment variables take priority.
const ENV_FILE = path.join(__dirname, ".env");
if (fs.existsSync(ENV_FILE)) {
  for (const line of fs.readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}
const PUBLIC_SIGNUP_ENABLED = String(process.env.ALLOW_PUBLIC_SIGNUP || "true").toLowerCase() !== "false";

const app = express();
// Render and other reverse proxies terminate HTTPS before forwarding requests.
app.set("trust proxy", 1);
const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");
const UPLOAD_DIR = path.join(ROOT, "uploads");
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const initialDB = { users: [], jobs: [], proposals: [], messages: [], notifications: [], payments: [], reviews: [], reports: [], settings: { commissionPercent: 10 }, nextId: 1 };

// Recover safely if db.json is missing, empty, or invalid JSON.
// If an invalid file contains data, keep a timestamped backup before recreating it.
if (!fs.existsSync(DB_FILE)) {
  fs.writeFileSync(DB_FILE, JSON.stringify(initialDB, null, 2), "utf8");
}
let db;
try {
  const raw = fs.readFileSync(DB_FILE, "utf8").replace(/^\\uFEFF/, "").trim();
  db = raw ? JSON.parse(raw) : JSON.parse(JSON.stringify(initialDB));
  if (!db || typeof db !== "object" || Array.isArray(db)) throw new Error("Database root must be a JSON object");
} catch (error) {
  const backupFile = DB_FILE + ".corrupt-" + Date.now() + ".bak";
  try {
    if (fs.existsSync(DB_FILE) && fs.statSync(DB_FILE).size > 0) fs.copyFileSync(DB_FILE, backupFile);
  } catch (backupError) {
    console.warn("Could not back up the invalid database file:", backupError.message);
  }
  console.warn("CampusTask found an empty or invalid data/db.json and initialized a fresh database.");
  console.warn("Database parse issue:", error.message);
  db = JSON.parse(JSON.stringify(initialDB));
}
for (const k of Object.keys(initialDB)) {
  if (db[k] === undefined || db[k] === null) db[k] = initialDB[k];
}
if (!db.settings || typeof db.settings !== "object") db.settings = { commissionPercent: 10 };
fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), "utf8");
let cloudSaveQueue = Promise.resolve();
let cloudReady = false;
let cloudSaveError = null;
function save() {
  // Keep a local backup while serializing cloud snapshots in production.
  const tempFile = DB_FILE + ".tmp";
  fs.writeFileSync(tempFile, JSON.stringify(db, null, 2), "utf8");
  fs.renameSync(tempFile, DB_FILE);
  if (cloudReady) {
    const snapshot = JSON.stringify(db);
    cloudSaveQueue = cloudSaveQueue.then(async () => {
      const base = process.env.SUPABASE_URL.replace(/\/$/, "");
      const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
      const response = await fetch(`${base}/rest/v1/campustask_state?id=eq.1`, {
        method: "POST",
        headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ id: 1, data: JSON.parse(snapshot), updated_at: new Date().toISOString() })
      });
      if (!response.ok) throw new Error(`Supabase save failed (${response.status}): ${await response.text()}`);
      cloudSaveError = null;
    }).catch(error => { cloudSaveError = error.message; console.error("Cloud database save failed:", error.message); });
  }
}
function id(prefix) { return prefix + "_" + crypto.randomBytes(7).toString("hex"); }
function now() { return new Date().toISOString(); }
function safeUser(u) {
  if (!u) return null;
  const { passwordHash, ...safe } = u;
  return safe;
}
function currentUser(req) { return db.users.find(u => u.id === req.session.userId) || null; }

// Authenticated Server-Sent Events (SSE) for near-instant private message updates.
// The event contains identifiers only; clients fetch message content through the
// existing authenticated /api/messages endpoint, which enforces conversation access.
const messageEventClients = new Map();
function publishMessageEvent(userId, payload) {
  const clients = messageEventClients.get(userId);
  if (!clients) return;
  const event = `event: message-change\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients) {
    try { client.write(event); } catch (_) { clients.delete(client); }
  }
  if (clients.size === 0) messageEventClients.delete(userId);
}
function requireAuth(req, res, next) {
  if (!currentUser(req)) return res.status(401).json({ error: "Please sign in to continue." });
  next();
}
function requireAdmin(req, res, next) {
  const u = currentUser(req);
  if (!u || u.role !== "admin") return res.status(403).json({ error: "Administrator access required." });
  next();
}
function notify(userId, title, body, link = "/dashboard") {
  db.notifications.unshift({ id: id("ntf"), userId, title, body, link, read: false, createdAt: now() });
}
const upload = multer({
  storage: multer.diskStorage({
    destination: (_, __, cb) => cb(null, UPLOAD_DIR),
    filename: (_, file, cb) => cb(null, crypto.randomBytes(12).toString("hex") + path.extname(file.originalname).replace(/[^.a-zA-Z0-9]/g, "").slice(0, 12))
  }),
  limits: { fileSize: 8 * 1024 * 1024, files: 5 },
  fileFilter: (_, file, cb) => {
    const ok = /^(image\/(png|jpeg|jpg|webp)|application\/pdf|text\/plain|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|application\/msword)$/i.test(file.mimetype);
    cb(ok ? null : new Error("Only PDF, DOC/DOCX, TXT, PNG, JPG, and WEBP files are allowed."), ok);
  }
});
const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: (_, __, cb) => cb(null, UPLOAD_DIR),
    filename: (_, file, cb) => cb(null, "avatar-" + crypto.randomBytes(16).toString("hex") + path.extname(file.originalname).toLowerCase())
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_, file, cb) => {
    const ok = /^image\/(png|jpeg|webp)$/i.test(file.mimetype);
    cb(ok ? null : new Error("Choose a JPG, PNG, or WEBP image."), ok);
  }
});

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(session({
  name: "campustask.sid",
  secret: process.env.SESSION_SECRET || "local-development-secret-change-before-deployment",
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: false, maxAge: 1000 * 60 * 60 * 24 * 7 }
}));
app.use("/api/", rateLimit({ windowMs: 15 * 60 * 1000, limit: 500, standardHeaders: true, legacyHeaders: false }));
app.get("/api/messages/events", requireAuth, (req, res) => {
  const userId = currentUser(req).id;
  res.status(200);
  res.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no"
  });
  if (typeof res.flushHeaders === "function") res.flushHeaders();
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  if (!messageEventClients.has(userId)) messageEventClients.set(userId, new Set());
  const clients = messageEventClients.get(userId);
  clients.add(res);
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(": keep-alive\n\n");
  }, 25000);
  res.on("close", () => {
    clearInterval(heartbeat);
    clients.delete(res);
    if (clients.size === 0) messageEventClients.delete(userId);
  });
});

app.use("/uploads", express.static(UPLOAD_DIR));
app.use(express.static(path.join(ROOT, "public")));

app.get("/api/health", (_, res) => res.json({ ok: true, app: "CampusTask", database: cloudReady ? "Supabase snapshot database" : "local JSON database", cloudSaveError }));
app.get("/api/config", (_, res) => res.json({ publicSignupEnabled: PUBLIC_SIGNUP_ENABLED }));
// Supabase Auth configuration. The publishable key is safe to expose to the browser;
// the service-role key is used only by these server-side routes.
const SUPABASE_AUTH_URL = String(process.env.SUPABASE_URL || "").replace(/\/rest\/v1\/?$/, "").replace(/\/$/, "");
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "";
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
function supabasePublicHeaders(accessToken) {
  const key = SUPABASE_PUBLISHABLE_KEY || SUPABASE_SERVICE_KEY;
  return { apikey: key, ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) };
}
async function verifySupabaseAccessToken(accessToken) {
  if (!SUPABASE_AUTH_URL || !SUPABASE_PUBLISHABLE_KEY || !accessToken) throw new Error("Supabase Auth is not configured. Add SUPABASE_PUBLISHABLE_KEY to .env.");
  const response = await fetch(`${SUPABASE_AUTH_URL}/auth/v1/user`, { headers: supabasePublicHeaders(accessToken) });
  const user = await response.json().catch(() => ({}));
  if (!response.ok || !user.email) throw new Error(user.msg || user.message || "Supabase session is invalid or expired.");
  return user;
}
app.get("/api/auth/config", (_, res) => {
  res.json({ url: SUPABASE_AUTH_URL, publishableKey: SUPABASE_PUBLISHABLE_KEY });
});
async function startCampusTaskSession(req, res, authUser, options = {}) {
  const email = String(authUser.email || "").toLowerCase().trim();
  if (!email) throw new Error("Supabase did not return a verified email address.");
  // Do not create an application account until Supabase has issued a valid access token.
  let user = db.users.find(u => String(u.email || "").toLowerCase() === email);
  const meta = authUser.user_metadata || {};
  if (!user) {
    const name = String(meta.full_name || meta.name || meta.display_name || email.split("@")[0]).trim().slice(0, 100);
    user = {
      id: id("usr"), name, email,
      passwordHash: await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 12),
      location: String(meta.location || "").trim(), state: String(meta.state || "").trim(),
      district: String(meta.district || "").trim(), college: String(meta.college || "Not added").trim(),
      course: String(meta.course || "Not added").trim(), department: String(meta.department || "").trim(),
      semester: String(meta.semester || "").trim(),
      skills: String(meta.skills || "").split(",").map(x => x.trim()).filter(Boolean).slice(0, 30),
      bio: "", avatar: meta.avatar_url || "", role: "student", createdAt: now(),
      isSuspended: false, authProvider: options.provider || "email", profileCompleted: false
    };
    db.users.push(user);
    save();
  } else {
    // Link an older local profile only after the user proves control of this email.
    user.authProvider = options.provider || user.authProvider || "email";
    user.passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 12);
    if (user.profileCompleted === undefined) user.profileCompleted = !!(user.name && user.name.trim().length >= 2 && user.college && user.college !== "Not added" && user.college.trim() && user.location && user.location.trim());
    save();
  }
  if (user.isSuspended) throw new Error("This account is suspended. Contact support.");
  await new Promise((resolve, reject) => {
    req.session.regenerate(err => {
      if (err) return reject(new Error("Could not start your login session."));
      req.session.userId = user.id;
      req.session.save(saveErr => saveErr ? reject(new Error("Could not save your login session.")) : resolve());
    });
  });
  return safeUser(user);
}
app.post("/api/auth/supabase-session", async (req, res) => {
  try {
    const authUser = await verifySupabaseAccessToken(String(req.body.accessToken || ""));
    const user = await startCampusTaskSession(req, res, authUser, { provider: authUser.app_metadata?.provider || "email" });
    res.json({ user });
  } catch (error) { res.status(401).json({ error: error.message }); }
});
app.post("/api/auth/supabase-password-sync", async (req, res) => {
  try {
    const authUser = await verifySupabaseAccessToken(String(req.body.accessToken || ""));
    const password = String(req.body.password || "");
    if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
    const user = db.users.find(u => u.email === String(authUser.email).toLowerCase().trim());
    if (!user) return res.status(404).json({ error: "CampusTask account not found for this email." });
    user.passwordHash = await bcrypt.hash(password, 12);
    delete user.resetTokenHash; delete user.resetExpiresAt; delete user.devResetToken;
    save();
    res.json({ message: "CampusTask password updated." });
  } catch (error) { res.status(400).json({ error: error.message }); }
});

app.get("/api/me", (req, res) => res.json({ user: safeUser(currentUser(req)), settings: db.settings }));
app.post("/api/auth/register", async (req, res) => {
  if (!PUBLIC_SIGNUP_ENABLED) return res.status(403).json({ error: "Public sign-up is temporarily disabled while CampusTask is in testing." });
  const { name, email, password, location, state, district, college, course, department, semester, skills } = req.body || {};
  const cleanEmail = String(email || "").toLowerCase().trim();
  if (!name || !cleanEmail || !password || !college || !course) return res.status(400).json({ error: "Name, email, password, college, and course are required." });
  if (String(name).trim().length < 2) return res.status(400).json({ error: "Please enter your full name." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return res.status(400).json({ error: "Enter a valid email address." });
  if (String(password).length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
  if (!SUPABASE_AUTH_URL || !SUPABASE_PUBLISHABLE_KEY) return res.status(503).json({ error: "Email sign-up is unavailable because Supabase Auth is not configured. Please contact the site administrator." });
  try {
    const origin = `${req.protocol}://${req.get("host")}`;
    const redirect = `${origin}/auth/callback`;
    const response = await fetch(`${SUPABASE_AUTH_URL}/auth/v1/signup?redirect_to=${encodeURIComponent(redirect)}`, {
      method: "POST",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        email: cleanEmail,
        password: String(password),
        data: {
          full_name: String(name).trim().slice(0, 100),
          location: String(location || "").trim(), state: String(state || "").trim(),
          district: String(district || "").trim(), college: String(college).trim(),
          course: String(course).trim(), department: String(department || "").trim(),
          semester: String(semester || "").trim(), skills: String(skills || "")
        }
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = result.msg || result.message || result.error_description || result.error || "Supabase could not create this account.";
      if (/already registered|already exists|user already/i.test(String(message))) return res.status(409).json({ error: "An account may already exist for this email. Try logging in or use Forgot password." });
      return res.status(response.status >= 500 ? 502 : 400).json({ error: String(message) });
    }
    // With Confirm email enabled, Supabase returns no access token until the inbox link is used.
    if (!result.access_token) {
      return res.status(202).json({ verificationRequired: true, message: "Account request received. Check your email inbox (and Spam) and verify your email before logging in." });
    }
    const authUser = result.user || await verifySupabaseAccessToken(result.access_token);
    const user = await startCampusTaskSession(req, res, authUser, { provider: "email" });
    res.status(201).json({ user });
  } catch (error) {
    console.error("Supabase email signup failed:", error.message);
    res.status(502).json({ error: error.message || "Could not create your account. Please try again." });
  }
});
app.post("/api/auth/login", async (req, res) => {
  const email = String(req.body.email || "").toLowerCase().trim();
  const password = String(req.body.password || "");
  if (!email || !password) return res.status(400).json({ error: "Enter your email and password." });
  if (!SUPABASE_AUTH_URL || !SUPABASE_PUBLISHABLE_KEY) return res.status(503).json({ error: "Login is unavailable because Supabase Auth is not configured." });
  try {
    const response = await fetch(`${SUPABASE_AUTH_URL}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.access_token) {
      const message = String(result.msg || result.message || result.error_description || result.error || "Email or password is incorrect.");
      if (/email not confirmed|email_not_confirmed|confirm your email/i.test(message)) return res.status(401).json({ error: "Please verify your email from the confirmation link before logging in." });
      return res.status(401).json({ error: "Email or password is incorrect. If this is an older CampusTask account, create/verify it again using the same email first." });
    }
    const authUser = result.user || await verifySupabaseAccessToken(result.access_token);
    const user = await startCampusTaskSession(req, res, authUser, { provider: "email" });
    res.json({ user });
  } catch (error) {
    res.status(502).json({ error: error.message || "Could not sign in. Please try again." });
  }
});
app.post("/api/auth/logout", (req, res) => req.session.destroy(() => res.json({ ok: true })));
app.post("/api/auth/forgot-password", async (req, res) => {
  const email = String(req.body.email || "").toLowerCase().trim();
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) return res.status(400).json({ error: "Enter a valid email address." });
  const user = db.users.find(u => u.email === email);
  // Keep the response generic so the endpoint does not disclose whether an account exists.
  if (!user) return res.json({ message: "If a CampusTask account exists for that email, a reset link will be sent." });
  if (!SUPABASE_AUTH_URL || !SUPABASE_PUBLISHABLE_KEY) {
    return res.status(503).json({ error: "Password-reset email is not configured. Add the Supabase URL and publishable key to the server environment." });
  }
  try {
    // Never create or auto-confirm an Auth identity during password recovery.
    // Only users who completed Supabase email verification can receive a reset link.
    const recovery = await fetch(`${SUPABASE_AUTH_URL}/auth/v1/recover`, {
      method: "POST",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ email, redirect_to: `${req.protocol}://${req.get("host")}/reset-password` })
    });
    if (!recovery.ok) {
      const detail = await recovery.json().catch(() => ({}));
      console.error("Supabase recovery email request failed:", recovery.status, detail.msg || detail.message || detail.error);
      return res.status(502).json({ error: "Supabase could not send the reset email. Check custom SMTP and Auth URL settings." });
    }
    res.json({ message: "If a CampusTask account exists for that email, a reset link will be sent. Check your inbox and Spam." });
  } catch (error) {
    console.error("Password reset request failed:", error.message);
    res.status(502).json({ error: "Password reset could not be requested. Check the Supabase Auth configuration." });
  }
});
app.post("/api/auth/reset-password", async (req, res) => {
  const { email, token, password } = req.body || {};
  const user = db.users.find(u => u.email === String(email || "").toLowerCase().trim());
  if (!user || !token || !user.resetTokenHash || user.resetExpiresAt < Date.now() ||
      crypto.createHash("sha256").update(String(token)).digest("hex") !== user.resetTokenHash) return res.status(400).json({ error: "Reset token is invalid or expired." });
  if (String(password || "").length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
  user.passwordHash = await bcrypt.hash(String(password), 12);
  delete user.resetTokenHash; delete user.resetExpiresAt; delete user.devResetToken; save();
  res.json({ message: "Password reset successfully. Please sign in." });
});

app.get("/api/users/:id", (req, res) => {
  const u = db.users.find(x => x.id === req.params.id);
  if (!u) return res.status(404).json({ error: "User not found." });
  res.json({ user: { id: u.id, name: u.name, college: u.college, course: u.course, location: u.location, skills: u.skills, bio: u.bio, avatar: u.avatar, createdAt: u.createdAt } });
});
async function removeAvatarAsset(value) {
  if (!value) return;
  if (value.startsWith("/uploads/")) {
    const oldPath = path.join(UPLOAD_DIR, path.basename(value));
    if (oldPath.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(oldPath)) fs.unlink(oldPath, () => {});
  } else if (value.startsWith("supabase-storage:") && SUPABASE_AUTH_URL && SUPABASE_SERVICE_KEY) {
    const key = value.slice("supabase-storage:".length);
    await fetch(`${SUPABASE_AUTH_URL}/storage/v1/object/campustask-files/${key.split("/").map(encodeURIComponent).join("/")}`, {
      method: "DELETE", headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` }
    }).catch(() => {});
  }
}
app.post("/api/profile/avatar", requireAuth, avatarUpload.single("avatar"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose a profile photo first." });
  const u = currentUser(req); const previous = u.avatar;
  try {
    if (SUPABASE_AUTH_URL && SUPABASE_SERVICE_KEY) {
      const objectKey = `avatars/${u.id}/${req.file.filename}`;
      const remote = await fetch(`${SUPABASE_AUTH_URL}/storage/v1/object/campustask-files/${objectKey.split("/").map(encodeURIComponent).join("/")}`, {
        method: "POST", headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, "Content-Type": req.file.mimetype, "x-upsert": "true", "Cache-Control": "3600" },
        body: fs.readFileSync(req.file.path)
      });
      if (!remote.ok) throw new Error(`Supabase Storage upload failed (${remote.status}). Check that the campustask-files bucket exists and the service key is configured.`);
      u.avatar = "supabase-storage:" + objectKey;
      fs.unlink(req.file.path, () => {});
    } else {
      u.avatar = "/uploads/" + req.file.filename;
    }
    save(); await removeAvatarAsset(previous);
    res.json({ user: safeUser(u) });
  } catch (error) {
    fs.unlink(req.file.path, () => {});
    res.status(502).json({ error: error.message || "Could not save profile photo." });
  }
});
app.get("/api/profile/avatar-image", async (req, res) => {
  const key = String(req.query.key || "");
  if (!/^avatars\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(key) || !SUPABASE_AUTH_URL || !SUPABASE_SERVICE_KEY) return res.sendStatus(404);
  try {
    const remote = await fetch(`${SUPABASE_AUTH_URL}/storage/v1/object/campustask-files/${key.split("/").map(encodeURIComponent).join("/")}`, { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` } });
    if (!remote.ok) return res.sendStatus(remote.status === 404 ? 404 : 502);
    res.setHeader("Content-Type", remote.headers.get("content-type") || "image/jpeg");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.send(Buffer.from(await remote.arrayBuffer()));
  } catch { res.sendStatus(502); }
});
app.delete("/api/profile/avatar", requireAuth, async (req, res) => {
  const u = currentUser(req); const previous = u.avatar; u.avatar = ""; save(); await removeAvatarAsset(previous);
  res.json({ user: safeUser(u) });
});
app.patch("/api/profile", requireAuth, (req, res) => {
  const u = currentUser(req);
  const allowed = ["name", "location", "state", "district", "college", "course", "department", "semester", "bio", "avatar"];
  for (const key of allowed) if (req.body[key] !== undefined) u[key] = String(req.body[key]).trim().slice(0, key === "bio" ? 600 : 180);
  if (req.body.skills !== undefined) u.skills = String(req.body.skills).split(",").map(s => s.trim()).filter(Boolean).slice(0, 30);
  if (u.name && u.name.trim().length >= 2 && u.college && u.college !== "Not added" && u.college.trim() && u.location && u.location.trim()) u.profileCompleted = true;
  save(); res.json({ user: safeUser(u) });
});

const categories = ["Assignment Writing", "Notes Preparation", "Record Writing"];
// Keep older test posts compatible with the three core services.
for (const job of db.jobs) {
  if (job.category === "Assignment Editing") job.category = "Assignment Writing";
  else if (job.category === "Record & Practical Formatting") job.category = "Record Writing";
}
save();
app.get("/api/meta", (_, res) => res.json({ categories: [...new Set([...categories, ...db.jobs.map(j => j.category).filter(Boolean)])], colleges: [...new Set(db.users.map(u => u.college).filter(Boolean))].sort(), settings: db.settings }));
app.get("/api/jobs", (req, res) => {
  const q = String(req.query.q || "").toLowerCase().trim();
  const category = String(req.query.category || "");
  const college = String(req.query.college || "");
  const location = String(req.query.location || "").toLowerCase();
  const min = Number(req.query.minBudget || 0), max = Number(req.query.maxBudget || Infinity);
  const sort = String(req.query.sort || "relevant");
  const postType = String(req.query.postType || "all");
  const viewer = currentUser(req);
  // Older posts without a type remain valid requester posts for backward compatibility.
  let jobs = db.jobs.filter(j => j.status === "open" && !j.assignedTo && (postType === "all" || (j.postType || "requester") === postType));
  // Never show a post publicly once its proposal quota is reached or a proposal is accepted.
  jobs = jobs.filter(j => db.proposals.filter(p => p.jobId === j.id).length < Math.min(6, Number(j.proposalLimit || 6)));
  jobs = jobs.filter(j => {
    const owner = db.users.find(u => u.id === j.ownerId);
    const hay = [j.title, j.description, j.category, j.subject, ...(j.skills || []), owner?.college, owner?.location].join(" ").toLowerCase();
    return (!q || hay.includes(q)) && (!category || j.category === category) && (!college || owner?.college === college) &&
      (!location || String(owner?.location || "").toLowerCase().includes(location)) && j.budget >= min && j.budget <= max;
  });
  const user = currentUser(req);
  const priority = (job) => {
    if (!user) return 0;
    const owner = db.users.find(x => x.id === job.ownerId) || {};
    const sameCollege = !!user.college && !!owner.college && owner.college.trim().toLowerCase() === user.college.trim().toLowerCase();
    const samePlace = !!user.location && !!owner.location && owner.location.trim().toLowerCase() === user.location.trim().toLowerCase();
    return sameCollege && samePlace ? 3 : sameCollege ? 2 : samePlace ? 1 : 0;
  };
  jobs.sort((a,b) => {
    const priorityDifference = priority(b) - priority(a);
    if (priorityDifference) return priorityDifference;
    if (sort === "budget-low") return a.budget - b.budget || b.createdAt.localeCompare(a.createdAt);
    if (sort === "budget-high") return b.budget - a.budget || b.createdAt.localeCompare(a.createdAt);
    return b.createdAt.localeCompare(a.createdAt);
  });
  const page = Math.max(1, Number(req.query.page || 1)), limit = 12;
  res.json({ jobs: jobs.slice((page-1)*limit, page*limit).map(j => ({ ...j, owner: publicUser(db.users.find(u => u.id === j.ownerId)), proposalLimit: Math.min(6, Number(j.proposalLimit || 6)), proposalCount: db.proposals.filter(p => p.jobId === j.id).length, viewerHasProposal: !!viewer && db.proposals.some(p => p.jobId === j.id && p.freelancerId === viewer.id), hasCancelledProposal: !!viewer && db.proposals.some(p => p.jobId === j.id && p.freelancerId === viewer.id && p.status === "cancelled_by_user") })), total: jobs.length, page, pages: Math.ceil(jobs.length/limit) });
});
function publicUser(u) { return u ? { id:u.id, name:u.name, college:u.college, avatar:u.avatar || "" } : null; }
app.post("/api/jobs", requireAuth, upload.array("files", 5), (req, res) => {
  const u = currentUser(req), b = req.body;
  const budget = Number(b.budget);
  const postType = b.postType === "provider" ? "provider" : "requester";
  const category = String(b.category === "Other" ? b.customCategory : b.category || "").trim().slice(0,80);
  if (!b.title || String(b.title).trim().length < 4 || !b.description || String(b.description).trim().length < 15 || !category || !Number.isFinite(budget) || budget < 1) return res.status(400).json({ error: "Enter a title, a description of at least 15 characters, a category, and a valid price or budget." });
  if (postType === "requester" && String(b.incompletePart || "").trim().length > 500) return res.status(400).json({ error: "The incomplete-work description is too long." });
  if (b.deadline && new Date(b.deadline).getTime() < Date.now()) return res.status(400).json({ error: "Deadline must be in the future." });
  const requestedProposalLimit = Number(b.proposalLimit ?? 6);
  if (!Number.isInteger(requestedProposalLimit) || requestedProposalLimit < 1 || requestedProposalLimit > 6) return res.status(400).json({ error: "Maximum proposals must be between 1 and 6." });
  const proposalLimit = requestedProposalLimit;
  const job = { id:id("job"), ownerId:u.id, postType, proposalLimit, incompletePart:postType === "requester" ? String(b.incompletePart||"").trim().slice(0,500) : "", ownerRole:postType === "provider" ? "service_provider" : "service_requester", title:String(b.title).trim().slice(0,140), description:String(b.description).trim().slice(0,5000), category, subject:String(b.subject||"").trim().slice(0,120), budget, advancePercent:Math.max(0,Math.min(100,Number(b.advancePercent||30))), deadline:b.deadline||"", skills:String(b.skills||"").split(",").map(s=>s.trim()).filter(Boolean).slice(0,30), attachments:(req.files||[]).map(f=>({name:f.originalname,url:"/uploads/"+f.filename,mime:f.mimetype})), status:"open", createdAt:now(), updatedAt:now(), assignedTo:null, agreedPrice:null, advancePaid:false, completionApproved:false };
  db.jobs.unshift(job); save(); res.status(201).json({ job });
});
app.get("/api/jobs/:id", (req,res) => {
  const j = db.jobs.find(x=>x.id===req.params.id);
  if(!j) return res.status(404).json({error:"Work request not found."});
  res.json({job:{...j,owner:publicUser(db.users.find(u=>u.id===j.ownerId)),proposalCount:db.proposals.filter(p=>p.jobId===j.id).length}, proposals:currentUser(req)?.id===j.ownerId?db.proposals.filter(p=>p.jobId===j.id).map(p=>({...p,freelancer:publicUser(db.users.find(u=>u.id===p.freelancerId))})):undefined});
});
app.patch("/api/jobs/:id", requireAuth, (req,res) => {
  const j=db.jobs.find(x=>x.id===req.params.id), u=currentUser(req);
  if(!j) return res.status(404).json({error:"Work request not found."});
  if(j.ownerId!==u.id && u.role!=="admin") return res.status(403).json({error:"Only the job owner can edit this request."});
  if(j.status!=="open") return res.status(409).json({error:"Only open jobs can be edited."});
  for(const k of ["title","description","category","subject","deadline"]) if(req.body[k]!==undefined) j[k]=String(req.body[k]).trim();
  if(req.body.budget!==undefined && Number(req.body.budget)>0) j.budget=Number(req.body.budget);
  if(req.body.skills!==undefined) j.skills=String(req.body.skills).split(",").map(s=>s.trim()).filter(Boolean);
  if(req.body.status==="cancelled") j.status="cancelled";
  j.updatedAt=now(); save(); res.json({job:j});
});
app.post("/api/jobs/:id/apply", requireAuth, (req,res) => {
  const u=currentUser(req), j=db.jobs.find(x=>x.id===req.params.id), price=Number(req.body.price);
  if(!j||j.status!=="open") return res.status(404).json({error:"This work request is closed or no longer accepting proposals."});
  if(j.ownerId===u.id) return res.status(400).json({error:"You cannot apply to your own work request."});
  if(!req.body.message||String(req.body.message).trim().length<10||!Number.isFinite(price)||price<1) return res.status(400).json({error:"Add a proposal message (at least 10 characters) and a valid price."});
  if(db.proposals.some(p=>p.jobId===j.id&&p.freelancerId===u.id)) return res.status(409).json({error:"You have already sent a proposal for this work. You cannot send another one."});
  const submittedCount = db.proposals.filter(p=>p.jobId===j.id).length;
  if(submittedCount >= Math.min(6, Number(j.proposalLimit || 6))) { j.status="deleted"; j.deletedAt=now(); save(); return res.status(409).json({error:"This work has reached its proposal limit."}); }
  const p={id:id("prop"),jobId:j.id,freelancerId:u.id,kind:(j.postType||"requester")==="provider"?"service_request":"proposal",message:String(req.body.message).trim().slice(0,2000),price,deliveryDate:req.body.deliveryDate||"",status:"pending",createdAt:now()};
  db.proposals.unshift(p);
  // Keep a durable proposal notice in Messages for both the applicant and owner.
  db.messages.push({id:id("msg"),jobId:j.id,senderId:u.id,body:"PROPOSAL RECEIVED\n"+u.name+" sent a proposal for this work.\nProposed price: ₹"+price+"\nDelivery date: "+(p.deliveryDate||"Not specified")+"\nMessage: "+p.message,createdAt:now(),proposalId:p.id});
  notify(j.ownerId,p.kind === "service_request" ? "New service request" : "New proposal",u.name+(p.kind === "service_request" ? " requested your service “" : " applied for “")+j.title+"”.","/messages?job="+j.id);
  const proposalTotal = db.proposals.filter(x=>x.jobId===j.id).length;
  if(proposalTotal >= Math.min(6, Number(j.proposalLimit || 6))) { j.status="deleted"; j.deletedAt=now(); }
  save(); publishMessageEvent(j.ownerId,{jobId:j.id,messageId:db.messages[db.messages.length-1].id,action:"proposal-created",proposalId:p.id}); publishMessageEvent(u.id,{jobId:j.id,messageId:db.messages[db.messages.length-1].id,action:"proposal-created",proposalId:p.id});
  res.status(201).json({proposal:p,proposalCount:proposalTotal,limitReached:j.status==="deleted"});
});
app.patch("/api/proposals/:id", requireAuth, (req,res)=>{
  const p=db.proposals.find(x=>x.id===req.params.id),u=currentUser(req);
  if(!p) return res.status(404).json({error:"Proposal not found."});
  if(p.freelancerId!==u.id) return res.status(403).json({error:"Only the proposal sender can edit it."});
  if(p.status!=="pending") return res.status(409).json({error:"Only a pending proposal can be edited."});
  if(Number(p.editCount||0)>=1) return res.status(409).json({error:"You have already used your one proposal edit."});
  const price=Number(req.body.price), message=String(req.body.message||"").trim(), deliveryDate=String(req.body.deliveryDate||"");
  if(!Number.isFinite(price)||price<1||!message||message.length<10) return res.status(400).json({error:"Enter a valid price and a proposal message of at least 10 characters."});
  p.price=price; p.message=message.slice(0,2000); p.deliveryDate=deliveryDate; p.editCount=1; p.editedAt=now();
  const msg=db.messages.find(m=>m.proposalId===p.id);
  const j=db.jobs.find(x=>x.id===p.jobId);
  if(msg) msg.body="PROPOSAL UPDATED\n"+u.name+" updated their proposal for this work.\nProposed price: ₹"+price+"\nDelivery date: "+(p.deliveryDate||"Not specified")+"\nMessage: "+p.message;
  save();
  if(j){publishMessageEvent(j.ownerId,{jobId:j.id,messageId:msg?.id,action:"proposal-updated",proposalId:p.id});publishMessageEvent(u.id,{jobId:j.id,messageId:msg?.id,action:"proposal-updated",proposalId:p.id});}
  res.json({proposal:p});
});
app.post("/api/proposals/:id/cancel", requireAuth, (req,res)=>{const p=db.proposals.find(x=>x.id===req.params.id),u=currentUser(req);if(!p)return res.status(404).json({error:"Proposal not found."});if(p.freelancerId!==u.id)return res.status(403).json({error:"Only the proposal sender can cancel it."});if(p.status!=="pending")return res.status(409).json({error:"Only a pending proposal can be cancelled."});p.status="cancelled_by_user";p.cancelledAt=now();const j=db.jobs.find(x=>x.id===p.jobId);if(j)notify(j.ownerId,"Proposal cancelled",u.name+" cancelled their proposal for “"+j.title+"”.","/messages?job="+j.id);save();res.json({proposal:p});});
app.post("/api/proposals/:id/decline", requireAuth, (req,res)=>{
  const p=db.proposals.find(x=>x.id===req.params.id),u=currentUser(req);
  if(!p)return res.status(404).json({error:"Proposal not found."});
  const j=db.jobs.find(x=>x.id===p.jobId);
  if(!j)return res.status(404).json({error:"Work not found."});
  if(j.ownerId!==u.id)return res.status(403).json({error:"Only the work owner can decline this proposal."});
  if(p.status!=="pending")return res.status(409).json({error:"Only a pending proposal can be declined."});
  p.status="declined";p.declinedAt=now();
  notify(p.freelancerId,"Proposal declined","The owner declined your proposal for “"+j.title+"”.","/dashboard");
  save();res.json({ok:true,proposal:p});
});
app.post("/api/jobs/:id/cancel", requireAuth, (req,res)=>{const j=db.jobs.find(x=>x.id===req.params.id),u=currentUser(req);if(!j)return res.status(404).json({error:"Work not found."});if(j.ownerId!==u.id)return res.status(403).json({error:"Only the owner can cancel this work."});if(["completed","cancelled"].includes(j.status))return res.status(409).json({error:"This work is already closed."});j.status="cancelled";j.updatedAt=now();notify(j.assignedTo,"Work cancelled","The owner cancelled “"+j.title+"”.","/dashboard");save();res.json({job:j});});
app.delete("/api/jobs/:id", requireAuth, (req,res)=>{const j=db.jobs.find(x=>x.id===req.params.id),u=currentUser(req);if(!j)return res.status(404).json({error:"Work not found."});if(j.ownerId!==u.id && u.role!=="admin")return res.status(403).json({error:"Only the owner can delete this work."});if(j.status!=="deleted"){j.status="deleted";j.deletedAt=now();j.updatedAt=now();}save();res.json({ok:true,job:j});});
app.get("/api/my/work", requireAuth, (req,res) => {
  const u=currentUser(req);
  // Include only public profile fields needed to label each proposal/conversation.
  // Never return passwords, tokens, or other private account fields.
  const posted=db.jobs.filter(j=>j.ownerId===u.id).map(j=>({...j,
    owner:publicUser(db.users.find(x=>x.id===j.ownerId)),
    proposalCount:db.proposals.filter(p=>p.jobId===j.id).length,
    proposals:db.proposals.filter(p=>p.jobId===j.id).map(p=>({...p,freelancer:publicUser(db.users.find(x=>x.id===p.freelancerId))}))
  }));
  const applications=db.proposals.filter(p=>p.freelancerId===u.id).map(p=>{
    const job=db.jobs.find(j=>j.id===p.jobId);
    return {...p,job:job?{...job,owner:publicUser(db.users.find(x=>x.id===job.ownerId))}:null};
  });
  const assigned=db.jobs.filter(j=>j.assignedTo===u.id||(j.ownerId===u.id&&j.assignedTo)).map(j=>({...j,owner:publicUser(db.users.find(x=>x.id===j.ownerId)),freelancer:publicUser(db.users.find(x=>x.id===j.assignedTo))}));
  res.json({posted,applications,assigned});
});
app.post("/api/proposals/:id/accept", requireAuth, (req,res) => {
  const p=db.proposals.find(x=>x.id===req.params.id), u=currentUser(req), j=p&&db.jobs.find(x=>x.id===p.jobId);
  if(!p||!j) return res.status(404).json({error:"Proposal not found."});
  if(j.ownerId!==u.id) return res.status(403).json({error:"Only the job owner can select a freelancer."});
  if(j.assignedTo || ["cancelled","completed","in_progress","revision_requested","submitted_for_review"].includes(j.status)) return res.status(409).json({error:"A student has already been accepted for this work, or the work is closed."});
  p.status="accepted"; j.assignedTo=p.freelancerId; j.agreedPrice=p.price;
  if (p.kind === "service_request" || j.postType === "provider") {
    // For service listings the post owner is the provider; the proposal sender is the requester.
    j.status="in_progress"; j.serviceProviderId=j.ownerId; j.serviceRequesterId=p.freelancerId; j.acceptedKind="service_request";
  } else {
    j.status="awaiting_advance"; j.advancePercent=Number(req.body.advancePercent ?? j.advancePercent ?? 30);
  }
  db.messages.push({id:id("msg"),jobId:j.id,senderId:j.ownerId,body:(p.kind === "service_request" ? "SERVICE REQUEST ACCEPTED\n" : "PROPOSAL ACCEPTED\n")+"Your request has been accepted. Private chat is now open.",createdAt:now(),system:true});
  notify(p.freelancerId,p.kind === "service_request" ? "Service request accepted" : "Proposal accepted","Your request for “"+j.title+"” was accepted. Private chat is now open.","/messages?job="+j.id);publishMessageEvent(j.ownerId,{jobId:j.id,messageId:db.messages[db.messages.length-1].id,action:"chat-opened"});publishMessageEvent(p.freelancerId,{jobId:j.id,messageId:db.messages[db.messages.length-1].id,action:"chat-opened"});
  save(); res.json({job:j,proposal:p,breakdown:p.kind === "service_request" ? null : paymentBreakdown(j)});
});
function paymentBreakdown(j) { const total=Number(j.agreedPrice||j.budget), advance=Math.round(total*(Number(j.advancePercent||30)/100)*100)/100, commission=Math.round(total*(Number(db.settings.commissionPercent||10)/100)*100)/100; return {total,advance,remaining:Math.max(0,total-advance),commissionPercent:db.settings.commissionPercent||10,estimatedCommission:commission,estimatedFreelancerNet:Math.max(0,total-commission)}; }
app.get("/api/jobs/:id/payment-summary", requireAuth, (req,res)=>{const j=db.jobs.find(x=>x.id===req.params.id),u=currentUser(req);if(!j)return res.status(404).json({error:"Job not found."});if(j.ownerId!==u.id&&j.assignedTo!==u.id&&u.role!=="admin")return res.status(403).json({error:"Not allowed."});res.json(paymentBreakdown(j));});
// Safe demo workflow: records a simulated test payment only; no real money is collected.
app.post("/api/jobs/:id/pay-advance-demo", requireAuth, (req,res)=>{
  const j=db.jobs.find(x=>x.id===req.params.id),u=currentUser(req);
  if(!j)return res.status(404).json({error:"Job not found."});
  if(j.ownerId!==u.id)return res.status(403).json({error:"Only the client can pay the advance."});
  if(j.status!=="awaiting_advance")return res.status(409).json({error:"This job is not awaiting an advance."});
  if(j.advancePaid)return res.status(409).json({error:"Advance has already been recorded."});
  const amount=paymentBreakdown(j).advance;
  const payment={id:id("pay"),jobId:j.id,payerId:u.id,payeeId:j.assignedTo,amount,type:"advance",status:"demo_paid_not_real",provider:"LOCAL_DEMO",reference:id("demo"),createdAt:now()};
  db.payments.unshift(payment); j.advancePaid=true;j.status="in_progress"; notify(j.assignedTo,"Demo advance recorded","A simulated advance was recorded for “"+j.title+"”. No real money was transferred.","/dashboard");save();
  res.json({message:"Demo payment recorded. No real money was collected or transferred.",payment,job:j});
});
app.post("/api/jobs/:id/submit", requireAuth, upload.array("files",5), (req,res)=>{
  const j=db.jobs.find(x=>x.id===req.params.id),u=currentUser(req);
  const serviceProviderSubmission = j && j.postType === "provider" && u.id === j.ownerId;
  const normalFreelancerSubmission = j && j.postType !== "provider" && u.id === j.assignedTo;
  if(!j||(!serviceProviderSubmission&&!normalFreelancerSubmission))return res.status(403).json({error:"Only the student providing this work can submit deliverables."});
  if(j.status!=="in_progress"&&j.status!=="revision_requested")return res.status(409).json({error:"This job cannot accept a submission right now."});
  j.deliverables=(req.files||[]).map(f=>({name:f.originalname,url:"/uploads/"+f.filename,mime:f.mimetype}));j.deliveryNote=String(req.body.note||"").slice(0,2000);j.submittedAt=now();j.status="submitted_for_review";
  const reviewerId = j.postType === "provider" ? j.serviceRequesterId || j.assignedTo : j.ownerId;
  notify(reviewerId,"Work submitted",u.name+" submitted “"+j.title+"” for review.","/work/"+j.id);save();res.json({job:j});
});
app.post("/api/jobs/:id/review-delivery", requireAuth, (req,res)=>{
  const j=db.jobs.find(x=>x.id===req.params.id),u=currentUser(req);
  const reviewerId = j && j.postType === "provider" ? (j.serviceRequesterId || j.assignedTo) : j?.ownerId;
  if(!j||reviewerId!==u.id)return res.status(403).json({error:"Only the student who requested this work can review delivery."});
  if(j.status!=="submitted_for_review")return res.status(409).json({error:"No submission is waiting for review."});
  const providerId = j.postType === "provider" ? j.ownerId : j.assignedTo;
  if(req.body.action==="revision"){j.status="revision_requested";notify(providerId,"Revision requested","A revision was requested for “"+j.title+"”.","/work/"+j.id);}
  else if(req.body.action==="approve"){j.status="completed";j.completionApproved=true;j.completedAt=now();notify(providerId,"Work completed","The work for “"+j.title+"” was approved.","/work/"+j.id);}
  else return res.status(400).json({error:"Choose approve or revision."});
  save();res.json({job:j});
});
app.post("/api/jobs/:id/reviews", requireAuth, (req,res)=>{
  const j=db.jobs.find(x=>x.id===req.params.id),u=currentUser(req),rating=Number(req.body.rating);
  if(!j||j.status!=="completed"||![j.ownerId,j.assignedTo].includes(u.id))return res.status(400).json({error:"Reviews are available only to participants in completed jobs."});
  const targetId=u.id===j.ownerId?j.assignedTo:j.ownerId;
  if(db.reviews.some(r=>r.jobId===j.id&&r.reviewerId===u.id))return res.status(409).json({error:"You have already reviewed this job."});
  if(!Number.isInteger(rating)||rating<1||rating>5)return res.status(400).json({error:"Rating must be between 1 and 5."});
  const review={id:id("rev"),jobId:j.id,reviewerId:u.id,targetId,rating,comment:String(req.body.comment||"").slice(0,800),createdAt:now()};db.reviews.push(review);save();res.status(201).json({review});
});
app.get("/api/messages", requireAuth, (req,res)=>{
  const u=currentUser(req), jobId=String(req.query.jobId||"");
  const related=db.jobs.filter(j=>(j.ownerId===u.id || j.assignedTo===u.id || db.proposals.some(p=>p.jobId===j.id && p.freelancerId===u.id)) && (!jobId || j.id===jobId));
  const ids=new Set(related.map(j=>j.id));
  const visible=db.messages.filter(m=>{if(!ids.has(m.jobId))return false;const job=db.jobs.find(j=>j.id===m.jobId);if(m.proposalId){const proposal=db.proposals.find(p=>p.id===m.proposalId);return !!(job&&proposal&&[job.ownerId,proposal.freelancerId].includes(u.id));}return job&&job.assignedTo&&[job.ownerId,job.assignedTo].includes(u.id);});
  visible.forEach(m=>{if(m.senderId!==u.id)m.readAt=m.readAt||now();if(m.senderId===u.id)m.deliveredAt=m.deliveredAt||now();});save();
  res.json({messages:visible.map(m=>({...m,sender:publicUser(db.users.find(x=>x.id===m.senderId))}))});
});
app.post("/api/messages", requireAuth, upload.single("file"), (req,res)=>{
  const u=currentUser(req), j=db.jobs.find(x=>x.id===(req.body.jobId||req.query.jobId)), body=String(req.body.body||"").trim();
  if(!j||!j.assignedTo||![j.ownerId,j.assignedTo].includes(u.id))return res.status(403).json({error:"Private messages open only after the owner accepts a proposal."});
  if(!body&&!req.file)return res.status(400).json({error:"Write a message or attach a file."});if(body.length>2000)return res.status(400).json({error:"Message must be 2000 characters or fewer."});
  const recipientId=u.id===j.ownerId?j.assignedTo:j.ownerId;
  const m={id:id("msg"),jobId:j.id,senderId:u.id,body,attachment:req.file?{name:req.file.originalname,url:"/uploads/"+req.file.filename,mime:req.file.mimetype}:null,createdAt:now(),deliveredAt:null,readAt:null};db.messages.push(m);
  notify(recipientId,"New private message",u.name+" sent you a message about “"+j.title+"”.","/messages?job="+j.id);save();publishMessageEvent(recipientId,{jobId:j.id,messageId:m.id,action:"created",createdAt:m.createdAt});publishMessageEvent(u.id,{jobId:j.id,messageId:m.id,action:"created",createdAt:m.createdAt});res.status(201).json({message:{...m,sender:publicUser(u)}});
});
app.patch("/api/messages/:id", requireAuth, (req,res)=>{const m=db.messages.find(x=>x.id===req.params.id),u=currentUser(req);if(!m)return res.status(404).json({error:"Message not found."});if(m.senderId!==u.id)return res.status(403).json({error:"You can edit only your own messages."});if(!String(req.body.body||"").trim())return res.status(400).json({error:"Message cannot be empty."});if(Date.now()-new Date(m.createdAt).getTime()>15*60*1000)return res.status(409).json({error:"Messages can only be edited within 15 minutes."});m.body=String(req.body.body).trim().slice(0,2000);m.editedAt=now();save();const job=db.jobs.find(x=>x.id===m.jobId);if(job)publishMessageEvent(job.ownerId===u.id?job.assignedTo:job.ownerId,{jobId:m.jobId,messageId:m.id,action:"updated"});res.json({message:m});});
app.delete("/api/messages/:id", requireAuth, (req,res)=>{const i=db.messages.findIndex(x=>x.id===req.params.id),u=currentUser(req);if(i<0)return res.status(404).json({error:"Message not found."});if(db.messages[i].senderId!==u.id)return res.status(403).json({error:"You can delete only your own messages."});const removed=db.messages[i];const job=db.jobs.find(x=>x.id===removed.jobId);db.messages.splice(i,1);save();if(job)publishMessageEvent(job.ownerId===u.id?job.assignedTo:job.ownerId,{jobId:removed.jobId,messageId:removed.id,action:"deleted"});res.json({ok:true});});
app.get("/api/notifications", requireAuth, (req,res)=>res.json({notifications:db.notifications.filter(n=>n.userId===currentUser(req).id)}));
app.post("/api/notifications/read-all", requireAuth, (req,res)=>{db.notifications.filter(n=>n.userId===currentUser(req).id).forEach(n=>n.read=true);save();res.json({ok:true});});
app.get("/api/earnings", requireAuth, (req,res)=>{
  const u=currentUser(req),jobs=db.jobs.filter(j=>j.assignedTo===u.id),payments=db.payments.filter(p=>p.payeeId===u.id);
  res.json({jobs:jobs.map(j=>({...j,breakdown:paymentBreakdown(j)})),payments,ledger:db.payments.filter(p=>p.payerId===u.id||p.payeeId===u.id),notice:"Demo payments are not real funds. No money is held, transferred, or available for withdrawal."});
});
app.post("/api/reports", requireAuth, (req,res)=>{
  const u=currentUser(req);if(!req.body.reason||String(req.body.reason).trim().length<5)return res.status(400).json({error:"Please describe the issue."});
  db.reports.unshift({id:id("rpt"),reporterId:u.id,jobId:String(req.body.jobId||""),reason:String(req.body.reason).slice(0,1500),status:"open",createdAt:now()});save();res.status(201).json({message:"Report submitted for review."});
});
app.get("/api/admin/overview", requireAdmin, (req,res)=>res.json({stats:{users:db.users.length,jobs:db.jobs.length,openJobs:db.jobs.filter(j=>j.status==="open").length,payments:db.payments.length,reports:db.reports.filter(r=>r.status==="open").length},users:db.users.map(safeUser),jobs:db.jobs,reports:db.reports,settings:db.settings}));
app.patch("/api/admin/users/:id", requireAdmin, (req,res)=>{const u=db.users.find(x=>x.id===req.params.id);if(!u)return res.status(404).json({error:"User not found."});if(u.id===currentUser(req).id)return res.status(400).json({error:"You cannot suspend your own admin account."});if(req.body.suspended!==undefined)u.isSuspended=!!req.body.suspended;save();res.json({user:safeUser(u)});});
app.patch("/api/admin/settings", requireAdmin, (req,res)=>{const n=Number(req.body.commissionPercent);if(!Number.isFinite(n)||n<0||n>30)return res.status(400).json({error:"Commission must be between 0 and 30 percent."});db.settings.commissionPercent=n;save();res.json({settings:db.settings});});

app.get("*", (req,res) => res.sendFile(path.join(ROOT,"public","index.html")));
app.use((err,req,res,next)=>{
  if(err instanceof multer.MulterError) return res.status(400).json({error:err.code==="LIMIT_FILE_SIZE"?"File is too large. Maximum size is 8 MB.":"Upload limit exceeded."});
  console.error(err);
  res.status(400).json({error:err.message||"Something went wrong."});
});

// Optional local admin account, created only when environment variables are set.
(async()=>{
  for (const [n, name, emailKey, passwordKey] of [
    [1, "hello", "TEST_ACCOUNT_1_EMAIL", "TEST_ACCOUNT_1_PASSWORD"],
    [2, "testing", "TEST_ACCOUNT_2_EMAIL", "TEST_ACCOUNT_2_PASSWORD"]
  ]) {
    const email = String(process.env[emailKey] || (n === 1 ? "hello@example.com" : "testing@example.com")).toLowerCase().trim();
    const password = process.env[passwordKey] || "";
    if (!password) continue;
    const existing = db.users.find(u => u.email === email);
    if (!existing) {
      db.users.push({id:id("usr"),name,email,passwordHash:await bcrypt.hash(password,12),location:"",state:"Kerala",district:"",college:"Test College",course:"Student",department:"",semester:"",skills:[],bio:"",avatar:"",role:"student",testAccount:true,createdAt:now(),isSuspended:false});
      save();
      console.log(`Created test account ${name} (${email}).`);
    } else {
      existing.passwordHash = await bcrypt.hash(password,12); existing.name = name; existing.testAccount = true; save();
    }
  }
  if(process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD && !db.users.some(u=>u.email===process.env.ADMIN_EMAIL.toLowerCase())){
    db.users.push({id:id("usr"),name:"CampusTask Admin",email:process.env.ADMIN_EMAIL.toLowerCase(),passwordHash:await bcrypt.hash(process.env.ADMIN_PASSWORD,12),location:"",state:"",district:"",college:"Platform",course:"Administration",department:"",semester:"",skills:[],bio:"",avatar:"",role:"admin",createdAt:now(),isSuspended:false});save();
  }
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const base = process.env.SUPABASE_URL.replace(/\/$/, "");
      const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
      const headers = { apikey: key, Authorization: `Bearer ${key}` };
      const response = await fetch(`${base}/rest/v1/campustask_state?id=eq.1&select=data`, { headers });
      if (!response.ok) throw new Error(`Supabase load failed (${response.status}): ${await response.text()}`);
      const rows = await response.json();
      if (rows.length && rows[0].data && typeof rows[0].data === "object") {
        db = rows[0].data;
        for (const k of Object.keys(initialDB)) if (db[k] === undefined || db[k] === null) db[k] = initialDB[k];
        if (!db.settings || typeof db.settings !== "object") db.settings = { commissionPercent: 10 };
      } else {
        const insert = await fetch(`${base}/rest/v1/campustask_state`, { method: "POST", headers: { ...headers, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ id: 1, data: db, updated_at: now() }) });
        if (!insert.ok) throw new Error(`Supabase initial save failed (${insert.status}): ${await insert.text()}`);
      }
      cloudReady = true;
      console.log("Supabase database connected; cloud snapshots enabled.");
    } catch (error) {
      console.error("Supabase connection failed; refusing to start in local-only mode:", error.message);
      process.exit(1);
    }
  } else if (process.env.NODE_ENV === "production") {
    console.error("Production requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
    process.exit(1);
  }
  app.listen(PORT,()=>console.log(`\nCampusTask is running: http://localhost:${PORT}\nPersistent data: ${cloudReady ? "Supabase cloud snapshot + local backup" : DB_FILE}\nPublic sign-up: ${PUBLIC_SIGNUP_ENABLED ? "enabled" : "disabled (testing mode)"}\nPayment mode: LOCAL DEMO ONLY — no real money is collected.\n`));
})();
