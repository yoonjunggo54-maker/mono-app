const SUPABASE_URL = "https://hhnqtiencivgnuseijnl.supabase.co";
const SUPABASE_KEY = "sb_publishable_6-CgFTc9EYxsk1jGmhhSng_6FGA-VNz";

const sb =
  window.supabase && SUPABASE_KEY && !SUPABASE_KEY.includes("PASTE_YOUR_PUBLISHABLE_KEY")
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY)
    : null;

const $ = (id) => document.getElementById(id);

const state = {
  user: null, profile: null, activeTab: "home", profileSubtab: "posts",
  selectedPostFile: null, selectedPreviewUrl: null,
  activeCommentPostId: null, activePeer: null,
  viewingUserId: null, viewingProfile: null, viewingIsFollowing: false,
  postsById: new Map(), peersById: new Map(),
  channel: null, toastTimer: null, searchTimer: null,
};

function toast(msg, ms = 2800) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.add("hidden"), ms);
}

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
);

function safeUrl(u) {
  if (!u) return "";
  try {
    const p = new URL(u);
    return p.protocol === "https:" || p.protocol === "http:" ? p.href : "";
  } catch { return ""; }
}

function makeAvatar(name, isAnon = false) {
  const bg = isAnon ? "#4c3a78" : "#7c68e0";
  const label = isAnon ? "?" : esc((Array.from(String(name || "M").trim())[0] || "M").toUpperCase());
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80">` +
    `<rect width="80" height="80" rx="40" fill="${bg}"/>` +
    `<text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#f5f3ff" ` +
    `font-family="system-ui,sans-serif" font-size="34" font-weight="700">${label}</text></svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

const avatarSrc = (url, name, isAnon = false) =>
  isAnon ? makeAvatar("?", true) : safeUrl(url) || makeAvatar(name, false);

function timeAgo(iso) {
  const d = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (d < 60) return "now";
  if (d < 3600) return `${Math.floor(d / 60)}m`;
  if (d < 86400) return `${Math.floor(d / 3600)}h`;
  if (d < 604800) return `${Math.floor(d / 86400)}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const formatClock = (iso) =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function compressImage(file, maxSide = 1280, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      let { width, height } = img;
      if (width > maxSide || height > maxSide) {
        if (width >= height) { height = Math.round((height * maxSide) / width); width = maxSide; }
        else { width = Math.round((width * maxSide) / height); height = maxSide; }
      }
      const c = document.createElement("canvas");
      c.width = width; c.height = height;
      c.getContext("2d").drawImage(img, 0, 0, width, height);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error("Compression failed"))), "image/jpeg", quality);
    };
    img.onerror = () => { URL.revokeObjectURL(objUrl); reject(new Error("Invalid image")); };
    img.src = objUrl;
  });
}

async function uploadMedia(blob, prefix = "post") {
  const path = `${state.user.id}/${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.jpg`;
  const { error } = await sb.storage.from("mono-media").upload(path, blob, {
    contentType: "image/jpeg", cacheControl: "3600", upsert: false,
  });
  if (error) throw error;
  return sb.storage.from("mono-media").getPublicUrl(path).data.publicUrl;
}

function storagePathFromUrl(url) {
  const marker = "/storage/v1/object/public/mono-media/";
  if (!url || !url.includes(marker)) return null;
  try { return decodeURIComponent(url.split(marker)[1].split("?")[0]); } catch { return null; }
}

/* Auth & Profile */
const showAuth = () => { $("authView").classList.remove("hidden"); $("appView").classList.add("hidden"); };
const showApp = () => { $("authView").classList.add("hidden"); $("appView").classList.remove("hidden"); };

async function signInWithGoogle() {
  if (!sb) { toast("app.js ထဲမှာ SUPABASE_KEY ထည့်ပြီး Commit လုပ်ပေးပါ။", 4200); return; }
  const btn = $("btnGoogleLogin");
  btn.disabled = true;
  const { error } = await sb.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: window.location.origin + window.location.pathname },
  });
  if (error) { toast("Login error: " + error.message, 4000); btn.disabled = false; }
}

async function signOut() {
  if (state.channel) { sb.removeChannel(state.channel); state.channel = null; }
  state.user = null; state.profile = null; state.activePeer = null;
  state.postsById.clear(); state.peersById.clear();
  await sb.auth.signOut();
  showAuth(); toast("Signed out");
}

async function enterApp(user) {
  if (state.user?.id === user.id) return;
  state.user = user;
  showApp();
  await loadMyProfile();
  if (!state.profile) { state.user = null; return; }
  setupRealtime();
  await Promise.all([loadFeed(), checkUnreadBadge()]);
}

async function loadMyProfile() {
  let { data, error } = await sb.from("profiles").select("*").eq("id", state.user.id).maybeSingle();
  if (error) { toast("Profile load failed: " + error.message); return; }
  if (!data) {
    const meta = state.user.user_metadata || {};
    const emailBase = (state.user.email || "user").split("@")[0];
    const uname = `${emailBase.toLowerCase().replace(/[^a-z0-9_]/g, "_") || "user"}_${state.user.id.replace(/-/g, "").slice(0, 4)}`;
    const ins = await sb.from("profiles").insert({
      id: state.user.id, username: uname,
      display_name: (meta.full_name || meta.name || emailBase || "mono_user").trim(),
      avatar_url: meta.avatar_url || meta.picture || null,
    }).select().single();
    if (ins.error) { toast("Profile setup failed: " + ins.error.message); return; }
    data = ins.data;
  }
  state.profile = data;
  renderMyProfile();
  await loadProfileStats();
}

function renderMyProfile() {
  const p = state.profile;
  if (!p) return;
  $("myAvatar").src = avatarSrc(p.avatar_url, p.display_name);
  $("myDisplayName").textContent = p.display_name || "—";
  $("myUsername").textContent = p.username ? `@${p.username}` : "@—";
  $("myNumericId").textContent = `ID: ${p.numeric_id}`;
  $("myBio").textContent = p.bio?.trim() || "No bio yet.";
}

async function loadProfileStats() {
  const uid = state.user.id;
  const [pR, fR, gR] = await Promise.all([
    sb.from("posts").select("id", { count: "exact", head: true }).eq("user_id", uid),
    sb.from("follows").select("follower_id", { count: "exact", head: true }).eq("following_id", uid),
    sb.from("follows").select("following_id", { count: "exact", head: true }).eq("follower_id", uid),
  ]);
  $("statPosts").textContent = pR.count ?? 0;
  $("statFollowers").textContent = fR.count ?? 0;
  $("statFollowing").textContent = gR.count ?? 0;
}

/* Tabs */
function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll(".tab-panel").forEach((el) => el.classList.remove("active"));
  document.querySelectorAll(".nav-item").forEach((el) => el.classList.toggle("active", el.dataset.tab === tab));
  $(`tab-${tab}`).classList.add("active");
  window.scrollTo({ top: 0, behavior: "instant" });
  if (tab === "home") loadFeed();
  if (tab === "message") {
    state.activePeer = null;
    $("chatThreadView").classList.add("hidden");
    $("chatListView").classList.remove("hidden");
    loadConversations();
  }
  if (tab === "profile") { loadMyProfile(); loadProfilePosts(); }
}

// ===== PART 2 ကို ဒီအောက်မှာ ဆက်ကပ်ပါ =====
/* Posts & Feed */
function postCardHtml(p) {
  const isAnon = Boolean(p.is_anonymous);
  const name = isAnon ? "Anonymous" : p.author_name || "mono user";
  const avatar = avatarSrc(p.author_avatar, name, isAnon);
  const img = safeUrl(p.image_url);
  const canOpen = !isAnon && p.author_id;
  return `<article class="glass post-card" data-post-id="${esc(p.id)}">
    <div class="post-head">
      <div class="post-author ${isAnon ? "is-anon" : ""}" data-author-id="${canOpen ? esc(p.author_id) : ""}">
        <img class="avatar-sm" src="${avatar}" alt="" />
        <div class="post-author-info">
          <div class="post-author-name"><span>${esc(name)}</span>${isAnon ? '<span class="anon-badge">Anon</span>' : ""}</div>
          <div class="post-time">${!isAnon && p.author_username ? `@${esc(p.author_username)} · ` : ""}${esc(timeAgo(p.created_at))}</div>
        </div>
      </div>
      ${p.is_mine ? '<button class="delete-btn btn-del-post" type="button">Delete</button>' : ""}
    </div>
    ${p.content ? `<div class="post-content">${esc(p.content)}</div>` : ""}
    ${img ? `<img class="post-img" src="${img}" alt="Post photo" loading="lazy" />` : ""}
    <div class="post-actions">
      <button class="action-btn btn-like ${p.liked_by_me ? "liked" : ""}" type="button" aria-label="Like">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="${p.liked_by_me ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21.2l7.8-7.8 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg>
        <span class="like-count">${p.likes_count || 0}</span>
      </button>
      <button class="action-btn btn-comment" type="button" aria-label="Comments">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        <span class="comment-count">${p.comments_count || 0}</span>
      </button>
      <button class="action-btn btn-save save-right ${p.saved_by_me ? "saved" : ""}" type="button" aria-label="Save">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="${p.saved_by_me ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
      </button>
    </div>
  </article>`;
}

function renderPostsInto(el, posts, emptyMsg) {
  if (!posts || !posts.length) {
    el.innerHTML = `<div class="glass empty-state">${esc(emptyMsg)}</div>`;
    return;
  }
  posts.forEach((p) => state.postsById.set(p.id, p));
  el.innerHTML = posts.map(postCardHtml).join("");
}

function syncPostCards(post) {
  document.querySelectorAll(`[data-post-id="${post.id}"]`).forEach((card) => {
    const lb = card.querySelector(".btn-like");
    if (lb) {
      lb.classList.toggle("liked", Boolean(post.liked_by_me));
      lb.querySelector("svg")?.setAttribute("fill", post.liked_by_me ? "currentColor" : "none");
      const lc = lb.querySelector(".like-count");
      if (lc) lc.textContent = post.likes_count || 0;
    }
    const sbBtn = card.querySelector(".btn-save");
    if (sbBtn) {
      sbBtn.classList.toggle("saved", Boolean(post.saved_by_me));
      sbBtn.querySelector("svg")?.setAttribute("fill", post.saved_by_me ? "currentColor" : "none");
    }
    const cc = card.querySelector(".comment-count");
    if (cc) cc.textContent = post.comments_count || 0;
  });
}

async function loadFeed() {
  const list = $("feedList");
  list.innerHTML = `<div class="glass empty-state">Loading...</div>`;
  const { data, error } = await sb.from("feed_posts").select("*").order("created_at", { ascending: false }).limit(50);
  if (error) { list.innerHTML = `<div class="glass empty-state">Failed to load feed.</div>`; toast(error.message); return; }
  renderPostsInto(list, data, "No posts yet. Be the first to share on mono.");
}

async function loadProfilePosts() {
  const list = $("profilePostsList");
  list.innerHTML = `<div class="glass empty-state">Loading...</div>`;
  const col = state.profileSubtab === "posts" ? "is_mine" : "saved_by_me";
  const { data, error } = await sb.from("feed_posts").select("*").eq(col, true).order("created_at", { ascending: false }).limit(50);
  if (error) { list.innerHTML = `<div class="glass empty-state">Failed to load posts.</div>`; toast(error.message); return; }
  renderPostsInto(list, data, state.profileSubtab === "posts" ? "You haven't posted yet." : "No saved posts yet.");
}

async function toggleLike(postId) {
  const post = state.postsById.get(postId);
  if (!post) return;
  const was = Boolean(post.liked_by_me);
  post.liked_by_me = !was;
  post.likes_count = Math.max(0, (post.likes_count || 0) + (was ? -1 : 1));
  syncPostCards(post);
  const res = was
    ? await sb.from("likes").delete().eq("post_id", postId).eq("user_id", state.user.id)
    : await sb.from("likes").insert({ post_id: postId, user_id: state.user.id });
  if (res.error) {
    post.liked_by_me = was;
    post.likes_count = Math.max(0, (post.likes_count || 0) + (was ? 1 : -1));
    syncPostCards(post);
    toast(res.error.message);
  }
}

async function toggleSave(postId) {
  const post = state.postsById.get(postId);
  if (!post) return;
  const was = Boolean(post.saved_by_me);
  post.saved_by_me = !was;
  syncPostCards(post);
  const res = was
    ? await sb.from("saves").delete().eq("post_id", postId).eq("user_id", state.user.id)
    : await sb.from("saves").insert({ post_id: postId, user_id: state.user.id });
  if (res.error) { post.saved_by_me = was; syncPostCards(post); toast(res.error.message); return; }
  toast(was ? "Removed from Saved" : "Saved");
  if (state.activeTab === "profile" && state.profileSubtab === "saved") loadProfilePosts();
}

async function deletePost(postId) {
  if (!confirm("Delete this post?")) return;
  const post = state.postsById.get(postId);
  const { error } = await sb.from("posts").delete().eq("id", postId);
  if (error) { toast(error.message); return; }
  const path = storagePathFromUrl(post?.image_url);
  if (path) await sb.storage.from("mono-media").remove([path]).catch(() => {});
  state.postsById.delete(postId);
  document.querySelectorAll(`[data-post-id="${postId}"]`).forEach((el) => el.remove());
  toast("Post deleted");
  if (state.activeTab === "profile") loadProfileStats();
  if (!$("feedList").querySelector(".post-card")) loadFeed();
}

function bindFeedActions(el) {
  el.addEventListener("click", (e) => {
    const card = e.target.closest(".post-card");
    if (!card) return;
    const pid = card.dataset.postId;
    if (e.target.closest(".btn-like")) toggleLike(pid);
    else if (e.target.closest(".btn-save")) toggleSave(pid);
    else if (e.target.closest(".btn-comment")) openComments(pid);
    else if (e.target.closest(".btn-del-post")) deletePost(pid);
    else {
      const aid = e.target.closest(".post-author")?.dataset.authorId;
      if (!aid) return;
      if (aid === state.user.id) { $("userModal").classList.add("hidden"); switchTab("profile"); }
      else openUserModal(aid);
    }
  });
}

function clearPostImage() {
  state.selectedPostFile = null;
  if (state.selectedPreviewUrl) { URL.revokeObjectURL(state.selectedPreviewUrl); state.selectedPreviewUrl = null; }
  $("postImageInput").value = "";
  $("postImagePreview").src = "";
  $("postImagePreviewWrap").classList.add("hidden");
}

async function handleCreatePost(e) {
  e.preventDefault();
  const content = $("postContent").value.trim();
  const isAnon = $("postAnonToggle").checked;
  if (!content && !state.selectedPostFile) { toast("Write something or add a photo."); return; }
  const btn = $("btnPublishPost");
  btn.disabled = true; btn.textContent = "Publishing...";
  try {
    let imageUrl = null;
    if (state.selectedPostFile) {
      imageUrl = await uploadMedia(await compressImage(state.selectedPostFile, 1280, 0.78), "post");
    }
    const { error } = await sb.from("posts").insert({ user_id: state.user.id, content, image_url: imageUrl, is_anonymous: isAnon });
    if (error) throw error;
    $("postForm").reset(); $("postCharCount").textContent = "0 / 1000"; clearPostImage();
    toast(isAnon ? "Anonymous post published" : "Post published");
    switchTab("home");
  } catch (err) { toast("Publish failed: " + err.message, 4000); }
  finally { btn.disabled = false; btn.textContent = "Publish"; }
}

/* Comments */
async function openComments(postId) {
  state.activeCommentPostId = postId;
  $("commentsModal").classList.remove("hidden");
  $("commentsList").innerHTML = `<div class="empty-state">Loading...</div>`;
  await loadComments(postId);
}

async function loadComments(postId) {
  const { data, error } = await sb.from("comments")
    .select("id, content, created_at, user_id, profiles(display_name, username, avatar_url)")
    .eq("post_id", postId).order("created_at", { ascending: true });
  const list = $("commentsList");
  if (error) { list.innerHTML = `<div class="empty-state">Could not load comments.</div>`; return; }
  if (!data.length) { list.innerHTML = `<div class="empty-state">No comments yet.</div>`; return; }
  list.innerHTML = data.map((c) => {
    const pr = c.profiles || {};
    const name = pr.display_name || "mono user";
    return `<div class="comment-item" data-comment-id="${esc(c.id)}">
      <img class="avatar-sm" src="${avatarSrc(pr.avatar_url, name)}" alt="" />
      <div class="comment-body">
        <div class="comment-author">${esc(name)}</div>
        <div class="comment-text">${esc(c.content)}</div>
        <div class="comment-meta"><span>${esc(timeAgo(c.created_at))}</span>${c.user_id === state.user.id ? '<button class="delete-btn btn-del-comment" type="button">Delete</button>' : ""}</div>
      </div>
    </div>`;
  }).join("");
}

async function handleAddComment(e) {
  e.preventDefault();
  const pid = state.activeCommentPostId;
  const content = $("commentInput").value.trim();
  if (!pid || !content) return;
  const { error } = await sb.from("comments").insert({ post_id: pid, user_id: state.user.id, content });
  if (error) { toast(error.message); return; }
  $("commentInput").value = "";
  const post = state.postsById.get(pid);
  if (post) { post.comments_count = (post.comments_count || 0) + 1; syncPostCards(post); }
  await loadComments(pid);
}

/* Other User & Edit Profile */
async function openUserModal(userId) {
  state.viewingUserId = userId;
  $("userModal").classList.remove("hidden");
  $("viewUserPostsList").innerHTML = `<div class="empty-state">Loading...</div>`;
  const [pRes, cntRes, fRes, gRes, isFRes, postsRes] = await Promise.all([
    sb.from("profiles").select("*").eq("id", userId).single(),
    sb.from("posts").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("is_anonymous", false),
    sb.from("follows").select("follower_id", { count: "exact", head: true }).eq("following_id", userId),
    sb.from("follows").select("following_id", { count: "exact", head: true }).eq("follower_id", userId),
    sb.from("follows").select("follower_id").eq("follower_id", state.user.id).eq("following_id", userId).maybeSingle(),
    sb.from("feed_posts").select("*").eq("author_id", userId).eq("is_anonymous", false).order("created_at", { ascending: false }).limit(30),
  ]);
  if (pRes.error || !pRes.data) { toast("Profile not found"); $("userModal").classList.add("hidden"); return; }
  const u = pRes.data;
  state.viewingProfile = u;
  state.viewingIsFollowing = Boolean(isFRes.data);
  $("viewUserAvatar").src = avatarSrc(u.avatar_url, u.display_name);
  $("viewUserName").textContent = u.display_name;
  $("viewUserHandle").textContent = `@${u.username}`;
  $("viewUserId").textContent = `ID: ${u.numeric_id}`;
  $("viewUserBio").textContent = u.bio?.trim() || "No bio yet.";
  $("viewUserPostsCount").textContent = cntRes.count ?? 0;
  $("viewUserFollowers").textContent = fRes.count ?? 0;
  $("viewUserFollowing").textContent = gRes.count ?? 0;
  const fb = $("btnFollowToggle");
  fb.textContent = state.viewingIsFollowing ? "Following" : "Follow";
  fb.classList.toggle("btn-following", state.viewingIsFollowing);
  renderPostsInto($("viewUserPostsList"), postsRes.data || [], "No public posts yet.");
}

async function toggleFollow() {
  const tid = state.viewingUserId;
  if (!tid) return;
  const was = state.viewingIsFollowing;
  const res = was
    ? await sb.from("follows").delete().eq("follower_id", state.user.id).eq("following_id", tid)
    : await sb.from("follows").insert({ follower_id: state.user.id, following_id: tid });
  if (res.error) { toast(res.error.message); return; }
  state.viewingIsFollowing = !was;
  const fb = $("btnFollowToggle");
  fb.textContent = state.viewingIsFollowing ? "Following" : "Follow";
  fb.classList.toggle("btn-following", state.viewingIsFollowing);
  $("viewUserFollowers").textContent = Math.max(0, parseInt($("viewUserFollowers").textContent || "0", 10) + (was ? -1 : 1));
}

function openEditProfile() {
  if (!state.profile) return;
  $("editDisplayName").value = state.profile.display_name || "";
  $("editUsername").value = state.profile.username || "";
  $("editBio").value = state.profile.bio || "";
  $("editProfileModal").classList.remove("hidden");
}

async function handleSaveProfile(e) {
  e.preventDefault();
  const display_name = $("editDisplayName").value.trim();
  const username = $("editUsername").value.trim().toLowerCase().replace(/^@/, "");
  const bio = $("editBio").value.trim();
  if (!/^[a-z0-9_]{3,30}$/.test(username)) { toast("Username must be 3–30 chars (a-z, 0-9, _).", 3500); return; }
  const { data, error } = await sb.from("profiles").update({ display_name, username, bio }).eq("id", state.user.id).select().single();
  if (error) { toast(error.code === "23505" ? "Username already taken." : error.message); return; }
  state.profile = data; renderMyProfile();
  $("editProfileModal").classList.add("hidden");
  toast("Profile updated"); loadFeed(); loadProfilePosts();
}

async function handleAvatarChange(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  e.target.value = "";
  try {
    toast("Uploading photo...");
    const url = await uploadMedia(await compressImage(file, 400, 0.8), "avatar");
    const { data, error } = await sb.from("profiles").update({ avatar_url: url }).eq("id", state.user.id).select().single();
    if (error) throw error;
    state.profile = data; renderMyProfile(); toast("Profile photo updated");
  } catch (err) { toast("Upload failed: " + err.message); }
}

/* Messages & Realtime */
async function checkUnreadBadge() {
  const { count } = await sb.from("messages").select("id", { count: "exact", head: true })
    .eq("receiver_id", state.user.id).eq("is_read", false);
  $("msgBadge").classList.toggle("hidden", !count);
}

async function searchUsers(raw) {
  const el = $("searchResults");
  const q = raw.trim().replace(/^@/, "");
  if (!q) { el.classList.add("hidden"); el.innerHTML = ""; return; }
  let query = sb.from("profiles").select("id, numeric_id, username, display_name, avatar_url").neq("id", state.user.id).limit(12);
  if (/^\d+$/.test(q)) query = query.eq("numeric_id", Number(q));
  else {
    const clean = q.replace(/[%_,()*]/g, "");
    if (!clean) return;
    query = query.or(`display_name.ilike.%${clean}%,username.ilike.%${clean}%`);
  }
  const { data, error } = await query;
  if (error) { toast(error.message); return; }
  el.classList.remove("hidden");
  if (!data.length) { el.innerHTML = `<div class="glass empty-state">No users found.</div>`; return; }
  data.forEach((u) => state.peersById.set(u.id, u));
  el.innerHTML = data.map((u) => `<div class="glass user-row" data-peer-id="${esc(u.id)}">
    <img class="avatar-sm" src="${avatarSrc(u.avatar_url, u.display_name)}" alt="" />
    <div class="user-row-info">
      <div class="convo-name">${esc(u.display_name)}</div>
      <div class="muted-xs">@${esc(u.username)} · ID: ${esc(u.numeric_id)}</div>
    </div>
  </div>`).join("");
}

async function loadConversations() {
  const el = $("convoList");
  el.innerHTML = `<div class="glass empty-state">Loading...</div>`;
  const me = state.user.id;
  const { data: msgs, error } = await sb.from("messages").select("*")
    .or(`sender_id.eq.${me},receiver_id.eq.${me}`).order("created_at", { ascending: false }).limit(200);
  if (error) { el.innerHTML = `<div class="glass empty-state">Failed to load messages.</div>`; return; }
  const byPeer = new Map();
  let hasUnread = false;
  for (const m of msgs || []) {
    const pid = m.sender_id === me ? m.receiver_id : m.sender_id;
    const un = m.receiver_id === me && !m.is_read;
    if (un) hasUnread = true;
    if (!byPeer.has(pid)) byPeer.set(pid, { last: m, unread: un });
    else if (un) byPeer.get(pid).unread = true;
  }
  $("msgBadge").classList.toggle("hidden", !hasUnread);
  if (!byPeer.size) { el.innerHTML = `<div class="glass empty-state">No conversations yet. Search above to start chatting.</div>`; return; }
  const pids = Array.from(byPeer.keys());
  const { data: peers } = await sb.from("profiles").select("id, numeric_id, username, display_name, avatar_url").in("id", pids);
  (peers || []).forEach((p) => state.peersById.set(p.id, p));
  el.innerHTML = pids.map((pid) => {
    const peer = state.peersById.get(pid);
    if (!peer) return "";
    const { last, unread } = byPeer.get(pid);
    return `<div class="glass convo-item" data-peer-id="${esc(peer.id)}">
      <img class="avatar-sm" src="${avatarSrc(peer.avatar_url, peer.display_name)}" alt="" />
      <div class="convo-meta">
        <div class="convo-top"><div class="convo-name">${esc(peer.display_name)}</div><div class="convo-time">${esc(timeAgo(last.created_at))}</div></div>
        <div class="convo-preview">${esc((last.sender_id === me ? "You: " : "") + last.content)}</div>
      </div>
      ${unread ? '<span class="unread-dot"></span>' : ""}
    </div>`;
  }).join("");
}

function appendMessageBubble(msg) {
  const box = $("chatMessages");
  if (box.querySelector(`[data-msg-id="${msg.id}"]`)) return;
  box.querySelector(".empty-state")?.remove();
  const row = document.createElement("div");
  row.className = `msg-row ${msg.sender_id === state.user.id ? "mine" : ""}`;
  row.dataset.msgId = msg.id;
  row.innerHTML = `<div class="msg-bubble">${esc(msg.content)}</div><div class="msg-time">${esc(formatClock(msg.created_at))}</div>`;
  box.appendChild(row);
  box.scrollTop = box.scrollHeight;
}

async function openChat(peer) {
  state.activePeer = peer;
  state.peersById.set(peer.id, peer);
  $("chatListView").classList.add("hidden");
  $("chatThreadView").classList.remove("hidden");
  $("chatPeerAvatar").src = avatarSrc(peer.avatar_url, peer.display_name);
  $("chatPeerName").textContent = peer.display_name;
  $("chatPeerMeta").textContent = `@${peer.username} · ID: ${peer.numeric_id}`;
  const box = $("chatMessages");
  box.innerHTML = `<div class="empty-state">Loading...</div>`;
  const me = state.user.id;
  const { data, error } = await sb.from("messages").select("*")
    .or(`and(sender_id.eq.${me},receiver_id.eq.${peer.id}),and(sender_id.eq.${peer.id},receiver_id.eq.${me})`)
    .order("created_at", { ascending: true }).limit(150);
  if (error) { box.innerHTML = `<div class="empty-state">Could not load chat.</div>`; return; }
  box.innerHTML = "";
  if (!data.length) box.innerHTML = `<div class="empty-state">Say hello to ${esc(peer.display_name)}.</div>`;
  else data.forEach(appendMessageBubble);
  await sb.from("messages").update({ is_read: true }).eq("sender_id", peer.id).eq("receiver_id", me).eq("is_read", false);
  checkUnreadBadge();
}

async function handleSendMessage(e) {
  e.preventDefault();
  const peer = state.activePeer;
  const input = $("chatInput");
  const content = input.value.trim();
  if (!peer || !content) return;
  input.value = "";
  const { data, error } = await sb.from("messages").insert({ sender_id: state.user.id, receiver_id: peer.id, content }).select().single();
  if (error) { toast(error.message); input.value = content; return; }
  appendMessageBubble(data);
}

function setupRealtime() {
  if (state.channel) sb.removeChannel(state.channel);
  state.channel = sb.channel(`mono-dm-${state.user.id}`)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, async ({ new: msg }) => {
      if (!msg) return;
      const me = state.user.id;
      if (msg.sender_id !== me && msg.receiver_id !== me) return;
      const inThread = state.activeTab === "message" && state.activePeer &&
        !$("chatThreadView").classList.contains("hidden") &&
        ((msg.sender_id === state.activePeer.id && msg.receiver_id === me) || (msg.sender_id === me && msg.receiver_id === state.activePeer.id));
      if (inThread) {
        appendMessageBubble(msg);
        if (msg.receiver_id === me && !msg.is_read) await sb.from("messages").update({ is_read: true }).eq("id", msg.id);
      } else if (msg.receiver_id === me) {
        $("msgBadge").classList.remove("hidden");
        if (state.activeTab === "message" && !$("chatListView").classList.contains("hidden")) loadConversations();
      }
    }).subscribe();
}

/* Events & Boot */
function wireEvents() {
  $("btnGoogleLogin").addEventListener("click", signInWithGoogle);
  $("btnFbLogin").addEventListener("click", () => toast("Facebook Login — Coming soon"));
  ["btnAuthRules", "btnTopRules", "btnProfileRules"].forEach((id) =>
    $(id).addEventListener("click", () => $("rulesModal").classList.remove("hidden"))
  );
  $("btnCloseRules").addEventListener("click", () => $("rulesModal").classList.add("hidden"));
  $("btnRefresh").addEventListener("click", () => {
    if (state.activeTab === "home") loadFeed();
    else if (state.activeTab === "message") {
      if (state.activePeer && !$("chatThreadView").classList.contains("hidden")) openChat(state.activePeer);
      else loadConversations();
    } else if (state.activeTab === "profile") { loadMyProfile(); loadProfilePosts(); }
  });
  document.querySelectorAll(".nav-item").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
  [$("feedList"), $("profilePostsList"), $("viewUserPostsList")].forEach(bindFeedActions);
  $("postContent").addEventListener("input", (e) => { $("postCharCount").textContent = `${e.target.value.length} / 1000`; });
  $("postImageInput").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (state.selectedPreviewUrl) URL.revokeObjectURL(state.selectedPreviewUrl);
    state.selectedPostFile = file;
    state.selectedPreviewUrl = URL.createObjectURL(file);
    $("postImagePreview").src = state.selectedPreviewUrl;
    $("postImagePreviewWrap").classList.remove("hidden");
  });
  $("btnRemovePostImg").addEventListener("click", clearPostImage);
  $("postForm").addEventListener("submit", handleCreatePost);
  $("btnCloseComments").addEventListener("click", () => $("commentsModal").classList.add("hidden"));
  $("commentForm").addEventListener("submit", handleAddComment);
  $("commentsList").addEventListener("click", async (e) => {
    if (!e.target.closest(".btn-del-comment")) return;
    const item = e.target.closest(".comment-item");
    const cid = item?.dataset.commentId;
    if (!cid) return;
    const { error } = await sb.from("comments").delete().eq("id", cid);
    if (error) return toast(error.message);
    item.remove();
    const post = state.postsById.get(state.activeCommentPostId);
    if (post) { post.comments_count = Math.max(0, (post.comments_count || 1) - 1); syncPostCards(post); }
  });
  $("avatarInput").addEventListener("change", handleAvatarChange);
  $("btnEditProfile").addEventListener("click", openEditProfile);
  $("btnCloseEditProfile").addEventListener("click", () => $("editProfileModal").classList.add("hidden"));
  $("editProfileForm").addEventListener("submit", handleSaveProfile);
  $("btnSignOut").addEventListener("click", signOut);
  $("subtabMyPosts").addEventListener("click", () => {
    state.profileSubtab = "posts";
    $("subtabMyPosts").classList.add("active"); $("subtabSaved").classList.remove("active");
    loadProfilePosts();
  });
  $("subtabSaved").addEventListener("click", () => {
    state.profileSubtab = "saved";
    $("subtabSaved").classList.add("active"); $("subtabMyPosts").classList.remove("active");
    loadProfilePosts();
  });
  $("btnCloseUserModal").addEventListener("click", () => $("userModal").classList.add("hidden"));
  $("btnFollowToggle").addEventListener("click", toggleFollow);
  $("btnMessageUser").addEventListener("click", () => {
    if (!state.viewingProfile) return;
    const peer = state.viewingProfile;
    $("userModal").classList.add("hidden");
    switchTab("message");
    openChat(peer);
  });
  $("userSearchInput").addEventListener("input", (e) => {
    clearTimeout(state.searchTimer);
    const val = e.target.value;
    state.searchTimer = setTimeout(() => searchUsers(val), 280);
  });
  const onPeerClick = (e) => {
    const pid = e.target.closest("[data-peer-id]")?.dataset.peerId;
    const peer = pid && state.peersById.get(pid);
    if (peer) openChat(peer);
  };
  $("searchResults").addEventListener("click", onPeerClick);
  $("convoList").addEventListener("click", onPeerClick);
  $("btnBackChats").addEventListener("click", () => {
    state.activePeer = null;
    $("chatThreadView").classList.add("hidden");
    $("chatListView").classList.remove("hidden");
    loadConversations();
  });
  $("chatForm").addEventListener("submit", handleSendMessage);
  document.querySelectorAll(".modal-overlay").forEach((ov) =>
    ov.addEventListener("click", (e) => { if (e.target === ov) ov.classList.add("hidden"); })
  );
}

wireEvents();
if (!sb) {
  showAuth();
  toast("app.js ထဲမှာ SUPABASE_KEY ကို ထည့်ပြီး Commit လုပ်ပေးပါ။", 5000);
} else {
  sb.auth.getSession().then(({ data: { session } }) => {
    if (session?.user) enterApp(session.user); else showAuth();
  });
  sb.auth.onAuthStateChange((event, session) => {
    if (session?.user) enterApp(session.user);
    else if (event === "SIGNED_OUT") showAuth();
  });
}
