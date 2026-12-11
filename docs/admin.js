const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
let allGames = [], allUsers = [], allDownloads = [], allReviews = [], confirmCallback = null;

async function api(url, options = {}) {
  if (window.gamehubCloud?.enabled) return window.gamehubCloud.api(url, options);
  if (location.hostname.endsWith("github.io")) throw new Error("خدمات قاعدة البيانات لم تُربط بعد. أضف إعدادات Supabase للموقع.");
  const res = await fetch(url, { credentials:"same-origin", ...options });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new Error(data.error || "حدث خطأ غير متوقع.");
  return data;
}
function openModal(id) { $("#" + id).classList.add("open"); }
function closeModal(id) { $("#" + id).classList.remove("open"); }
function askConfirm(title, text, callback) {
  $("#confirmTitle").textContent = title;
  $("#confirmText").textContent = text;
  confirmCallback = callback;
  openModal("confirmModal");
}
$$("[data-close]").forEach(b => b.addEventListener("click", () => closeModal(b.dataset.close)));
$(".modal").addEventListener("click", e => { if (e.target.classList.contains("modal")) e.target.classList.remove("open"); });
$("#confirmAction").addEventListener("click", async () => {
  closeModal("confirmModal");
  if (confirmCallback) await confirmCallback();
  confirmCallback = null;
});

$("#currentDate").textContent = new Intl.DateTimeFormat("ar-EG", { weekday:"short", year:"numeric", month:"short", day:"numeric" }).format(new Date());
$("#menuBtn").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
$$(".nav-item").forEach(button => button.addEventListener("click", () => {
  $$(".nav-item").forEach(b => b.classList.remove("active"));
  button.classList.add("active");
  $$(".section").forEach(s => s.classList.remove("active"));
  $("#" + button.dataset.section).classList.add("active");
  $("#sidebar").classList.remove("open");
}));

async function checkAdmin() {
  if (location.hostname.endsWith("github.io") && !window.gamehubCloud?.enabled) {
    openAdminLogin("خدمات Supabase غير مُهيأة بعد لهذا الموقع.");
    return false;
  }
  try {
    const { user } = await api("/api/me");
    if (!user || user.role !== "admin") {
      openAdminLogin(user?.role ? "هذا الحساب ليس حساب مشرف." : "");
      return false;
    }
    $("#adminName").textContent = user.name;
    $("#adminAvatar").textContent = user.name.charAt(0).toUpperCase();
    $("#adminLoginModal").classList.remove("open");
    return true;
  } catch {
    openAdminLogin("");
    return false;
  }
}

function openAdminLogin(message = "") {
  $("#adminLoginModal").classList.add("open");
  $("#adminLoginMessage").textContent = message;
}

$("#adminLoginForm").addEventListener("submit", async e => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.currentTarget).entries());
  $("#adminLoginMessage").textContent = "جاري تسجيل الدخول...";
  try {
    const data = await api("/api/login", {
      method:"POST",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify(body)
    });
    if (!data.user || data.user.role !== "admin") {
      $("#adminLoginMessage").textContent = "هذا الحساب ليس حساب مشرف.";
      return;
    }
    $("#adminLoginModal").classList.remove("open");
    await Promise.all([loadDashboard(), loadGames(), loadUsers(), loadDownloads(), loadReviews(), loadCategories(), loadMedia(), loadSettings()]);
    $("#adminName").textContent = data.user.name;
    $("#adminAvatar").textContent = data.user.name.charAt(0).toUpperCase();
  } catch (err) {
    $("#adminLoginMessage").textContent = err.message;
  }
});

async function loadDashboard() {
  const data = await api("/api/admin/stats");
  $("#gamesStat").textContent = data.games;
  $("#usersStat").textContent = data.users;
  $("#downloadsStat").textContent = data.downloads;
  $("#reviewsStat").textContent = data.reviews;
  const chart = $("#downloadsChart");
  const points = data.chart || [];
  if (!points.length) chart.innerHTML = '<div class="empty-chart">لا توجد تحميلات مسجلة في هذه الفترة.</div>';
  else {
    const max = Math.max(...points.map(p => p.count), 1);
    chart.innerHTML = points.map(p => `<div class="chart-column" title="${esc(p.date)}: ${p.count}"><div class="chart-bar" style="height:${Math.max(8, p.count / max * 90)}%"></div><small>${esc(p.date.slice(5))}</small></div>`).join("");
  }
  $("#topGames").innerHTML = (data.topGames || []).map((g, i) => `
    <div class="rank-row"><span>${i + 1}</span><img src="${g.cover ? "/uploads/covers/" + encodeURIComponent(g.cover) : ""}" alt=""><div><b>${esc(g.title)}</b><span>لعبة PC</span></div><em>${g.downloads} ⬇</em></div>`).join("") || '<p class="muted">لا توجد ألعاب مسجلة.</p>';
  $("#recentGames").innerHTML = (data.recentGames || []).map(g => `
    <tr><td><div class="game-cell">${g.cover ? `<img src="/uploads/covers/${encodeURIComponent(g.cover)}" alt="">` : ""}<b>${esc(g.title)}</b></div></td><td>${esc(g.category)}</td><td>${g.downloads || 0}</td><td>${esc(g.created_at?.slice(0,10) || "")}</td></tr>`).join("") || '<tr><td colspan="4">لا توجد ألعاب بعد.</td></tr>';
  $("#latestUsers").innerHTML = (data.latestUsers || []).map(u => `
    <div class="rank-row"><div class="user-avatar">${esc(u.name.charAt(0).toUpperCase())}</div><div><b>${esc(u.name)}</b><small>${esc(u.email)}</small></div><span class="status ${esc(u.status)}">${u.status === "active" ? "نشط" : "معلق"}</span></div>`).join("") || '<p class="muted">لا يوجد مستخدمون بعد.</p>';
  $("#activityFeed").innerHTML = (data.activity || []).map(a => `<div class="activity-item"><i></i><div><b>${esc(a.details)}</b><span>${esc(a.action)} • ${esc(a.created_at)}</span></div></div>`).join("") || '<p class="muted">لا توجد نشاطات مسجلة.</p>';
}

async function loadGames() {
  const data = await api("/api/games");
  allGames = data.games;
  renderGames();
  const categories = [...new Set(allGames.map(g => g.category).filter(Boolean))];
  const filter = $("#gameCategoryFilter");
  filter.innerHTML = '<option value="">كل التصنيفات</option>' + categories.map(c => `<option>${esc(c)}</option>`).join("");
}
function renderGames() {
  const term = $("#gameSearch").value.trim().toLowerCase();
  const category = $("#gameCategoryFilter").value;
  const rows = allGames.filter(g => (!category || g.category === category) && (`${g.title} ${g.description} ${g.category}`).toLowerCase().includes(term));
  $("#gamesTable").innerHTML = rows.map(g => `
    <tr><td><div class="game-cell">${g.cover ? `<img src="/uploads/covers/${encodeURIComponent(g.cover)}" alt="">` : ""}<div><b>${esc(g.title)}</b><small>${esc(g.size || "بدون حجم")}</small></div></div></td><td>${esc(g.category)}</td><td>${esc(g.version || "—")}</td><td>${g.downloads || 0}</td><td><span class="status ${g.featured ? "approved" : "pending"}">${g.featured ? "مميزة" : "منتشرة"}</span></td><td><div class="table-actions"><button data-preview="${g.id}">معاينة</button><button data-edit="${g.id}">تعديل</button><button class="delete" data-delete="${g.id}">حذف</button></div></td></tr>`).join("") || '<tr><td colspan="6">لا توجد ألعاب مطابقة.</td></tr>';
}

async function loadUsers() {
  const data = await api("/api/admin/users");
  allUsers = data.users;
  renderUsers();
}
function renderUsers() {
  const term = $("#userSearch").value.trim().toLowerCase();
  const users = allUsers.filter(u => `${u.name} ${u.email}`.toLowerCase().includes(term));
  $("#usersTable").innerHTML = users.map(u => `
    <tr><td><div class="user-cell"><div class="user-avatar">${esc(u.name.charAt(0).toUpperCase())}</div><b>${esc(u.name)}</b></div></td><td>${esc(u.email)}</td><td><select data-role="${u.id}"><option value="user" ${u.role === "user" ? "selected" : ""}>مستخدم</option><option value="admin" ${u.role === "admin" ? "selected" : ""}>مشرف</option></select></td><td><span class="status ${esc(u.status)}">${u.status === "active" ? "نشط" : "معلق"}</span></td><td>${esc(u.created_at?.slice(0,10) || "")}</td><td><div class="table-actions"><button data-toggle="${u.id}">${u.status === "active" ? "تعليق" : "تفعيل"}</button><button class="delete" data-user-delete="${u.id}">حذف</button></div></td></tr>`).join("") || '<tr><td colspan="6">لا يوجد مستخدمون.</td></tr>';
}

async function loadDownloads() {
  const data = await api("/api/admin/downloads");
  allDownloads = data.downloads;
  renderDownloads();
}
function renderDownloads() {
  const term = $("#downloadSearch").value.trim().toLowerCase();
  const downloads = allDownloads.filter(d => `${d.game_name} ${d.username || ""} ${d.email || ""}`.toLowerCase().includes(term));
  $("#downloadMetric").textContent = `${downloads.length} تحميل`;
  $("#downloadsTable").innerHTML = downloads.map(d => `
    <tr><td><b>${esc(d.game_name)}</b></td><td>${esc(d.username || "زائر")}<small>${d.email ? " • " + esc(d.email) : ""}</small></td><td>${esc(d.created_at)}</td><td><span class="status ${esc(d.status)}">${d.status === "completed" ? "مكتمل" : esc(d.status)}</span></td></tr>`).join("") || '<tr><td colspan="4">لا توجد تحميلات.</td></tr>';
}

async function loadReviews() {
  const data = await api("/api/admin/reviews");
  allReviews = data.reviews;
  renderReviews();
}
function renderReviews() {
  const term = $("#reviewSearch").value.trim().toLowerCase();
  const rating = $("#ratingFilter").value;
  const reviews = allReviews.filter(r => (!rating || r.rating === Number(rating)) && `${r.username} ${r.game_name} ${r.comment}`.toLowerCase().includes(term));
  $("#reviewsList").innerHTML = reviews.map(r => `
    <article class="review-card"><div class="review-head"><div><b>${esc(r.username)}</b><div class="stars">${"★".repeat(r.rating)}${"☆".repeat(5-r.rating)}</div></div><span class="status ${esc(r.status)}">${r.status === "approved" ? "معتمد" : r.status === "pending" ? "قيد المراجعة" : "محذوف"}</span></div><p>${esc(r.comment)}</p><footer><span>${esc(r.game_name)} • ${esc(r.created_at?.slice(0,10) || "")}</span><div class="table-actions"><button data-review-status="${r.id}" data-status="${r.status === "approved" ? "pending" : "approved"}">${r.status === "approved" ? "إيقاف" : "اعتماد"}</button><button class="delete" data-review-delete="${r.id}">حذف</button></div></footer></article>`).join("") || '<p class="muted">لا توجد تقييمات مطابقة.</p>';
}

async function loadCategories() {
  const data = await api("/api/admin/categories");
  $("#categoriesGrid").innerHTML = data.categories.map(c => `<article class="category-card"><b>${esc(c.name)}</b><span>${c.count} لعبة</span></article>`).join("") || '<p class="muted">لا توجد تصنيفات بعد.</p>';
}
async function loadMedia() {
  const data = await api("/api/admin/media");
  $("#imageMedia").innerHTML = data.images.map(i => `<a class="media-card" href="${i.url}" target="_blank" style="background-image:url('${i.url}')"></a>`).join("") || '<p class="muted">لا توجد أغلفة مرفوعة.</p>';
  $("#fileMedia").innerHTML = data.files.map(f => `<a class="file-card" href="${f.url}" target="_blank" download>📦 ${esc(f.name)}</a>`).join("") || '<p class="muted">لا توجد ملفات ألعاب مرفوعة.</p>';
}
async function loadSettings() {
  const data = await api("/api/admin/settings");
  const form = $("#settingsForm");
  for (const [key, value] of Object.entries(data.settings || {})) {
    if (form.elements[key]) form.elements[key].value = value;
  }
}

function resetGameForm() {
  const form = $("#gameForm");
  form.reset();
  form.gameId.value = "";
  $("#gameModalTitle").textContent = "إضافة لعبة جديدة";
  $("#gamePreview").classList.remove("open");
  $("#gamePreview").innerHTML = "";
  $("#gameMessage").textContent = "";
}
function openGameForm(game = null) {
  resetGameForm();
  if (game) {
    const form = $("#gameForm");
    form.gameId.value = game.id;
    form.title.value = game.title;
    form.category.value = game.category;
    form.description.value = game.description;
    form.requirements.value = game.requirements || "";
    form.downloadUrl.value = game.download_url || "";
    form.featured.checked = !!game.featured;
    form.size.value = game.size || "";
    form.version.value = game.version || "";
    form.releaseDate.value = game.release_date || "";
    $("#gameModalTitle").textContent = "تعديل: " + game.title;
  }
  openModal("gameModal");
}
$("#addGameBtn").addEventListener("click", () => openGameForm());
$("#gamesTable").addEventListener("click", e => {
  const preview = e.target.closest("[data-preview]");
  const edit = e.target.closest("[data-edit]");
  const del = e.target.closest("[data-delete]");
  if (preview) {
    const game = allGames.find(g => g.id === Number(preview.dataset.preview));
    if (game) openGameForm(game);
  } else if (edit) openGameForm(allGames.find(g => g.id === Number(edit.dataset.edit)));
  else if (del) {
    const game = allGames.find(g => g.id === Number(del.dataset.delete));
    askConfirm("حذف اللعبة؟", `سيتم حذف "${game?.title || "اللعبة"}" وجميع سجلاتها المرتبطة.`, async () => {
      await api("/api/games/" + del.dataset.delete, { method:"DELETE" });
      await Promise.all([loadGames(), loadDashboard(), loadCategories(), loadMedia()]);
    });
  }
});
$("#previewBtn").addEventListener("click", () => {
  const form = $("#gameForm");
  const preview = $("#gamePreview");
  preview.innerHTML = `<b>${esc(form.title.value || "اسم اللعبة")}</b><p>${esc(form.description.value || "لا يوجد وصف.")}</p><small>${esc(form.category.value)} • ${esc(form.size.value || "الحجم غير محدد")} • ${esc(form.version.value || "الإصدار غير محدد")}</small>`;
  preview.classList.toggle("open");
});
$("#gameForm").addEventListener("submit", async e => {
  e.preventDefault();
  const form = e.currentTarget;
  const id = form.gameId.value;
  const fd = new FormData(form);
  fd.delete("gameId");
  try {
    await api(id ? "/api/games/" + id : "/api/games", { method:id ? "PUT" : "POST", body:fd });
    closeModal("gameModal");
    await Promise.all([loadGames(), loadDashboard(), loadCategories(), loadMedia()]);
  } catch (err) {
    $("#gameMessage").textContent = err.message;
  }
});

$("#usersTable").addEventListener("change", async e => {
  const roleSelect = e.target.closest("[data-role]");
  if (!roleSelect) return;
  try {
    await api("/api/admin/users/" + roleSelect.dataset.role, { method:"PUT", headers:{"Content-Type":"application/json"}, body:JSON.stringify({ role:roleSelect.value }) });
    await loadUsers();
  } catch (err) { alert(err.message); await loadUsers(); }
});
$("#usersTable").addEventListener("click", async e => {
  const toggle = e.target.closest("[data-toggle]");
  const del = e.target.closest("[data-user-delete]");
  if (toggle) {
    const user = allUsers.find(u => u.id === Number(toggle.dataset.toggle));
    try {
      await api("/api/admin/users/" + user.id, { method:"PUT", headers:{"Content-Type":"application/json"}, body:JSON.stringify({ status:user.status === "active" ? "suspended" : "active" }) });
      await Promise.all([loadUsers(), loadDashboard()]);
    } catch (err) { alert(err.message); }
  }
  if (del) {
    const user = allUsers.find(u => u.id === Number(del.dataset.userDelete));
    askConfirm("حذف المستخدم؟", `سيتم حذف حساب "${user?.name || "المستخدم"}" وجميع بياناته المرتبطة.`, async () => {
      await api("/api/admin/users/" + del.dataset.userDelete, { method:"DELETE" });
      await Promise.all([loadUsers(), loadDashboard()]);
    });
  }
});

$("#reviewsList").addEventListener("click", async e => {
  const status = e.target.closest("[data-review-status]");
  const del = e.target.closest("[data-review-delete]");
  if (status) {
    await api("/api/admin/reviews/" + status.dataset.reviewStatus, { method:"PUT", headers:{"Content-Type":"application/json"}, body:JSON.stringify({ status:status.dataset.status }) });
    await Promise.all([loadReviews(), loadDashboard()]);
  }
  if (del) askConfirm("حذف التقييم؟", "سيتم حذف هذا التقييم نهائيًا.", async () => {
    await api("/api/admin/reviews/" + del.dataset.reviewDelete, { method:"DELETE" });
    await Promise.all([loadReviews(), loadDashboard()]);
  });
});

$("#settingsForm").addEventListener("submit", async e => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.currentTarget).entries());
  try {
    await api("/api/admin/settings", { method:"PUT", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body) });
    $("#settingsMessage").textContent = "تم حفظ الإعدادات.";
  } catch (err) { $("#settingsMessage").textContent = err.message; }
});

$("#logoutBtn").addEventListener("click", async () => {
  await api("/api/logout", { method:"POST" });
  location.href = location.hostname.endsWith("github.io") ? "../" : "/";
});
["gameSearch","globalSearch"].forEach(id => $("#" + id)?.addEventListener(id === "globalSearch" ? "keydown" : "input", e => {
  if (id === "globalSearch") {
    if (e.key === "Enter") {
      $("#gameSearch").value = e.target.value;
      $$(".nav-item").find(b => b.dataset.section === "games")?.click();
      renderGames();
    }
  } else renderGames();
}));
$("#gameCategoryFilter").addEventListener("change", renderGames);
$("#userSearch").addEventListener("input", renderUsers);
$("#downloadSearch").addEventListener("input", renderDownloads);
$("#reviewSearch").addEventListener("input", renderReviews);
$("#ratingFilter").addEventListener("change", renderReviews);

(async () => {
  if (!(await checkAdmin())) return;
  await Promise.all([loadDashboard(), loadGames(), loadUsers(), loadDownloads(), loadReviews(), loadCategories(), loadMedia(), loadSettings()]);
})();
