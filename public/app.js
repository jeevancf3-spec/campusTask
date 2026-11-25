const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
let messagesEventSource = null;
let realtimeRefreshRunning = false;
let realtimeRefreshPending = false;

const state = {
  publicSignupEnabled: true,
  user: null,
  supabase: null,
  supabaseRecoveryToken: null,
  settings: { commissionPercent: 10 },
  categories: [],
  colleges: [],
  route: "home",
  currentJob: null,
  messageJob: "",
  pendingAvatarFile: null,
  pendingChatFile: null,
  search: { q: "", category: "", college: "", location: "", minBudget: "", maxBudget: "", sort: "relevant", sameCollege: false, postType: "all" }
};

const icons = ["✎", "▤", "◈", "▧", "▥", "⌨", "◉", "◇", "⌁", "＋"];
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = n => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(n || 0));
const dateFmt = d => d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "Flexible";
const initials = n => String(n || "U").split(/\s+/).slice(0, 2).map(x => x[0] || "").join("").toUpperCase();

function profileIsComplete(user) {
  if (!user) return false;
  if (user.profileCompleted === true) return true;
  if (user.profileCompleted === false) return false;
  return !!(user.name && user.name.trim().length >= 2 && user.college && !["Not added", ""].includes(user.college.trim()) && user.location && user.location.trim());
}

const avatarUrl = value => String(value || "").startsWith("supabase-storage:")
  ? "/api/profile/avatar-image?key=" + encodeURIComponent(String(value).slice("supabase-storage:".length))
  : value;

const avatarMarkup = (user, cls = "user-avatar") => user?.avatar
  ? `<img class="${cls} ct-avatar-image" src="${esc(avatarUrl(user.avatar))}" alt="${esc(user.name || "Profile photo")}">`
  : `<span class="${cls}">${esc(initials(user?.name || "U"))}</span>`;

async function api(url, options = {}) {
  const opts = {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(options.headers || {})
    }
  };
  if (options.body && !(options.body instanceof FormData) && typeof options.body !== "string") {
    opts.body = JSON.stringify(options.body);
  }
  const r = await fetch(url, opts);
  let data = {};
  try { data = await r.json(); } catch {}
  if (!r.ok) throw new Error(data.error || "Request failed. Please try again.");
  return data;
}

function toast(msg, error = false) {
  let root = $("#toast-root");
  if (!root) return;
  let wrap = $(".toast-wrap", root);
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.className = "toast-wrap";
    root.append(wrap);
  }
  const el = document.createElement("div");
  el.className = "toast" + (error ? " error" : "");
  el.textContent = msg;
  wrap.append(el);
  setTimeout(() => el.remove(), 4200);
}

function go(route) {
  history.pushState({}, "", route === "home" ? "/" : "/" + route.replace(/^\//, ""));
  renderRoute();
}

function link(route, label, cls = "text-link") {
  return `<a class="${cls}" href="${route === 'home' ? '/' : '/' + route.replace(/^\//, '')}" data-route="${esc(route)}">${label}</a>`;
}

function pageHead(title, sub, extra = "") {
  return `
    <div class="page-head">
      <span class="eyebrow">CampusTask workspace</span>
      <h1>${title}</h1>
      <p>${sub}</p>
      ${extra ? `<div style="margin-top:14px">${extra}</div>` : ""}
    </div>
  `;
}

function jobCard(j) {
  const owner = j.owner || {};
  const mine = state.user && owner.id === state.user.id;
  const same = state.user && owner.college === state.user.college;
  const already = !!j.viewerHasProposal;
  const cancelled = j.status === "cancelled";

  return `
    <article class="job-card surface" data-open-work="${esc(j.id)}" tabindex="0" role="link" aria-label="Open work: ${esc(j.title)}">
      <div class="job-card-top">
        <span class="pill">${esc(j.category)}</span>
        ${same ? '<span class="pill green">Same college</span>' : ''}
        ${mine ? '<span class="pill">Your post</span>' : ''}
        ${j.hasCancelledProposal ? '<span class="pill">Cancelled by user</span>' : ''}
        ${cancelled ? '<span class="pill">Cancelled by owner</span>' : ''}
      </div>
      <h3>${link("work/" + j.id, esc(j.title), "job-title-link")}</h3>
      <p class="job-description">${esc(j.description)}</p>
      <div class="job-tags">
        ${(j.skills || []).slice(0, 3).map(s => `<span class="tag">${esc(s)}</span>`).join("")}
        ${j.subject ? `<span class="tag">${esc(j.subject)}</span>` : ""}
      </div>
      <div class="job-meta">
        <div class="job-price">
          ${money(j.budget)}
          <small>${j.postType === "provider" ? "Service price" : "Budget offered"}</small>
        </div>
        <div style="text-align:right">
          <small style="color:var(--muted)">${j.deadline ? "Due " + dateFmt(j.deadline) : "Flexible deadline"}</small><br>
          <small class="job-proposal-capacity">${Number(j.proposalCount || 0)} / ${Math.min(6, Number(j.proposalLimit || 6))} proposals</small>
        </div>
      </div>
      <div class="owner-line">
        
        <div>
          <strong>${esc(owner.name || "Student")}</strong>
          <small>${esc(owner.college || "College not specified")}</small>
        </div>
      </div>
      ${cancelled
        ? `<p class="notice" style="margin-top:14px">This request was cancelled by its owner. Proposals are closed.</p>`
        : mine
        ? `<p class="notice" style="margin-top:14px">This is your work. You cannot send a proposal to your own post.</p>`
        : already
        ? `<p class="notice" style="margin-top:14px">You have already sent or cancelled your proposal for this work.</p>`
        : `<button class="btn btn-primary btn-small" style="width:100%;margin-top:16px" data-open-work="${esc(j.id)}">${j.postType === "provider" ? "View service &amp; request ↗" : "View details &amp; send proposal ↗"}</button>`}
    </article>
  `;
}

function jobGrid(jobs) {
  return jobs.length
    ? `<div class="job-grid">${jobs.map(jobCard).join("")}</div>`
    : `<div class="surface empty-state">
        <div class="empty-icon">⌕</div>
        <h3>No work requests found</h3>
        <p>Try changing your search or post a new work request.</p>
        <button class="btn btn-outline" data-action="browse">Explore all work</button>
      </div>`;
}

function homePage(jobs) {
  const cats = state.categories.length ? state.categories : ["Assignment Writing", "Notes Preparation", "Record Writing"];
  return `
    <section class="hero">
      <div>
        <span class="eyebrow">Your campus. Your opportunities.</span>
        <h1>Find the right help.<span>Offer your skills.</span></h1>
        <p class="hero-copy">CampusTask brings students together to find help with college tasks, share useful skills, and discover opportunities in one simple place.</p>
        <div class="hero-buttons">
          <button class="btn btn-primary" data-action="browse">Explore work <span>↗</span></button>
          <button class="btn btn-outline" data-action="post">＋ Post a request</button>
        </div>
        <div class="trust-row">
          <span>Student-to-student marketplace</span>
          <span>Clear budgets</span>
          <span>Simple and organised</span>
        </div>
      </div>
      <div class="hero-visual">
        <div class="hero-image-card">
          <img src="/images/hero-students.jpg" alt="Students studying together" class="hero-img">
          <div class="hero-floating-badge">
            <span class="pulse-dot"></span> <strong>100% Student Verified</strong>
          </div>
          <div class="hero-floating-card">
            <img src="/images/student-notes.jpg" alt="Assignment notes" class="mini-thumb">
            <div>
              <strong>Assignment &amp; Notes Help</strong>
              <small>Fast, peer-to-peer assistance</small>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section-heading">
        <div>
          <span class="eyebrow">Explore categories</span>
          <h2>What can you get help with?</h2>
          <p>Browse student requests or publish a task of your own.</p>
        </div>
        ${link("browse", "Explore all work →")}
      </div>
      <div class="category-grid core-category-grid">
        ${cats.slice(0, 3).map((c, i) => `
          <div class="category-card" data-category="${esc(c)}">
            <div class="category-icon">${icons[i] || "✎"}</div>
            <strong>${esc(c)}</strong>
            <small>Explore opportunities ↗</small>
          </div>
        `).join("")}
      </div>
    </section>

    <section class="promo">
      <div>
        <h2>Ready to get started?</h2>
        <p>Explore requests, compare proposals, and connect with students in your community.</p>
      </div>
      <button class="btn" data-action="browse">Explore work ↗</button>
    </section>
  `;
}

function authPage(mode) {
  const register = mode === "register";
  return `
    <div class="auth-wrap">
      <div class="auth-promo">
        <span class="eyebrow">Your campus. Your community.</span>
        <h1>${register ? "Make your skills count." : "Welcome back to your campus."}</h1>
        <p>${register
          ? "Create your student profile to discover nearby opportunities, connect with other students, and offer your skills."
          : "Sign in to manage your work, proposals, messages, and opportunities."}</p>
      </div>
      <form class="auth-card surface" id="auth-form">
        <h2>${register ? "Create your account" : "Log in"}</h2>
        <p>${register ? "It only takes a few minutes to get started." : "Enter your details to continue."}</p>
        ${register ? `
          <div class="form-grid">
            <div class="field"><label>Full name *</label><input name="name" required minlength="2" autocomplete="name" placeholder="Your name"></div>
            <div class="field"><label>Email address *</label><input name="email" type="email" required autocomplete="email" placeholder="you@example.com"></div>
            <div class="field full"><label>Password * (minimum 8 characters)</label><input name="password" type="password" required minlength="8" autocomplete="new-password" placeholder="Create a password"></div>
            <div class="field"><label>College / institution *</label><input name="college" required placeholder="Your college"></div>
            <div class="field"><label>Course / degree *</label><input name="course" required placeholder="e.g. B.Com"></div>
            <div class="field"><label>State</label><input name="state" placeholder="e.g. Kerala"></div>
            <div class="field"><label>District</label><input name="district" placeholder="e.g. Thrissur"></div>
            <div class="field"><label>Town / location</label><input name="location" placeholder="e.g. Chalakudy"></div>
            <div class="field"><label>Department</label><input name="department" placeholder="e.g. Commerce"></div>
            <div class="field"><label>Semester / year</label><input name="semester" placeholder="e.g. Semester 3"></div>
            <div class="field full"><label>Skills (comma separated)</label><input name="skills" placeholder="Typing, PowerPoint, Notes Writing"></div>
          </div>
        ` : `
          <div class="field" style="margin-bottom:12px"><label>Email address</label><input name="email" type="email" required autocomplete="email" placeholder="you@example.com"></div>
          <div class="field" style="margin-bottom:16px"><label>Password</label><input name="password" type="password" required autocomplete="current-password" placeholder="Your password"></div>
        `}
        <button class="btn btn-primary" type="submit" style="width:100%">${register ? "Create account" : "Log in"} <span>↗</span></button>
        <button class="btn btn-outline" type="button" data-action="google-login" style="width:100%;margin-top:10px">Continue with Google</button>
        <div class="form-note">
          ${register
            ? 'Already have an account? <a href="/login" data-route="login">Log in</a>'
            : '<a href="/forgot-password" data-route="forgot-password">Forgot password?</a> · <a href="/register" data-route="register">Create an account</a>'}
        </div>
      </form>
    </div>
  `;
}

async function browsePage() {
  const params = new URLSearchParams(Object.fromEntries(Object.entries(state.search).filter(([k, v]) => v !== "" && v !== false)));
  const data = await api("/api/jobs?" + params);
  const tabs = [
    ["all", "All"],
    ["requester", "I Want to Make Money"],
    ["provider", "I Want to Complete My Notes / Assignment"]
  ];
  return `
    ${pageHead("Explore student work", "Find students who need help or offer services at your college.")}
    <div class="browse-toolbar">
      <div class="search-row browse-search-row">
        <input id="search-q" class="search-input" value="${esc(state.search.q)}" placeholder="Search titles, skills, subjects, colleges…">
        <button class="btn btn-primary" data-action="search">Search</button>
      </div>
    </div>
    <div class="browse-type-tabs" role="tablist" aria-label="Explore work type">
      ${tabs.map(([key,label]) => `<button type="button" class="browse-type-tab ${state.search.postType === key ? "active" : ""}" data-post-filter="${key}" role="tab" aria-selected="${state.search.postType === key}">${label}</button>`).join("")}
    </div>
    <div class="mobile-filter-row"><button type="button" class="mobile-filter-toggle" data-action="toggle-filters" aria-expanded="false"><span aria-hidden="true">☷</span> Filters</button></div>
    <div class="browse-layout">
      <aside class="filters surface" id="browse-filters">
        <h3>Filter work</h3>
        <div class="filter-fields">
          <div class="field">
            <label>Category</label>
            <select id="f-category">
              <option value="">All categories</option>
              ${[...new Set([...state.categories, "Other"])].map(c => `<option value="${esc(c)}" ${state.search.category === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>College</label>
            <select id="f-college">
              <option value="">All colleges</option>
              ${state.colleges.map(c => `<option value="${esc(c)}" ${state.search.college === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>Location</label>
            <input id="f-location" value="${esc(state.search.location)}" placeholder="Town or district">
          </div>
          <div class="filter-budget-row">
            <div class="field"><label for="f-min">Minimum ₹</label><input id="f-min" type="number" min="0" value="${esc(state.search.minBudget)}" placeholder="0"></div>
            <div class="field"><label for="f-max">Maximum ₹</label><input id="f-max" type="number" min="0" value="${esc(state.search.maxBudget)}" placeholder="Any"></div>
          </div>
          ${state.user ? `<label class="filter-check"><input type="checkbox" id="f-same" ${state.search.sameCollege ? "checked" : ""}> Same college first</label>` : ""}
          <button class="btn btn-primary filter-action" data-action="apply-filters">Apply filters</button>
          <button class="btn btn-ghost filter-action" data-action="clear-filters">Clear filters</button>
        </div>
      </aside>
      <section class="browse-results">
        <div class="results-top">
          <span><strong>${data.total}</strong> opportunities found</span>
          <select id="f-sort">
            <option value="relevant" ${state.search.sort === "relevant" ? "selected" : ""}>Recommended for you</option>
            <option value="newest" ${state.search.sort === "newest" ? "selected" : ""}>Newest first</option>
            <option value="budget-low" ${state.search.sort === "budget-low" ? "selected" : ""}>Price: low to high</option>
            <option value="budget-high" ${state.search.sort === "budget-high" ? "selected" : ""}>Price: high to low</option>
          </select>
        </div>
        <div id="job-results">${jobGrid(data.jobs)}</div>
        ${data.pages > 1 ? `<div class="browse-pagination"><button class="btn btn-outline" data-page="${Math.max(1,data.page-1)}" ${data.page===1?"disabled":""}>Previous</button><span>Page ${data.page} of ${data.pages}</span><button class="btn btn-outline" data-page="${Math.min(data.pages,data.page+1)}" ${data.page===data.pages?"disabled":""}>Next</button></div>` : ""}
      </section>
    </div>
  `;
}

function postModal() {
  if (!state.user) { toast("Please log in before posting."); go("login"); return; }
  showModal("Create a post", `
    <form id="post-form">
      <div class="post-mode-grid">
        <label class="post-mode-card selected" data-mode-card="provider">
          <input type="radio" name="postType" value="provider" checked>
          <span class="post-mode-title">I Want to Make Money</span>
          <span class="post-mode-copy">I can prepare notes, records or provide academic support for other students.</span>
        </label>
        <label class="post-mode-card" data-mode-card="requester">
          <input type="radio" name="postType" value="requester">
          <span class="post-mode-title">I Need Help to Complete My Work</span>
          <span class="post-mode-copy">My notes, assignment or record needs help. I want to find someone to do the work.</span>
        </label>
      </div>
      <div class="field"><label>Title *</label><input name="title" required minlength="4" maxlength="140" placeholder="e.g. I can prepare Business Studies notes"></div>
      <div class="field"><label>Description *</label><textarea name="description" required minlength="15" maxlength="5000" placeholder="Explain the service you offer or the work you need completed."></textarea></div>
      <div class="form-grid">
        <div class="field"><label>Category *</label><select name="category" id="post-category" required>${[...new Set([...state.categories, "Other"])].map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}</select></div>
        <div class="field hidden" id="custom-category-wrap"><label>Enter your category *</label><input name="customCategory" id="custom-category" maxlength="80" placeholder="Type your own category"></div>
        <div class="field"><label>Subject / department</label><input name="subject" placeholder="e.g. Business Studies"></div>
        <div class="field"><label id="post-price-label">Price you charge (₹) *</label><input name="budget" type="number" min="1" max="10000000" required placeholder="500"></div>
        <div class="field"><label id="post-date-label">Expected delivery date *</label><input name="deadline" type="date" min="${new Date().toISOString().slice(0,10)}" required></div>
        <div class="field" id="incomplete-part-wrap" hidden><label>Which part is still incomplete?</label><input name="incompletePart" maxlength="500" placeholder="Describe the unfinished part"></div>
        <div class="field"><label>Maximum proposals *</label><input name="proposalLimit" type="number" min="1" max="6" value="6" required><small class="field-hint">The post closes automatically when this many proposals are received.</small></div>
        <div class="field full"><label>Additional skills (optional)</label><input name="skills" placeholder="Typing, Word, Excel"></div>
        <div class="field full"><label>Attachments (up to 5 files, max 8 MB each)</label><input name="files" type="file" multiple accept=".pdf,.doc,.docx,.txt,.png,.jpg,.jpeg,.webp"></div>
      </div>
      <div class="notice">Use CampusTask for legitimate learning support, tutoring, editing, formatting and documentation. Follow your institution's academic integrity rules.</div>
      <button class="btn btn-primary" style="width:100%" id="publish-post-btn">Publish My Service</button>
    </form>
  `);
  const form = $("#post-form");
  const syncMode = () => {
    const mode = form.querySelector('[name="postType"]:checked')?.value || "provider";
    $$("[data-mode-card]", form).forEach(card => card.classList.toggle("selected", card.dataset.modeCard === mode));
    const requester = mode === "requester";
    $("#incomplete-part-wrap", form).hidden = !requester;
    $("#incomplete-part-wrap input", form).required = requester;
    $("#post-price-label", form).textContent = requester ? "Budget you can pay (₹) *" : "Price you charge (₹) *";
    $("#post-date-label", form).textContent = requester ? "Required completion date *" : "Expected delivery date *";
    $("#publish-post-btn", form).textContent = requester ? "Post My Requirement" : "Publish My Service";
  };
  form.addEventListener("change", e => {
    if (e.target.name === "postType") syncMode();
    if (e.target.id === "post-category") {
      const custom = e.target.value === "Other";
      $("#custom-category-wrap", form).classList.toggle("hidden", !custom);
      $("#custom-category", form).required = custom;
    }
  });
  syncMode();
}

function showModal(title, body) {
  $("#modal-root").innerHTML = `
    <div class="modal-backdrop" data-action="backdrop">
      <section class="modal">
        <div class="modal-head">
          <h2>${title}</h2>
          <button class="modal-close" data-action="close-modal" aria-label="Close">×</button>
        </div>
        ${body}
      </section>
    </div>
  `;
}

async function workPage(jobId) {
  const d = await api("/api/jobs/" + encodeURIComponent(jobId));
  const j = d.job;
  state.currentJob = j;
  const u = state.user, owner = j.owner || {}, isOwner = u && u.id === j.ownerId, assigned = u && u.id === j.assignedTo;
  const breakdown = j.agreedPrice && j.postType !== "provider" ? await api("/api/jobs/" + j.id + "/payment-summary").catch(() => null) : null;
  let action = "";
  const serviceListing = j.postType === "provider";
  if (!u) action = `<button class="btn btn-primary" data-action="login" style="width:100%">Log in to continue</button>`;
  else if (serviceListing && isOwner && j.assignedTo && ["in_progress", "revision_requested"].includes(j.status)) {
    action = `<button class="btn btn-primary" data-action="submit-work" style="width:100%">Submit completed service</button><button class="btn btn-outline" data-action="open-messages" style="width:100%;margin-top:8px">Open Messages</button>`;
  } else if (serviceListing && isOwner && j.status === "submitted_for_review") {
    action = `<span class="pill green">Waiting for requester review</span><button class="btn btn-outline" data-action="open-messages" style="width:100%;margin-top:8px">Open Messages</button>`;
  } else if (serviceListing && assigned && j.status === "submitted_for_review") {
    action = `<button class="btn btn-primary" data-action="review-delivery" style="width:100%">Review completed service</button><button class="btn btn-outline" data-action="open-messages" style="width:100%;margin-top:8px">Open Messages</button>`;
  } else if (serviceListing && assigned && j.status === "in_progress") {
    action = `<button class="btn btn-primary" data-action="open-messages" style="width:100%">Open Messages</button>`;
  } else if (isOwner && (["open", "awaiting_advance"].includes(j.status) || (j.status === "deleted" && (j.proposalCount || 0) > 0))) {
    action = `<button class="btn btn-primary" data-action="view-proposals" style="width:100%">${serviceListing ? "View service requests" : "View proposals"} (${j.proposalCount || 0})</button>${j.status === "open" ? `<button class="btn btn-outline" data-action="edit-job" style="width:100%;margin-top:8px">Edit post</button>` : `<p class="field-hint">This post is closed to new proposals. You can still review the proposals already received.</p>`}`;
  } else if (!isOwner && !["cancelled", "completed", "submitted_for_review"].includes(j.status) && !assigned) {
    action = `<button class="btn btn-primary" data-action="apply-job" style="width:100%">${serviceListing ? "Request this service ↗" : "Submit a proposal ↗"}</button>`;
  } else if (isOwner && j.status === "awaiting_advance") {
    action = `<button class="btn btn-primary" data-action="pay-demo" style="width:100%">Record demo advance</button>`;
  } else if (assigned && ["in_progress", "revision_requested"].includes(j.status)) {
    action = `<button class="btn btn-primary" data-action="submit-work" style="width:100%">Submit deliverables</button>`;
  } else if (isOwner && j.status === "submitted_for_review") {
    action = `<button class="btn btn-primary" data-action="review-delivery" style="width:100%">Review delivery</button>`;
  } else {
    action = `<span class="pill">${esc(j.status.replaceAll("_", " "))}</span>`;
  }

  return `
    ${pageHead("Work details", "Review the request, terms, and student profile before you commit.")}
    <div class="detail-layout">
      <section class="detail-main surface">
        <span class="pill">${esc(j.category)}</span>
        <h1 class="detail-title">${esc(j.title)}</h1>
        <div class="owner-line">
          
          <div>
            <strong>${esc(owner.name)}</strong>
            <small>${esc(owner.college)}</small>
          </div>
        </div>
        <hr style="border:0;border-top:1.5px solid var(--line);margin:22px 0">
        <h3>About this work</h3>
        <p class="detail-copy">${esc(j.description)}</p>
        ${j.postType === "requester" && j.incompletePart ? `<div class="notice"><strong>Still incomplete:</strong> ${esc(j.incompletePart)}</div>` : ""}
        ${j.subject ? `<p><strong>Subject:</strong> ${esc(j.subject)}</p>` : ""}
        <h3>Skills requested</h3>
        <div class="job-tags">${(j.skills || []).map(s => `<span class="tag">${esc(s)}</span>`).join("") || "<span class='tag'>Open to suitable skills</span>"}</div>
        <h3>Attachments</h3>
        ${(j.attachments || []).length
          ? (j.attachments || []).map(f => `<p><a class="text-link" href="${esc(f.url)}" target="_blank" rel="noopener">📎 ${esc(f.name)} ↗</a></p>`).join("")
          : "<p style='color:var(--muted)'>No attachments provided.</p>"}
        ${j.deliverables?.length ? `
          <h3>Submitted deliverables</h3>
          ${j.deliverables.map(f => `<p><a class="text-link" href="${esc(f.url)}" target="_blank" rel="noopener">📦 ${esc(f.name)} ↗</a></p>`).join("")}
          <p>${esc(j.deliveryNote || "")}</p>
        ` : ""}
        <h3>Work status</h3>
        <p><span class="pill">${esc(j.status.replaceAll("_", " "))}</span> ${j.deadline ? "· Deadline " + dateFmt(j.deadline) : ""}</p>
        <p class="work-proposal-capacity"><strong>${Number(j.proposalCount || 0)} / ${Math.min(6, Number(j.proposalLimit || 6))}</strong> proposals received</p>
        ${isOwner && d.proposals ? `
          <h3 id="proposals-heading">Proposals (${d.proposals.length} / ${Number(j.proposalLimit || 6)})</h3>
          ${d.proposals.length ? d.proposals.map(p => `
            <div class="ct-proposal-card" style="margin-bottom:12px">
              <div class="ct-proposal-top">
                ${avatarMarkup(p.freelancer, "ct-conv-avatar")}
                <div class="ct-proposal-user">
                  <strong>${esc(p.freelancer?.name)}</strong>
                  <small>${esc(p.freelancer?.college)}</small>
                </div>
                <span class="job-price">${money(p.price)}</span>
              </div>
              <p style="margin:8px 0">“${esc(p.message)}”</p>
              <small class="ct-proposal-status">Status: ${esc(p.status)} · Submitted ${dateFmt(p.createdAt)} · Due ${dateFmt(p.deliveryDate)}</small>
              ${p.status === "pending" ? `
                <div style="display:flex;gap:8px;margin-top:10px">
                  <button class="btn btn-primary btn-small" data-accept="${p.id}">Accept proposal</button>
                  <button class="btn btn-outline btn-small" data-decline-proposal="${p.id}">Decline</button>
                </div>
              ` : ""}
            </div>
          `).join("") : "<p style='color:var(--muted)'>No proposals received yet.</p>"}
        ` : ""}
        ${u && j.assignedTo && [j.ownerId, j.assignedTo].includes(u.id) ? `
          <h3>Private conversation</h3>
          <button class="btn btn-outline" data-action="open-messages">Open job messages →</button>
        ` : ""}
        ${j.status === "completed" && u && [j.ownerId, j.assignedTo].includes(u.id) ? `
          <h3>Leave a review</h3>
          <button class="btn btn-outline" data-action="review-user">Write a review</button>
        ` : ""}
        <div style="margin-top:24px">
          <button class="btn btn-ghost btn-small" data-action="report-job">Report this request</button>
        </div>
      </section>
      <aside class="detail-side surface">
        <span class="eyebrow">${j.postType === "provider" ? "Service price" : "Budget offered"}</span>
        <div class="price-large">${money(j.agreedPrice || j.budget)} <small>INR</small></div>
        <p style="color:var(--muted);font-size:.85rem">${j.postType === "provider" ? "Price requested by the service provider" : (j.agreedPrice ? "Agreed price" : "Client's posted budget")}</p>
        <hr style="border:0;border-top:1.5px solid var(--line);margin:18px 0">
        <div class="list-row"><span>Deadline</span><strong>${dateFmt(j.deadline)}</strong></div>
        <div class="list-row"><span>${j.postType === "provider" ? "Service requests" : "Proposals"}</span><strong>${j.proposalCount || 0}</strong></div>
        <div class="list-row"><span>Posted</span><strong>${dateFmt(j.createdAt)}</strong></div>
        ${breakdown ? `
          <div class="notice">
            <strong>Payment breakdown (estimate)</strong><br>
            Total: ${money(breakdown.total)}<br>
            Advance: ${money(breakdown.advance)}<br>
            Remaining: ${money(breakdown.remaining)}<br>
            Platform commission: ${money(breakdown.estimatedCommission)}
          </div>
        ` : ""}
        <div style="margin-top:18px">${action}</div>
        ${j.postType !== "provider" ? `<div class="notice" style="margin-top:16px">Payment demo only: no real money is collected or transferred.</div>` : ""}
      </aside>
    </div>
  `;
}

async function dashboardPage() {
  if (!state.user) {
    go("login");
    return "";
  }
  const d = await api("/api/my/work");
  const n = await api("/api/notifications");
  const active = d.assigned.filter(j => !["completed", "cancelled"].includes(j.status));
  const unread = n.notifications.filter(x => !x.read).length;

  return `
    ${pageHead("My Dashboard", `Welcome back, ${esc(state.user.name)}. Manage your work, proposals, and chats.`, `
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn btn-primary" data-action="post">＋ Post a request</button>
        <button class="btn btn-outline" data-action="edit-profile">Edit profile</button>
      </div>
    `)}

    <div class="profile-head surface">
      <div>${avatarMarkup(state.user, "profile-big-avatar")}</div>
      <div>
        <h2>${esc(state.user.name)}</h2>
        <p>${esc(state.user.college)} · ${esc(state.user.course)} · ${esc(state.user.location || "Location not set")}</p>
        <p>${(state.user.skills || []).map(esc).join(" · ") || "Add skills to improve your recommendations."}</p>
      </div>
    </div>

    <div class="dashboard-grid">
      <div class="dash-stat surface"><span>Requests posted</span><strong>${d.posted.length}</strong></div>
      <div class="dash-stat surface"><span>My applications</span><strong>${d.applications.length}</strong></div>
      <div class="dash-stat surface"><span>Active work</span><strong>${active.length}</strong></div>
      <div class="dash-stat surface"><span>Completed jobs</span><strong>${d.assigned.filter(j => j.status === "completed").length}</strong></div>
      <div class="dash-stat surface"><span>Unread notifications</span><strong>${unread}</strong></div>
      <div class="dash-stat surface"><span>College</span><strong style="font-size:1rem;line-height:1.4">${esc(state.user.college)}</strong></div>
    </div>

    <div class="dash-columns">
      <section class="panel surface">
        <div class="panel-head">
          <h3>My Works</h3>
          <button class="btn btn-outline btn-small" data-action="post">＋ Post new</button>
        </div>
        ${d.posted.length ? d.posted.map(j => `
          <div class="list-row">
            <div>
              <strong>${link("work/" + j.id, esc(j.title), "text-link")}</strong>
              <small style="display:block;color:var(--muted)">${j.status === "deleted" ? "Closed · proposal limit reached" : esc(j.status.replaceAll("_", " "))} · ${j.proposalCount} / ${Math.min(6, Number(j.proposalLimit || 6))} proposals · ${money(j.budget)}</small>
            </div>
            <div style="display:flex;gap:6px">
              <button class="btn btn-outline btn-small" data-work="${j.id}">Open</button>
              ${j.status !== "deleted" ? `<button class="btn btn-danger btn-small" data-delete-job="${j.id}">Delete</button>` : ""}
            </div>
          </div>
        `).join("") : "<p style='color:var(--muted)'>You haven't posted any work yet.</p>"}
      </section>

      <section class="panel surface">
        <div class="panel-head">
          <h3>My applications</h3>
          <button class="btn btn-outline btn-small" data-action="browse">Find work</button>
        </div>
        ${d.applications.length ? d.applications.slice(0, 7).map(p => `
          <div class="list-row">
            <div>
              <strong>${esc(p.job?.title || "Removed job")}</strong>
              <small style="display:block;color:var(--muted)">${money(p.price)} · Status: ${esc(p.status)}</small>
            </div>
            <div style="display:flex;gap:6px;align-items:center">
              ${p.job ? link("work/" + p.job.id, "View", "text-link") : ""}
              ${p.status === "pending" ? `${Number(p.editCount || 0) < 1 ? `<button class="btn btn-outline btn-small" data-edit-proposal="${p.id}" data-price="${esc(p.price)}" data-date="${esc(p.deliveryDate || "")}" data-message="${esc(p.message)}">Edit proposal</button>` : '<small style="color:var(--muted)">Edit used</small>'}<button class="btn btn-outline btn-small" data-cancel-proposal="${p.id}">Cancel proposal</button>` : ""}
            </div>
          </div>
        `).join("") : "<p style='color:var(--muted)'>No applications yet. Explore work that matches your skills.</p>"}
      </section>
    </div>

    <section class="panel surface" style="margin-bottom:60px">
      <div class="panel-head">
        <h3>Active work and progress</h3>
        <button class="btn btn-outline btn-small" data-action="earnings">Earnings &amp; transactions</button>
      </div>
      ${active.length ? active.map(j => `
        <div class="list-row">
          <div>
            <strong>${link("work/" + j.id, esc(j.title), "text-link")}</strong>
            <small style="display:block;color:var(--muted)">${esc(j.status.replaceAll("_", " "))} · ${money(j.agreedPrice || j.budget)}</small>
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-outline btn-small" data-work="${j.id}">Manage</button>
            <button class="btn btn-primary btn-small" data-message-job="${j.id}">Open Chat</button>
          </div>
        </div>
      `).join("") : "<p style='color:var(--muted)'>No active assignments yet.</p>"}
    </section>
  `;
}

async function messagesPage() {
  if (!state.user) {
    go("login");
    return "";
  }

  const d = await api("/api/messages");
  const jobs = await api("/api/my/work");

  // Determine accepted active jobs for chat (one conversation entry per accepted job, no duplicates!)
  const activeChatJobs = [...new Map([
    ...jobs.posted.filter(j => j.assignedTo && [j.ownerId, j.assignedTo].includes(state.user.id)),
    ...jobs.assigned.filter(j => j.assignedTo && [j.ownerId, j.assignedTo].includes(state.user.id))
  ].map(j => [j.id, j])).values()];

  const queryJob = new URLSearchParams(location.search).get("job");
  let jobId = queryJob || state.messageJob || "";
  if (!jobId && activeChatJobs.length > 0) {
    jobId = activeChatJobs[0].id;
  }
  state.messageJob = jobId;

  const selectedJob = activeChatJobs.find(j => j.id === jobId) ||
    jobs.posted.find(j => j.id === jobId) ||
    jobs.applications.find(p => p.jobId === jobId)?.job;

  const messages = d.messages.filter(m => m.jobId === jobId);

  const canChat = !!(
    selectedJob &&
    selectedJob.assignedTo &&
    [selectedJob.ownerId, selectedJob.assignedTo].includes(state.user.id)
  );

  const selectedPeer = selectedJob
    ? (selectedJob.ownerId === state.user.id
        ? (selectedJob.freelancer || selectedJob.proposals?.find(p => p.status === "accepted")?.freelancer || selectedJob.proposals?.[0]?.freelancer)
        : selectedJob.owner)
    : null;

  const statusTick = m => {
    if (m.senderId !== state.user.id) return "";
    if (m.readAt) return '<span class="ct-tick read" title="Read">✓✓</span>';
    if (m.deliveredAt) return '<span class="ct-tick delivered" title="Delivered">✓✓</span>';
    return '<span class="ct-tick sent" title="Sent">✓</span>';
  };

  const timeFmt = val => {
    if (!val) return "";
    try {
      const dt = new Date(val);
      return dt.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
    } catch {
      return "";
    }
  };

  // 1. Pending incoming proposals for work I posted (shown directly in left panel)
  const pendingIncomingProposals = [];
  jobs.posted.forEach(j => {
    (j.proposals || []).forEach(p => {
      if (p.status === "pending") {
        pendingIncomingProposals.push({ ...p, job: j });
      }
    });
  });

  // 2. Proposals sent by current user that are still pending
  const pendingSentProposals = jobs.applications.filter(p => p.status === "pending" && p.job);

  // Render Proposal Cards directly for the left panel
  const proposalCardsMarkup = pendingIncomingProposals.map(p => `
    <article class="ct-proposal-card ct-searchable-item" data-peer-search="${esc(((p.freelancer?.name || "") + " " + (p.job?.title || "") + " " + (p.freelancer?.college || "")).toLowerCase())}">
      <div class="ct-proposal-top">
        ${avatarMarkup(p.freelancer, "ct-conv-avatar")}
        <div class="ct-proposal-user">
          <strong>${esc(p.freelancer?.name || "Student")}</strong>
          <small>${esc(p.freelancer?.college || "College not specified")}</small>
        </div>
        <strong class="ct-proposal-price">${money(p.price)}</strong>
      </div>
      <div class="ct-proposal-work-tag">📌 ${p.kind === "service_request" ? "Service request · " : "Work request · "}${esc(p.job?.title || "Work Request")}</div>
      <p>“${esc(p.message || "I can help with this task.")}”</p>
      <div class="ct-proposal-status">
        Due ${dateFmt(p.deliveryDate)} · Received ${dateFmt(p.createdAt)}
      </div>
      <div class="ct-proposal-actions">
        <button class="btn btn-primary btn-small" data-accept="${esc(p.id)}">Accept</button>
        <button class="btn btn-outline btn-small" data-decline-proposal="${esc(p.id)}">Decline</button>
      </div>
    </article>
  `).join("");

  const sentProposalsMarkup = pendingSentProposals.map(p => `
    <article class="ct-proposal-card ct-searchable-item" data-peer-search="${esc(((p.job?.owner?.name || "") + " " + (p.job?.title || "")).toLowerCase())}">
      <div class="ct-proposal-top">
        ${avatarMarkup(p.job?.owner, "ct-conv-avatar")}
        <div class="ct-proposal-user">
          <strong>${esc(p.job?.owner?.name || "Client")}</strong>
          <small>${esc(p.job?.owner?.college || "College not specified")}</small>
        </div>
        <strong class="ct-proposal-price">${money(p.price)}</strong>
      </div>
      <div class="ct-proposal-work-tag">📌 ${p.kind === "service_request" ? "Service request · " : "Work request · "}${esc(p.job?.title || "Work Request")}</div>
      <p>“${esc(p.message || "")}”</p>
      <div class="ct-proposal-status">
        Pending owner review · Due ${dateFmt(p.deliveryDate)}
      </div>
      <div class="ct-proposal-actions">
        <button class="btn btn-outline btn-small" data-cancel-proposal="${esc(p.id)}">Cancel proposal</button>
      </div>
    </article>
  `).join("");

  // 3. Active Conversations List (accepted private chats ONLY, no duplicate bottom list!)
  const conversationItems = activeChatJobs.map(j => {
    const peer = j.ownerId === state.user.id
      ? (j.freelancer || j.proposals?.find(p => p.status === "accepted")?.freelancer || j.proposals?.[0]?.freelancer)
      : j.owner;

    const jobMessages = d.messages.filter(m => m.jobId === j.id).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const latest = jobMessages[0];
    const previewText = latest?.body || (latest?.attachment ? "📎 " + latest.attachment.name : "Private chat available");
    const latestTime = latest ? timeFmt(latest.createdAt) : "";

    return `
      <button
        type="button"
        class="ct-conversation-item ${j.id === jobId ? "active" : ""} ct-searchable-item"
        data-message-job="${esc(j.id)}"
        data-peer-search="${esc(((peer?.name || "") + " " + (j.title || "") + " " + previewText).toLowerCase())}"
      >
        ${avatarMarkup(peer, "ct-conv-avatar")}
        <div class="ct-conv-content">
          <div class="ct-conv-top">
            <strong>${esc(peer?.name || "Student")}</strong>
            <span class="ct-conv-time">${esc(latestTime)}</span>
          </div>
          <span class="ct-conv-job">${esc(j.title)}</span>
          <span class="ct-conv-preview">
            ${esc(previewText)}
          </span>
        </div>
      </button>
    `;
  }).join("");

  // Right-side WhatsApp-style chat panel with reference image colours
  let chatPanel = "";

  if (canChat && selectedJob) {
    const chatMessagesMarkup = messages.map(m => {
      const isMine = m.senderId === state.user.id;
      let attachmentMarkup = "";
      if (m.attachment) {
        const isImg = String(m.attachment.mime || "").toLowerCase().startsWith("image/") || /\.(jpe?g|png|webp|gif)$/i.test(m.attachment.url || m.attachment.name);
        if (isImg) {
          attachmentMarkup = `
            <div class="ct-msg-image-wrap">
              <a href="${esc(m.attachment.url)}" target="_blank" rel="noopener" aria-label="Open image preview">
                <img src="${esc(m.attachment.url)}" alt="${esc(m.attachment.name)}" class="ct-msg-img" loading="lazy" decoding="async">
              </a>
            </div>
          `;
        } else {
          attachmentMarkup = `
            <a href="${esc(m.attachment.url)}" target="_blank" rel="noopener" class="ct-msg-file-pill">
              <span class="ct-file-icon">📄</span>
              <span class="ct-file-meta">
                <strong>${esc(m.attachment.name)}</strong>
                <small>Download attachment ↗</small>
              </span>
            </a>
          `;
        }
      }

      return `
        <div class="ct-message-bubble ${isMine ? "mine" : ""}">
          ${attachmentMarkup}
          <div class="ct-message-text">${esc(m.body || "")}</div>
          <div class="ct-message-meta">
            <span>${timeFmt(m.createdAt)}</span>
            ${m.editedAt ? "<span>(edited)</span>" : ""}
            ${statusTick(m)}
          </div>
          ${isMine ? `
            <div class="ct-msg-actions">
              <button type="button" data-edit-message="${esc(m.id)}" data-body="${esc(m.body || "")}">Edit</button>
              <button type="button" data-delete-message="${esc(m.id)}">Delete</button>
            </div>
          ` : ""}
        </div>
      `;
    }).join("");

    chatPanel = `
      <div class="ct-chat-panel">
        <header class="ct-chat-header">
          <div class="ct-chat-header-left">
            <button class="ct-back-button" data-close-chat aria-label="Back to conversations">←</button>
            <div class="ct-chat-person">
              ${avatarMarkup(selectedPeer, "ct-conv-avatar")}
              <div class="ct-chat-person-meta">
                <div class="ct-chat-person-title">
                  <strong>${esc(selectedPeer?.name || "Student")}</strong>
                  <span class="ct-verified-badge" title="Verified Campus Student">✓</span>
                </div>
                <div class="ct-chat-status-line">
                  <span class="ct-online-indicator"></span>
                  <span>Online · ${esc(selectedPeer?.college || "Campus Student")}</span>
                </div>
              </div>
            </div>
          </div>
          <div class="ct-chat-header-actions">
            <a class="ct-call-pill" href="mailto:${esc(selectedPeer?.email || "")}" title="Send Email / Contact">📞</a>
          </div>
        </header>

        <a class="ct-chat-work-banner" href="/work/${esc(selectedJob.id)}" data-route="work/${esc(selectedJob.id)}">
          <div class="ct-chat-work-info">
            <div class="ct-work-icon-box">📓</div>
            <div>
              <strong>${esc(selectedJob.title)}</strong>
              <small>Agreed ${money(selectedJob.agreedPrice || selectedJob.budget)} · Due ${dateFmt(selectedJob.deadline)}</small>
            </div>
          </div>
          <span class="ct-work-link-arrow">›</span>
        </a>

        <div class="ct-chat-body" id="message-list">
          <div class="ct-date-separator">TODAY</div>
          ${chatMessagesMarkup || `
            <div class="ct-chat-empty-message">
              No messages yet. Send a message to start coordinating!
            </div>
          `}
        </div>

        <div class="ct-chat-compose-wrap">
          <form class="ct-chat-compose" id="message-form" enctype="multipart/form-data">
            <label class="ct-attach-btn" title="Attach file or photo" aria-label="Attach file or photo">
              📎
              <input type="file" name="file" id="ct-chat-file-input" hidden accept="image/*,.pdf,.doc,.docx,.txt">
            </label>
            <button type="button" class="ct-attach-btn ct-camera-btn" data-action="open-chat-camera" title="Take a photo" aria-label="Take a photo">📷</button>
            <input type="file" id="ct-chat-camera-input" accept="image/*" capture="environment" hidden>
            <span id="ct-file-indicator" class="hidden ct-selected-file-chip">
              <span id="ct-file-name"></span>
              <span class="ct-remove-file-btn" data-action="remove-msg-file">✕</span>
            </span>
            <input
              name="body"
              class="ct-chat-input"
              maxlength="2000"
              placeholder="Type a message..."
              autocomplete="off"
            >
            <button class="ct-send-btn" type="submit" aria-label="Send message">➤</button>
          </form>
          <div class="ct-chat-foot">
            ✓ Sent · ✓✓ Delivered · <span style="color:var(--chat-send-green);font-weight:700">✓✓ Read</span>
          </div>
        </div>
      </div>
    `;
  } else {
    chatPanel = `
      <div class="ct-chat-empty">
        <div class="empty-icon">✉</div>
        <h2>Your Messages</h2>
        <p>Select an accepted conversation from the list or review pending proposals to open private chat.</p>
      </div>
    `;
  }

  const isChatOpen = canChat && !!selectedJob;

  return `
    <div class="messages-page">
    <section class="ct-messages-layout ${isChatOpen ? "chat-open" : ""}">
      <!-- Left Panel: Requests and Chat List -->
      <aside class="ct-inbox-panel">
        <div class="ct-inbox-heading">
          <h2>Messages</h2>
          <span>${activeChatJobs.length + pendingIncomingProposals.length}</span>
        </div>

        <div class="ct-search-box">
          <input
            id="ct-message-search"
            type="search"
            placeholder="Search people or tasks…"
            autocomplete="off"
          >
        </div>

        <div class="ct-inbox-scroll">
          ${pendingIncomingProposals.length ? `
            <div class="ct-inbox-section-title">New Service Requests &amp; Proposals</div>
            <div class="ct-request-inbox">
              ${proposalCardsMarkup}
            </div>
          ` : ""}

          ${pendingSentProposals.length ? `
            <div class="ct-inbox-section-title">My Sent Proposals (Pending)</div>
            <div class="ct-request-inbox">
              ${sentProposalsMarkup}
            </div>
          ` : ""}

          <div class="ct-inbox-section-title">Chats</div>
          <div class="ct-conversation-list">
            ${conversationItems || `
              <div class="ct-inbox-empty">
                <p>No active chats yet.</p>
                <small>When a proposal is accepted, private chat will open here.</small>
              </div>
            `}
          </div>
        </div>
      </aside>

      <!-- Right Panel: Selected Private Conversation -->
      <section class="ct-chat-main">
        ${chatPanel}
      </section>
    </section>
    </div>
  `;
}

async function notificationsPage() {
  if (!state.user) {
    go("login");
    return "";
  }
  const d = await api("/api/notifications");
  return `
    ${pageHead("Notifications", "Updates about your proposals, jobs, and messages.", `
      <button class="btn btn-outline" data-action="read-notifications">Mark all as read</button>
    `)}
    <section class="panel surface" style="margin-bottom:60px">
      ${d.notifications.length ? d.notifications.map(n => `
        <div class="notification-item ${n.read ? "" : "unread"}">
          <a href="${esc(n.link || "/dashboard")}" data-route="${esc((n.link || "/dashboard").replace(/^\//, ""))}">
            <strong>${esc(n.title)}</strong>
          </a>
          <p style="margin:5px 0">${esc(n.body)}</p>
          <small>${dateFmt(n.createdAt)} ${n.read ? "" : "· New"}</small>
        </div>
      `).join("") : `
        <div class="empty-state">
          <div class="empty-icon">🔔</div>
          <h3>You're all caught up</h3>
          <p>New activity will show up here.</p>
        </div>
      `}
    </section>
  `;
}

async function earningsPage() {
  if (!state.user) {
    go("login");
    return "";
  }
  const d = await api("/api/earnings");
  return `
    ${pageHead("Earnings & transactions", "Track job values and payment records. Real payouts are not enabled in this local demo.")}
    <div class="notice">${esc(d.notice)}</div>
    <section class="panel surface" style="margin-bottom:60px">
      <h3>Job summary</h3>
      ${d.jobs.length ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Job</th><th>Status</th><th>Agreed price</th><th>Est. commission</th><th>Est. net</th></tr>
            </thead>
            <tbody>
              ${d.jobs.map(j => `
                <tr>
                  <td>${esc(j.title)}</td>
                  <td>${esc(j.status.replaceAll("_", " "))}</td>
                  <td>${money(j.breakdown.total)}</td>
                  <td>${money(j.breakdown.estimatedCommission)}</td>
                  <td>${money(j.breakdown.estimatedFreelancerNet)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      ` : "<p style='color:var(--muted)'>Assigned work will appear here.</p>"}

      <h3 style="margin-top:28px">Payment records</h3>
      ${d.ledger.length ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Reference</th><th>Type</th><th>Amount</th><th>Status</th><th>Date</th></tr>
            </thead>
            <tbody>
              ${d.ledger.map(p => `
                <tr>
                  <td>${esc(p.reference)}</td>
                  <td>${esc(p.type)}</td>
                  <td>${money(p.amount)}</td>
                  <td>${esc(p.status)}</td>
                  <td>${dateFmt(p.createdAt)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      ` : "<p style='color:var(--muted)'>No payment records yet.</p>"}
    </section>
  `;
}

function profileSetupPage() {
  const u = state.user || {};
  return `
    ${pageHead("Set up your profile", "Complete these steps before entering your CampusTask dashboard.")}
    <form class="auth-card surface ct-profile-form" id="profile-setup-form" style="max-width:760px;margin:0 auto 60px">
      <div class="ct-setup-progress" style="display:flex;gap:8px;margin:0 0 22px">
        <span class="ct-setup-step active" data-step-indicator="1" style="flex:1;padding:9px;border-radius:10px;background:var(--primary,#2457d6);color:white;text-align:center">1 · Your details</span>
        <span class="ct-setup-step" data-step-indicator="2" style="flex:1;padding:9px;border-radius:10px;background:var(--surface-2,#eef1f6);text-align:center">2 · College details</span>
      </div>
      <section data-setup-step="1">
        <h2 style="margin-bottom:6px">About you</h2><p style="color:var(--muted);margin-bottom:18px">Tell other students who you are and where you are from.</p>
        <div class="form-grid">
          <div class="field full"><label>Full name *</label><input name="name" value="${esc(u.name || "")}" required minlength="2" autocomplete="name" placeholder="Your full name"></div>
          <div class="field"><label>Place / Town *</label><input name="location" value="${esc(u.location || "")}" required placeholder="e.g. Chalakudy"></div>
          <div class="field"><label>District</label><input name="district" value="${esc(u.district || "")}" placeholder="e.g. Thrissur"></div>
          <div class="field full"><label>State</label><input name="state" value="${esc(u.state || "")}" placeholder="e.g. Kerala"></div>
        </div>
        <div style="display:flex;justify-content:flex-end;margin-top:22px"><button type="button" class="btn btn-primary" data-action="profile-next">Next step →</button></div>
      </section>
      <section data-setup-step="2" hidden>
        <h2 style="margin-bottom:6px">Your college</h2><p style="color:var(--muted);margin-bottom:18px">Add your institution and course details.</p>
        <div class="form-grid">
          <div class="field full"><label>College / Institution *</label><input name="college" value="${esc(u.college && u.college !== "Not added" ? u.college : "")}" required placeholder="Your college name"></div>
          <div class="field"><label>Course / Degree (optional)</label><input name="course" value="${esc(u.course && u.course !== "Not added" ? u.course : "")}" placeholder="e.g. B.Com"></div>
          <div class="field"><label>Department</label><input name="department" value="${esc(u.department || "")}" placeholder="e.g. Commerce"></div>
          <div class="field"><label>Semester / Year</label><input name="semester" value="${esc(u.semester || "")}" placeholder="e.g. Semester 3"></div>
          <div class="field full"><label>Skills (optional)</label><input name="skills" value="${esc((u.skills || []).join(", "))}" placeholder="Typing, Notes Writing, PowerPoint"></div>
          <div class="field full"><label>Short bio (optional)</label><textarea name="bio" maxlength="600" placeholder="Tell the campus community about your skills…">${esc(u.bio || "")}</textarea></div>
        </div>
        <div style="display:flex;justify-content:space-between;gap:12px;margin-top:22px"><button type="button" class="btn btn-outline" data-action="profile-back">← Back</button><button type="submit" class="btn btn-primary">Save &amp; continue to Dashboard</button></div>
      </section>
    </form>
  `;
}

async function profilePage() {
  if (!state.user) {
    go("login");
    return "";
  }
  const u = state.user;
  return `
    ${pageHead("Edit your profile", "Keep your college details and profile photo up to date.")}
    <form class="auth-card surface ct-profile-form" id="profile-form" style="max-width:760px;margin:0 auto 60px">
      <section class="ct-profile-photo-section">
        <div id="profile-photo-preview">
          ${avatarMarkup(u, "ct-profile-avatar")}
        </div>
        <div class="ct-profile-photo-copy">
          <strong>Profile photo</strong>
          <small>Add a photo so other students can recognise your profile across CampusTask.</small>
          <div class="ct-profile-photo-actions">
            <button type="button" class="btn btn-outline btn-small" data-action="take-photo">📸 Take photo</button>
            <label class="btn btn-outline btn-small">
              📁 Upload photo
              <input id="profile-upload-input" type="file" accept="image/png,image/jpeg,image/webp" hidden>
            </label>
            <button type="button" class="btn btn-danger btn-small" data-action="delete-avatar" ${u.avatar ? "" : "disabled"}>Delete photo</button>
          </div>
          <input id="profile-camera-input" type="file" accept="image/*" capture="user" hidden>
        </div>
      </section>

      <div class="form-grid">
        <div class="field"><label>Full name *</label><input name="name" value="${esc(u.name)}" required></div>
        <div class="field"><label>College / institution *</label><input name="college" value="${esc(u.college)}" required></div>
        <div class="field"><label>Course / degree *</label><input name="course" value="${esc(u.course)}" required></div>
        <div class="field"><label>Department</label><input name="department" value="${esc(u.department)}"></div>
        <div class="field"><label>State</label><input name="state" value="${esc(u.state)}"></div>
        <div class="field"><label>District</label><input name="district" value="${esc(u.district)}"></div>
        <div class="field"><label>Town / location</label><input name="location" value="${esc(u.location)}"></div>
        <div class="field"><label>Semester / year</label><input name="semester" value="${esc(u.semester)}"></div>
        <div class="field full"><label>Skills (comma separated)</label><input name="skills" value="${esc((u.skills || []).join(", "))}" placeholder="e.g. Assignment Writing, Notes Preparation, Typing"></div>
        <div class="field full"><label>Short bio</label><textarea name="bio" maxlength="600" placeholder="Tell the campus community about your skills and services…">${esc(u.bio)}</textarea></div>
      </div>
      <button class="btn btn-primary" type="submit">Save profile</button>
    </form>
  `;
}

function openCameraModal() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $("#profile-camera-input")?.click();
    return;
  }

  showModal("Take a profile photo", `
    <div class="ct-camera-modal-content">
      <div class="ct-camera-view-wrap">
        <video id="ct-camera-video" autoplay playsinline></video>
        <canvas id="ct-camera-canvas" style="display:none"></canvas>
      </div>
      <div class="ct-camera-actions">
        <button type="button" class="btn btn-outline" data-action="close-modal">Cancel</button>
        <button type="button" class="btn btn-primary" id="ct-snap-btn">📸 Snap Photo</button>
      </div>
    </div>
  `);

  const video = $("#ct-camera-video");
  let stream = null;

  navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 640 } } })
    .then(s => {
      stream = s;
      if (video) video.srcObject = s;
    })
    .catch(err => {
      console.warn("Direct camera access failed, falling back to camera input", err);
      $("#modal-root").innerHTML = "";
      $("#profile-camera-input")?.click();
    });

  const stopStream = () => {
    if (stream) stream.getTracks().forEach(t => t.stop());
  };

  const snapBtn = $("#ct-snap-btn");
  if (snapBtn) {
    snapBtn.addEventListener("click", () => {
      if (!video) return;
      const canvas = $("#ct-camera-canvas");
      canvas.width = video.videoWidth || 480;
      canvas.height = video.videoHeight || 480;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(blob => {
        stopStream();
        $("#modal-root").innerHTML = "";
        if (!blob) return;
        const file = new File([blob], "camera-profile-" + Date.now() + ".jpg", { type: "image/jpeg" });
        state.pendingAvatarFile = file;
        const preview = $("#profile-photo-preview");
        if (preview) {
          preview.innerHTML = `<img class="ct-profile-avatar ct-avatar-image" src="${URL.createObjectURL(blob)}" alt="Profile photo preview">`;
        }
        toast("Photo captured! Click 'Save profile' to keep it.");
      }, "image/jpeg", 0.9);
    });
  }

  const modalClose = $("#modal-root");
  const observer = new MutationObserver(() => {
    if (!$("#ct-camera-video")) {
      stopStream();
      observer.disconnect();
    }
  });
  observer.observe(modalClose, { childList: true });
}

async function adminPage() {
  if (!state.user || state.user.role !== "admin") {
    return `
      ${pageHead("Admin access", "Administrator access is restricted.")}
      <div class="notice">Sign in with an administrator account configured through environment variables.</div>
    `;
  }
  const d = await api("/api/admin/overview");
  return `
    ${pageHead("Admin dashboard", "Review platform activity, moderate users, and configure commission.")}
    <div class="dashboard-grid">
      <div class="dash-stat surface"><span>Users</span><strong>${d.stats.users}</strong></div>
      <div class="dash-stat surface"><span>Total jobs</span><strong>${d.stats.jobs}</strong></div>
      <div class="dash-stat surface"><span>Open jobs</span><strong>${d.stats.openJobs}</strong></div>
    </div>
    <section class="panel surface" style="margin-bottom:20px">
      <h3>Platform commission</h3>
      <form id="commission-form" style="display:flex;gap:10px;align-items:end;flex-wrap:wrap">
        <div class="field" style="margin:0">
          <label>Commission percentage (0–30)</label>
          <input name="commissionPercent" type="number" min="0" max="30" step=".5" value="${esc(d.settings.commissionPercent)}" required>
        </div>
        <button class="btn btn-primary">Save settings</button>
      </form>
    </section>
    <section class="panel surface" style="margin-bottom:60px">
      <h3>Users</h3>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>Name</th><th>Email</th><th>College</th><th>Status</th><th>Action</th></tr>
          </thead>
          <tbody>
            ${d.users.map(u => `
              <tr>
                <td>${esc(u.name)}</td>
                <td>${esc(u.email)}</td>
                <td>${esc(u.college)}</td>
                <td>${u.isSuspended ? "Suspended" : "Active"}</td>
                <td>
                  ${u.id === state.user.id
                    ? "Current admin"
                    : `<button class="btn btn-outline btn-small" data-suspend="${u.id}" data-suspended="${!u.isSuspended}">${u.isSuspended ? "Unsuspend" : "Suspend"}</button>`}
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

async function legalPage(which) {
  const content = which === "privacy"
    ? ["Privacy overview", "CampusTask stores account and work information needed to run the student marketplace.", "Private information such as email addresses, messages, and uploaded files are restricted to authorized students. Public profiles show limited information."]
    : which === "terms"
    ? ["Terms of use", "Use CampusTask respectfully and only for legitimate tutoring, editing, formatting, note preparation, and permitted academic support. Plagiarism and prohibited cheating are strictly disallowed.", "Budgets, deadlines, and revisions should be agreed before work begins."]
    : ["Community guidelines", "Be respectful and honest in your profiles and proposals. Do not post scams or inappropriate content.", "Protect your account and notify administrators of any suspicious activity."];

  return `
    ${pageHead(content[0], "Important information for the CampusTask community.")}
    <section class="panel surface" style="max-width:850px;margin:0 auto 60px;padding:30px">
      <p style="margin-bottom:16px">${esc(content[1])}</p>
      <p>${esc(content[2])}</p>
    </section>
  `;
}

function stopMessagesRealtime() {
  if (messagesEventSource) {
    messagesEventSource.close();
    messagesEventSource = null;
  }
}

function startMessagesRealtime() {
  if (!state.user || messagesEventSource || !("EventSource" in window)) return;
  messagesEventSource = new EventSource("/api/messages/events", { withCredentials: true });
  messagesEventSource.addEventListener("message-change", async event => {
    let payload = {};
    try { payload = JSON.parse(event.data || "{}"); } catch (_) {}
    if (state.route !== "messages") {
      toast("You received a new message. Open Messages to view it.");
      return;
    }
    if (realtimeRefreshRunning) {
      realtimeRefreshPending = true;
      return;
    }
    realtimeRefreshRunning = true;
    try {
      const input = $("#message-form [name=body]");
      const draft = input ? input.value : "";
      const chatBody = $("#message-list");
      const wasNearBottom = !chatBody || chatBody.scrollHeight - chatBody.scrollTop - chatBody.clientHeight < 120;
      const activeJob = state.messageJob;
      if (payload.jobId && activeJob && payload.jobId !== activeJob) { await renderRoute(); }
      else { await renderRoute(); }
      const refreshedInput = $("#message-form [name=body]");
      if (refreshedInput && draft) { refreshedInput.value = draft; refreshedInput.focus(); }
      const refreshedBody = $("#message-list");
      if (refreshedBody && wasNearBottom) refreshedBody.scrollTop = refreshedBody.scrollHeight;
      if (payload.jobId && payload.jobId !== state.messageJob) toast("You received a new message.");
    } catch (error) {
      console.warn("Could not refresh the chat after a realtime message event:", error);
    } finally {
      realtimeRefreshRunning = false;
      if (realtimeRefreshPending) {
        realtimeRefreshPending = false;
        const source = messagesEventSource;
        if (source && source.readyState === EventSource.OPEN) {
          // One follow-up refresh handles any events received during the current render.
          source.dispatchEvent(new MessageEvent("message-change", { data: "{}" }));
        }
      }
    }
  });
  messagesEventSource.onerror = () => {
    // EventSource automatically reconnects. Messages still load on opening the page.
  };
}

async function renderRoute() {
  const app = $("#app");
  app.innerHTML = '<section class="loading-screen"><div class="spinner"></div><p>Loading your workspace…</p></section>';
  let path = decodeURIComponent(location.pathname).replace(/^\/+|\/+$/g, "");
  state.route = path.split("/")[0] || "home";
  document.body.classList.toggle("messages-route", state.route === "messages");
  if (state.user && !profileIsComplete(state.user) && !["profile-setup", "reset-password"].includes(path)) {
    history.replaceState({}, "", "/profile-setup");
    path = "profile-setup";
  }

  try {
    if (!path) path = "home";
    if (path === "register" && !state.publicSignupEnabled) {
      go("login");
      return;
    }
    if (path === "login" || path === "register") app.innerHTML = authPage(path);
    else if (path === "home") {
      const d = await api("/api/jobs?sort=" + (state.user ? "relevant" : "newest"));
      app.innerHTML = homePage(d.jobs);
    }
    else if (path === "browse") app.innerHTML = await browsePage();
    else if (path === "dashboard") app.innerHTML = await dashboardPage();
    else if (path === "messages") {
      app.innerHTML = await messagesPage();
      setTimeout(() => {
        const chatBody = $("#message-list");
        if (chatBody) chatBody.scrollTop = chatBody.scrollHeight;
      }, 60);
    }
    else if (path === "notifications") app.innerHTML = await notificationsPage();
    else if (path === "earnings") app.innerHTML = await earningsPage();
    else if (path === "profile-setup") app.innerHTML = profileSetupPage();
    else if (path === "profile") app.innerHTML = await profilePage();
    else if (path === "admin") app.innerHTML = await adminPage();
    else if (path === "forgot-password") {
      app.innerHTML = `
        ${pageHead("Reset your password", "Enter your account email. We’ll send a secure reset link if the account exists.")}
        <form id="forgot-form" class="auth-card surface" style="max-width:480px;margin:0 auto 70px">
          <div class="field"><label>Email address</label><input name="email" type="email" required autocomplete="email"></div>
          <button class="btn btn-primary" style="width:100%;margin-top:14px">Send reset email</button>
          <p class="form-note">If you do not receive the email, check Spam and contact your campus administrator.</p>
        </form>
      `;
    }
    else if (path === "reset-password") {
      app.innerHTML = `
        ${pageHead("Choose a new password", "Enter a new password for your CampusTask account.")}
        <form id="reset-form" class="auth-card surface" style="max-width:480px;margin:0 auto 70px">
          <div class="field"><label>New password</label><input name="password" type="password" minlength="8" required autocomplete="new-password"></div>
          <button class="btn btn-primary" style="width:100%;margin-top:14px">Update password</button>
        </form>
      `;
    }
    else if (path.startsWith("work/")) app.innerHTML = await workPage(path.slice(5));
    else if (path === "privacy" || path === "terms" || path === "guidelines") app.innerHTML = await legalPage(path);
    else {
      app.innerHTML = `
        ${pageHead("Page not found", "We couldn't find that page.")}
        <button class="btn btn-primary" data-action="home">Back to home</button>
      `;
    }
  } catch (e) {
    app.innerHTML = `
      <section class="empty-state">
        <h2>We couldn't load this page</h2>
        <p>${esc(e.message)}</p>
        <button class="btn btn-primary" data-action="home">Back to home</button>
      </section>
    `;
  }

  updateHeader();
  if (state.user) startMessagesRealtime();
  else stopMessagesRealtime();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function updateHeader() {
  const logged = !!state.user;
  $$(".auth-link").forEach(x => x.classList.toggle("hidden", !logged));
  $("#login-btn")?.classList.toggle("hidden", logged);
  $("#signup-btn")?.classList.toggle("hidden", logged || !state.publicSignupEnabled);
  $("#account-btn")?.classList.toggle("hidden", !logged);

  if (logged) {
    const accountBtn = $("#account-btn");
    if (accountBtn) {
      accountBtn.innerHTML = state.user.avatar
        ? `<img class="ct-header-avatar" src="${esc(avatarUrl(state.user.avatar))}" alt="Profile" style="width:100%;height:100%;object-fit:cover;border-radius:inherit">`
        : esc(initials(state.user.name));
      accountBtn.title = state.user.name;
    }
    $("#notification-dot")?.classList.toggle("hidden", false);
  }

  $$(".desktop-nav a").forEach(a => {
    a.classList.toggle("active", a.dataset.route === state.route);
  });
  $$(".mobile-bottom-nav a").forEach(a => {
    const route = (a.dataset.route || "").split("/")[0];
    const active = route === state.route || (state.route.startsWith("work") && route === "browse");
    a.classList.toggle("active", active);
    if (active) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
}

function syncRoute() {
  let p = location.pathname.replace(/^\/+|\/+$/g, "");
  state.route = p.split("/")[0] || "home";
  renderRoute();
}

function formObject(form) {
  return Object.fromEntries(new FormData(form).entries());
}

/* Event Listeners */

// Search in Messages (filters students, work titles, and message previews)
document.addEventListener("input", e => {
  if (e.target.id !== "ct-message-search") return;
  const q = e.target.value.trim().toLowerCase();
  document.querySelectorAll(".ct-searchable-item").forEach(row => {
    row.style.display = (!q || (row.dataset.peerSearch || "").includes(q)) ? "" : "none";
  });
});

// File input changes: Profile photos and Chat attachments
document.addEventListener("change", e => {
  if (["profile-camera-input", "profile-upload-input"].includes(e.target.id)) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      toast("Choose a JPG, PNG, or WEBP image.", true);
      e.target.value = "";
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast("Profile photo must be 5 MB or smaller.", true);
      e.target.value = "";
      return;
    }
    state.pendingAvatarFile = file;
    const preview = $("#profile-photo-preview");
    if (preview) {
      preview.innerHTML = `<img class="ct-profile-avatar ct-avatar-image" src="${URL.createObjectURL(file)}" alt="Profile photo preview">`;
    }
    toast("Photo selected! Click 'Save profile' to keep it.");
  }

  if (["ct-chat-file-input", "ct-chat-camera-input"].includes(e.target.id)) {
    const file = e.target.files?.[0];
    const chip = $("#ct-file-indicator");
    const nameEl = $("#ct-file-name");
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      toast("File must be 8 MB or smaller.", true);
      e.target.value = "";
      state.pendingChatFile = null;
      return;
    }
    if (e.target.id === "ct-chat-camera-input") {
      if (!file.type.startsWith("image/")) {
        toast("Please choose an image from the camera.", true);
        e.target.value = "";
        return;
      }
      state.pendingChatFile = file;
    } else {
      state.pendingChatFile = null;
    }
    if (chip && nameEl) {
      nameEl.textContent = (file.type.startsWith("image/") ? "🖼️ " : "📎 ") + file.name;
      chip.classList.remove("hidden");
    }
  }
});

// Click handlers
document.addEventListener("click", async e => {
  const openWork = e.target.closest("[data-open-work]");
  if (openWork) {
    if (e.target.closest("a[data-route]")) return;
    go("work/" + openWork.dataset.openWork);
    return;
  }

  const routeEl = e.target.closest("[data-route]");
  if (routeEl) {
    e.preventDefault();
    const r = routeEl.dataset.route || "home";
    document.querySelector(".topbar")?.classList.remove("mobile-nav-open");
    document.querySelector("#mobile-menu-btn")?.setAttribute("aria-expanded", "false");
    go(r);
    return;
  }

  const cat = e.target.closest("[data-category]");
  if (cat) {
    state.search.category = cat.dataset.category;
    go("browse");
    return;
  }

  const postFilter = e.target.closest("[data-post-filter]");
  if (postFilter) {
    state.search.postType = postFilter.dataset.postFilter || "all";
    renderRoute();
    return;
  }

  const page = e.target.closest("[data-page]");
  if (page) {
    try {
      const params = new URLSearchParams({ ...state.search, page: page.dataset.page });
      const d = await api("/api/jobs?" + params);
      $("#job-results").innerHTML = jobGrid(d.jobs);
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }

  // Accept Proposal
  const accept = e.target.closest("[data-accept]");
  if (accept) {
    const p = accept.dataset.accept;
    if (!confirm("Select this student for the work?")) return;
    try {
      const res = await api("/api/proposals/" + p + "/accept", { method: "POST", body: { advancePercent: 30 } });
      toast("Proposal accepted! Private chat is now open.");
      if (res.job) state.messageJob = res.job.id;
      await renderRoute();
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }

  // Decline Proposal
  const decline = e.target.closest("[data-decline-proposal]");
  if (decline) {
    if (!confirm("Decline this proposal? It will be removed from your inbox.")) return;
    try {
      await api("/api/proposals/" + decline.dataset.declineProposal + "/decline", { method: "POST", body: {} });
      toast("Proposal declined.");
      await renderRoute();
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }

  const work = e.target.closest("[data-work]");
  if (work) {
    go("work/" + work.dataset.work);
    return;
  }

  // Open Message Chat for a job
  const msgjob = e.target.closest("[data-message-job]");
  if (msgjob) {
    state.messageJob = msgjob.dataset.messageJob;
    history.pushState({}, "", "/messages?job=" + state.messageJob);
    renderRoute();
    return;
  }

  // Back button / close chat on mobile
  const closeChat = e.target.closest("[data-close-chat]");
  if (closeChat) {
    state.messageJob = "";
    history.pushState({}, "", "/messages");
    renderRoute();
    return;
  }

  const deleteJob = e.target.closest("[data-delete-job]");
  if (deleteJob) {
    if (!confirm("Delete this work post?")) return;
    try {
      await api("/api/jobs/" + deleteJob.dataset.deleteJob, { method: "DELETE" });
      toast("Work post deleted.");
      renderRoute();
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }

  const editMsg = e.target.closest("[data-edit-message]");
  if (editMsg) {
    const body = prompt("Edit your message (15-minute edit window):", editMsg.dataset.body || "");
    if (body === null) return;
    try {
      await api("/api/messages/" + editMsg.dataset.editMessage, { method: "PATCH", body: { body } });
      renderRoute();
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }

  const delMsg = e.target.closest("[data-delete-message]");
  if (delMsg) {
    if (!confirm("Delete this message?")) return;
    try {
      await api("/api/messages/" + delMsg.dataset.deleteMessage, { method: "DELETE" });
      toast("Message deleted.");
      renderRoute();
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }

  const editProposal = e.target.closest("[data-edit-proposal]");
  if (editProposal) {
    showModal("Edit your proposal (one edit allowed)", `
      <form id="edit-proposal-form" data-proposal="${editProposal.dataset.editProposal}">
        <div class="field"><label>Your proposed price (₹) *</label><input name="price" type="number" min="1" max="10000000" value="${esc(editProposal.dataset.price)}" required></div>
        <div class="field"><label>Proposed delivery date</label><input name="deliveryDate" type="date" value="${esc(editProposal.dataset.date)}"></div>
        <div class="field"><label>Proposal message *</label><textarea name="message" minlength="10" maxlength="2000" required>${esc(editProposal.dataset.message)}</textarea></div>
        <p class="field-hint">You can edit this proposal only once. After saving, it cannot be edited again.</p>
        <button class="btn btn-primary" style="width:100%;margin-top:14px">Save proposal changes</button>
      </form>
    `);
    return;
  }

  const cancelP = e.target.closest("[data-cancel-proposal]");
  if (cancelP) {
    if (!confirm("Cancel this proposal?")) return;
    try {
      await api("/api/proposals/" + cancelP.dataset.cancelProposal + "/cancel", { method: "POST", body: {} });
      toast("Proposal cancelled.");
      renderRoute();
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }

  const suspend = e.target.closest("[data-suspend]");
  if (suspend) {
    try {
      await api("/api/admin/users/" + suspend.dataset.suspend, { method: "PATCH", body: { suspended: suspend.dataset.suspended === "true" } });
      toast("User status updated.");
      renderRoute();
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }

  const act = e.target.closest("[data-action]")?.dataset.action;
  if (!act) return;

  if (act === "profile-next" || act === "profile-back") {
    const form = $("#profile-setup-form");
    if (!form) return;
    const current = form.querySelector('[data-setup-step]:not([hidden])');
    if (act === "profile-next") {
      const required = [...current.querySelectorAll("[required]")];
      const invalid = required.find(field => !field.checkValidity());
      if (invalid) { invalid.reportValidity(); return; }
    }
    const nextStep = act === "profile-next" ? "2" : "1";
    form.querySelectorAll("[data-setup-step]").forEach(panel => panel.hidden = panel.dataset.setupStep !== nextStep);
    form.querySelectorAll("[data-step-indicator]").forEach(item => {
      const active = item.dataset.stepIndicator === nextStep;
      item.classList.toggle("active", active);
      item.style.background = active ? "var(--primary,#2457d6)" : "var(--surface-2,#eef1f6)";
      item.style.color = active ? "white" : "inherit";
    });
    return;
  }

  try {
    if (act === "mobile-menu") {
      const bar = document.querySelector(".topbar");
      const button = document.querySelector("#mobile-menu-btn");
      const opened = bar?.classList.toggle("mobile-nav-open");
      button?.setAttribute("aria-expanded", opened ? "true" : "false");
      return;
    }
    if (act === "home") go("home");
    else if (act === "browse") go("browse");
    else if (act === "google-login") {
      const cfg = state.supabase || await api("/api/auth/config");
      if (!cfg.url) throw new Error("Supabase Auth is not configured on the server.");
      const redirect = location.origin + "/auth/callback";
      location.href = cfg.url.replace(/\/$/, "") + "/auth/v1/authorize?provider=google&redirect_to=" + encodeURIComponent(redirect);
    }
    else if (act === "login") go("login");
    else if (act === "register") go("register");
    else if (act === "dashboard") go("dashboard");
    else if (act === "messages") go("messages");
    else if (act === "notifications") go("notifications");
    else if (act === "earnings") go("earnings");
    else if (act === "account") {
      showModal("Your Account", `
        <div class="profile-head" style="padding:10px 0">
          <div>${avatarMarkup(state.user, "profile-big-avatar")}</div>
          <div>
            <h3>${esc(state.user.name)}</h3>
            <p style="color:var(--muted);font-size:.88rem">${esc(state.user.college)}</p>
          </div>
        </div>
        <div style="display:grid;gap:9px;margin-top:16px">
          <button class="btn btn-outline" data-action="dashboard">Dashboard</button>
          <button class="btn btn-outline" data-action="edit-profile">Edit profile</button>
          ${state.user.role === "admin" ? '<button class="btn btn-outline" data-action="admin">Admin dashboard</button>' : ""}
          <button class="btn btn-outline" data-action="earnings">Earnings &amp; transactions</button>
          <button class="btn btn-danger" data-action="logout">Log out</button>
        </div>
      `);
    }
    else if (act === "post") postModal();
    else if (act === "close-modal") $("#modal-root").innerHTML = "";
    else if (act === "logout") {
      await api("/api/auth/logout", { method: "POST" });
      state.user = null;
      $("#modal-root").innerHTML = "";
      toast("You have logged out.");
      go("home");
    }
    else if (act === "edit-profile") go("profile");
    else if (act === "take-photo") openCameraModal();
    else if (act === "open-chat-camera") $("#ct-chat-camera-input")?.click();
    else if (act === "delete-avatar") {
      if (!confirm("Delete your profile photo?")) return;
      const d = await api("/api/profile/avatar", { method: "DELETE" });
      state.user = d.user;
      state.pendingAvatarFile = null;
      toast("Profile photo deleted.");
      renderRoute();
    }
    else if (act === "remove-msg-file") {
      const fi = $("#ct-chat-file-input");
      const cameraFi = $("#ct-chat-camera-input");
      if (fi) fi.value = "";
      if (cameraFi) cameraFi.value = "";
      state.pendingChatFile = null;
      $("#ct-file-indicator")?.classList.add("hidden");
    }
    else if (act === "admin") go("admin");
    else if (act === "apply-filters") {
      state.search.category = $("#f-category")?.value || "";
      state.search.college = $("#f-college")?.value || "";
      state.search.location = $("#f-location")?.value || "";
      state.search.minBudget = $("#f-min")?.value || "";
      state.search.maxBudget = $("#f-max")?.value || "";
      state.search.sameCollege = $("#f-same")?.checked || false;
      state.search.sort = $("#f-sort")?.value || "relevant";
      renderRoute();
    }
    else if (act === "clear-filters") {
      state.search = { q: "", category: "", college: "", location: "", minBudget: "", maxBudget: "", sort: "relevant", sameCollege: false, postType: "all" };
      renderRoute();
    }
    else if (act === "search") {
      state.search.q = $("#search-q")?.value || "";
      state.search.sort = $("#f-sort")?.value || "relevant";
      renderRoute();
    }
    else if (act === "view-proposals") {
      document.querySelector("#proposals-heading")?.scrollIntoView({ behavior: "smooth" });
    }
    else if (act === "apply-job") {
      const j = state.currentJob;
      showModal(j.postType === "provider" ? "Request this service" : "Submit a proposal", `
        <form id="apply-form" data-job="${j.id}">
          <p style="color:var(--muted);margin-bottom:14px">${j.postType === "provider" ? "Send a request to the service provider for" : "Propose a price and delivery date for"} <strong>${esc(j.title)}</strong>.</p>
          <div class="field"><label>${j.postType === "provider" ? "Price offered by provider (₹)" : "Your proposed price (₹)"} *</label><input name="price" type="number" min="1" max="10000000" value="${esc(j.budget)}" required></div>
          <div class="field"><label>Proposed delivery date</label><input name="deliveryDate" type="date" min="${new Date().toISOString().slice(0, 10)}"></div>
          <div class="field"><label>Proposal message *</label><textarea name="message" minlength="10" maxlength="2000" required placeholder="Describe your relevant skills, approach, and availability…"></textarea></div>
          <button class="btn btn-primary" style="width:100%;margin-top:14px">Send proposal</button>
        </form>
      `);
    }
    else if (act === "pay-demo") {
      if (!confirm("This records a simulated demo advance only. No real money will be collected or transferred. Continue?")) return;
      const d = await api("/api/jobs/" + state.currentJob.id + "/pay-advance-demo", { method: "POST", body: {} });
      toast(d.message);
      renderRoute();
    }
    else if (act === "submit-work") {
      showModal("Submit deliverables", `
        <form id="submit-form" data-job="${state.currentJob.id}">
          <div class="field"><label>Delivery note</label><textarea name="note" placeholder="Summarize what you've completed…"></textarea></div>
          <div class="field"><label>Files (up to 5, 8 MB each)</label><input type="file" name="files" multiple accept=".pdf,.doc,.docx,.txt,.png,.jpg,.jpeg,.webp"></div>
          <button class="btn btn-primary" style="width:100%;margin-top:14px">Submit for review</button>
        </form>
      `);
    }
    else if (act === "review-delivery") {
      showModal("Review submitted work", `
        <p>Review the deliverables before choosing an action.</p>
        <div class="notice">Approving marks the job complete. This local demo does not release real funds.</div>
        <div style="display:flex;gap:10px;margin-top:14px">
          <button class="btn btn-primary" data-review-action="approve" style="flex:1">Approve work</button>
          <button class="btn btn-outline" data-review-action="revision" style="flex:1">Request revision</button>
        </div>
      `);
    }
    else if (act === "open-messages") {
      state.messageJob = state.currentJob.id;
      go("messages");
    }
    else if (act === "review-user") {
      showModal("Review this completed job", `
        <form id="review-form" data-job="${state.currentJob.id}">
          <div class="field"><label>Rating</label><select name="rating"><option value="5">5 — Excellent</option><option value="4">4 — Good</option><option value="3">3 — Okay</option><option value="2">2 — Poor</option><option value="1">1 — Very poor</option></select></div>
          <div class="field"><label>Comment</label><textarea name="comment" maxlength="800" placeholder="Share a helpful, respectful review."></textarea></div>
          <button class="btn btn-primary" style="width:100%;margin-top:14px">Submit review</button>
        </form>
      `);
    }
    else if (act === "report-job") {
      showModal("Report a work request", `
        <form id="report-form" data-job="${state.currentJob.id}">
          <div class="field"><label>What's the issue?</label><textarea name="reason" minlength="5" required placeholder="Describe the concern…"></textarea></div>
          <button class="btn btn-primary" style="width:100%;margin-top:14px">Submit report</button>
        </form>
      `);
    }
    else if (act === "read-notifications") {
      await api("/api/notifications/read-all", { method: "POST" });
      toast("Notifications marked as read.");
      renderRoute();
    }
  } catch (err) {
    toast(err.message, true);
  }
});

// Deliverable review action clicks
document.addEventListener("click", async e => {
  const r = e.target.closest("[data-review-action]");
  if (!r) return;
  try {
    await api("/api/jobs/" + state.currentJob.id + "/review-delivery", { method: "POST", body: { action: r.dataset.reviewAction } });
    $("#modal-root").innerHTML = "";
    toast(r.dataset.reviewAction === "approve" ? "Work approved and marked completed." : "Revision requested.");
    renderRoute();
  } catch (err) {
    toast(err.message, true);
  }
});

// Form submissions
document.addEventListener("submit", async e => {
  const form = e.target;
  if (!form.id.endsWith("-form")) return;
  e.preventDefault();

  try {
    if (form.id === "auth-form") {
      const b = formObject(form);
      const register = location.pathname === "/register";
      const d = await api(register ? "/api/auth/register" : "/api/auth/login", { method: "POST", body: b });
      if (register && d.verificationRequired) {
        form.reset();
        toast(d.message || "Check your email and verify your account before logging in.");
        go("login");
        return;
      }
      if (!d.user) throw new Error("Authentication did not return a CampusTask profile. Please try again.");
      state.user = d.user;
      toast(register ? "Welcome to CampusTask!" : "Welcome back!");
      go(profileIsComplete(state.user) ? "dashboard" : "profile-setup");
    }
    else if (form.id === "post-form") {
      const fd = new FormData(form);
      const d = await api("/api/jobs", { method: "POST", body: fd });
      $("#modal-root").innerHTML = "";
      toast(d.job.postType === "provider" ? "Your service has been published." : "Your work requirement has been published.");
      go("work/" + d.job.id);
    }
    else if (form.id === "apply-form") {
      await api("/api/jobs/" + form.dataset.job + "/apply", { method: "POST", body: formObject(form) });
      $("#modal-root").innerHTML = "";
      toast("Proposal submitted successfully.");
      renderRoute();
    }
    else if (form.id === "edit-proposal-form") {
      await api("/api/proposals/" + form.dataset.proposal, { method: "PATCH", body: formObject(form) });
      $("#modal-root").innerHTML = "";
      toast("Proposal updated. You cannot edit it again.");
      renderRoute();
    }
    else if (form.id === "profile-setup-form") {
      const b = formObject(form);
      const d = await api("/api/profile", { method: "PATCH", body: b });
      state.user = d.user;
      if (!profileIsComplete(state.user)) throw new Error("Please complete your name, college, and place before continuing.");
      toast("Profile setup completed successfully.");
      go("dashboard");
    }
    else if (form.id === "profile-form") {
      const selectedFile = state.pendingAvatarFile || $("#profile-upload-input")?.files?.[0] || $("#profile-camera-input")?.files?.[0];
      if (selectedFile) {
        const fd = new FormData();
        fd.append("avatar", selectedFile);
        const uploaded = await api("/api/profile/avatar", { method: "POST", body: fd });
        state.user = uploaded.user;
        state.pendingAvatarFile = null;
      }
      const b = formObject(form);
      const d = await api("/api/profile", { method: "PATCH", body: b });
      state.user = d.user;
      toast("Profile saved successfully.");
      go("dashboard");
    }
    else if (form.id === "message-form") {
      const fd = new FormData(form);
      fd.set("jobId", state.messageJob);
      if (state.pendingChatFile) fd.set("file", state.pendingChatFile, state.pendingChatFile.name || "camera-photo.jpg");
      await api("/api/messages", { method: "POST", body: fd });
      state.pendingChatFile = null;
      $("#ct-chat-camera-input") && ($("#ct-chat-camera-input").value = "");
      form.reset();
      $("#ct-file-indicator")?.classList.add("hidden");
      await renderRoute();
      setTimeout(() => {
        const chatBody = $("#message-list");
        if (chatBody) chatBody.scrollTop = chatBody.scrollHeight;
      }, 50);
    }
    else if (form.id === "forgot-form") {
      const d = await api("/api/auth/forgot-password", { method: "POST", body: formObject(form) });
      toast(d.message);
      form.reset();
    }
    else if (form.id === "reset-form") {
      if (!state.supabaseRecoveryToken) throw new Error("The reset link is missing or expired. Request a new password-reset email.");
      const cfg = state.supabase || await api("/api/auth/config");
      const password = String(formObject(form).password || "");
      const r = await fetch(cfg.url.replace(/\/$/, "") + "/auth/v1/user", {
        method: "PUT",
        headers: { apikey: cfg.publishableKey, Authorization: "Bearer " + state.supabaseRecoveryToken, "Content-Type": "application/json" },
        body: JSON.stringify({ password })
      });
      const payload = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(payload.msg || payload.message || payload.error_description || "Supabase could not update the password.");
      await api("/api/auth/supabase-password-sync", { method: "POST", body: { accessToken: state.supabaseRecoveryToken, password } });
      state.supabaseRecoveryToken = null;
      history.replaceState({}, "", "/login");
      toast("Password updated. Please log in.");
      go("login");
    }
    else if (form.id === "submit-form") {
      const fd = new FormData(form);
      await api("/api/jobs/" + form.dataset.job + "/submit", { method: "POST", body: fd });
      $("#modal-root").innerHTML = "";
      toast("Deliverables submitted for review.");
      renderRoute();
    }
    else if (form.id === "review-form") {
      await api("/api/jobs/" + form.dataset.job + "/reviews", { method: "POST", body: formObject(form) });
      $("#modal-root").innerHTML = "";
      toast("Review submitted.");
      renderRoute();
    }
    else if (form.id === "report-form") {
      const d = await api("/api/reports", { method: "POST", body: { ...formObject(form), jobId: form.dataset.job } });
      $("#modal-root").innerHTML = "";
      toast(d.message);
    }
    else if (form.id === "commission-form") {
      await api("/api/admin/settings", { method: "PATCH", body: formObject(form) });
      toast("Commission settings updated.");
      renderRoute();
    }
  } catch (err) {
    toast(err.message, true);
  }
});

// Keyboard navigation
window.addEventListener("popstate", syncRoute);
document.addEventListener("keydown", e => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches(".job-card[data-open-work]")) {
    e.preventDefault();
    go("work/" + e.target.dataset.openWork);
  }
});

// Initialization
(async () => {
  try {
    const config = await api("/api/config");
    state.publicSignupEnabled = config.publicSignupEnabled !== false;
    state.supabase = await api("/api/auth/config");

    const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
    const accessToken = hash.get("access_token");
    const authType = hash.get("type");
    const currentPath = location.pathname.replace(/^\/+|\/+$/g, "");

    if (accessToken && authType === "recovery") {
      state.supabaseRecoveryToken = accessToken;
      history.replaceState({}, "", "/reset-password");
    } else if (accessToken && (currentPath === "auth/callback" || hash.get("provider_token"))) {
      const d = await api("/api/auth/supabase-session", { method: "POST", body: { accessToken } });
      state.user = d.user;
      history.replaceState({}, "", profileIsComplete(state.user) ? "/dashboard" : "/profile-setup");
      toast(authType === "signup" ? "Email verified. Welcome to CampusTask!" : "Sign-in successful.");
    }

    const d = await api("/api/me");
    if (!state.user) state.user = d.user;
    state.settings = d.settings;

    const meta = await api("/api/meta");
    state.categories = meta.categories;
    state.colleges = meta.colleges;
  } catch (e) {
    console.error(e);
    if (location.pathname.includes("auth/callback")) toast("Google sign-in could not be completed: " + e.message, true);
  }

  const yearEl = $("#year");
  if (yearEl) yearEl.textContent = new Date().getFullYear();
  updateHeader();
  syncRoute();
})();
