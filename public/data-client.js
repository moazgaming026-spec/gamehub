(() => {
  const config = window.GAMEHUB_SUPABASE_CONFIG || {};
  const enabled = Boolean(config.url && config.anonKey && window.supabase?.createClient);
  if (!enabled) {
    window.gamehubCloud = { enabled: false };
    return;
  }

  const client = window.supabase.createClient(config.url, config.anonKey);
  const fail = result => {
    if (result.error) throw new Error(result.error.message || "تعذر تنفيذ الطلب.");
    return result.data;
  };
  const publicUser = row => row ? { id: row.id, name: row.name, email: row.email, role: row.role } : null;

  async function getProfile(id) {
    return fail(await client.from("profiles").select("id,name,email,role,status,created_at").eq("id", id).maybeSingle());
  }
  async function getSignedProfile() {
    const result = fail(await client.auth.getUser());
    if (!result.user) return null;
    const profile = await getProfile(result.user.id);
    if (profile?.status !== "active") {
      await client.auth.signOut();
      return null;
    }
    return profile;
  }
  async function requireAdmin() {
    const profile = await getSignedProfile();
    if (!profile || profile.role !== "admin") throw new Error("هذه الصفحة للمشرفين فقط. سجّل الدخول بحساب مشرف نشط.");
    return profile;
  }
  async function logActivity(action, details) {
    fail(await client.from("activity").insert({ action, details: String(details).slice(0, 500) }));
  }
  async function gameStats(games) {
    if (!games.length) return games;
    const ids = games.map(g => g.id);
    const [downloadRows, reviewRows] = await Promise.all([
      client.from("game_download_counts").select("game_id,downloads").in("game_id", ids),
      client.from("approved_reviews").select("game_id,rating").in("game_id", ids)
    ]);
    fail(downloadRows);
    fail(reviewRows);
    const downloadCounts = new Map(), ratingTotals = new Map();
    for (const row of downloadRows.data) downloadCounts.set(row.game_id, Number(row.downloads) || 0);
    for (const row of reviewRows.data) {
      const current = ratingTotals.get(row.game_id) || { sum: 0, count: 0 };
      current.sum += row.rating;
      current.count += 1;
      ratingTotals.set(row.game_id, current);
    }
    return games.map(game => {
      const ratings = ratingTotals.get(game.id) || { sum: 0, count: 0 };
      return {
        ...game,
        featured: Boolean(game.featured),
        downloads: downloadCounts.get(game.id) || 0,
        review_count: ratings.count,
        average_rating: ratings.count ? Math.round(ratings.sum / ratings.count * 10) / 10 : null
      };
    });
  }
  async function getGames() {
    const rows = fail(await client.from("games").select("*").order("featured", { ascending: false }).order("created_at", { ascending: false }));
    return gameStats(rows);
  }
  async function gameDetails(id) {
    const game = fail(await client.from("games").select("*").eq("id", id).maybeSingle());
    if (!game) throw new Error("اللعبة غير موجودة.");
    const [games, profile] = await Promise.all([gameStats([game]), getSignedProfile()]);
    const reviewsResult = await client.from("approved_reviews").select("rating,comment,reviewer_name,created_at").eq("game_id", id).order("created_at", { ascending: false });
    fail(reviewsResult);
    const favoriteResult = profile
      ? await client.from("favorites").select("game_id").eq("user_id", profile.id).eq("game_id", id).maybeSingle()
      : { data: null, error: null };
    fail(favoriteResult);
    return {
      game: games[0],
      reviews: reviewsResult.data.map(r => ({ ...r, name: r.reviewer_name || "مستخدم" })),
      favorite: Boolean(favoriteResult.data)
    };
  }
  async function uploadAsset(bucket, file) {
    if (!(file instanceof File) || !file.size) return null;
    const extension = file.name.includes(".") ? file.name.split(".").pop().toLowerCase() : "bin";
    const path = `${crypto.randomUUID()}.${extension}`;
    fail(await client.storage.from(bucket).upload(path, file, { contentType: file.type || undefined, upsert: false }));
    return client.storage.from(bucket).getPublicUrl(path).data.publicUrl;
  }
  async function createOrUpdateGame(formData, id) {
    const previous = id ? fail(await client.from("games").select("*").eq("id", id).single()) : null;
    const [cover, downloadFile] = await Promise.all([
      uploadAsset("game-covers", formData.get("cover")),
      uploadAsset("game-files", formData.get("gameFile"))
    ]);
    const downloadUrl = String(formData.get("downloadUrl") || "").trim();
    const savedFile = downloadFile || previous?.download_file || null;
    const savedUrl = downloadUrl || previous?.download_url || null;
    if (!savedFile && !/^https:\/\/\S+$/i.test(savedUrl || "")) {
      throw new Error("أضف رابط تحميل HTTPS رسميًا أو ملفًا مضغوطًا.");
    }
    const row = {
      title: String(formData.get("title") || "").trim(),
      category: String(formData.get("category") || "Adventure"),
      description: String(formData.get("description") || "").trim(),
      requirements: String(formData.get("requirements") || "راجع صفحة المطور لمتطلبات التشغيل."),
      size: String(formData.get("size") || "").slice(0, 50),
      version: String(formData.get("version") || "").slice(0, 30),
      release_date: String(formData.get("releaseDate") || "") || null,
      download_url: savedUrl,
      download_file: savedFile,
      featured: formData.get("featured") === "on" || formData.get("featured") === "true"
    };
    if (!row.title || !row.description) throw new Error("اسم اللعبة والوصف مطلوبان.");
    if (cover) row.cover = cover;
    const saved = id
      ? fail(await client.from("games").update(row).eq("id", id).select().single())
      : fail(await client.from("games").insert(row).select().single());
    await logActivity(id ? "game_updated" : "game_added", saved.title);
    return { game: (await gameStats([saved]))[0] };
  }
  async function countRows(table) {
    const result = await client.from(table).select("id", { count: "exact", head: true });
    fail(result);
    return result.count || 0;
  }
  async function adminStats() {
    await requireAdmin();
    const [gamesResult, usersResult, downloadResult, reviewResult, downloads, games, latestUsers, activity] = await Promise.all([
      countRows("games"), countRows("profiles"), countRows("downloads"), countRows("reviews"),
      client.from("downloads").select("id,game_id,created_at"),
      client.from("games").select("*").order("created_at", { ascending: false }),
      client.from("profiles").select("id,name,email,role,status,created_at").order("created_at", { ascending: false }).limit(6),
      client.from("activity").select("*").order("created_at", { ascending: false }).limit(12)
    ]);
    fail(downloads); fail(games); fail(latestUsers); fail(activity);
    const fullGames = await gameStats(games.data);
    const gameNames = new Map(fullGames.map(g => [g.id, g.title]));
    const today = new Date();
    today.setDate(today.getDate() - 29);
    const chartCounts = new Map();
    for (const download of downloads.data) {
      const date = download.created_at.slice(0, 10);
      if (new Date(date) >= today) chartCounts.set(date, (chartCounts.get(date) || 0) + 1);
    }
    const chart = [...chartCounts].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count }));
    const topGames = [...fullGames].sort((a, b) => b.downloads - a.downloads).slice(0, 6);
    return {
      games: gamesResult,
      users: usersResult,
      downloads: downloadResult,
      reviews: reviewResult,
      chart,
      recentGames: fullGames.slice(0, 6),
      latestUsers: latestUsers.data,
      topGames: topGames.map(g => ({ id: g.id, title: g.title, cover: g.cover, downloads: g.downloads })),
      activity: activity.data,
      gameNames
    };
  }
  async function adminUsers() {
    await requireAdmin();
    return fail(await client.from("profiles").select("id,name,email,role,status,created_at").order("created_at", { ascending: false }));
  }
  async function adminDownloads() {
    await requireAdmin();
    const [downloads, games, profiles] = await Promise.all([
      client.from("downloads").select("*").order("created_at", { ascending: false }),
      client.from("games").select("id,title"),
      client.from("profiles").select("id,name,email")
    ]);
    fail(downloads); fail(games); fail(profiles);
    const gameMap = new Map(games.data.map(g => [g.id, g.title]));
    const profileMap = new Map(profiles.data.map(p => [p.id, p]));
    return downloads.data.map(d => ({
      ...d,
      game_name: gameMap.get(d.game_id) || "لعبة محذوفة",
      username: profileMap.get(d.user_id)?.name || null,
      email: profileMap.get(d.user_id)?.email || null
    }));
  }
  async function adminReviews() {
    await requireAdmin();
    const [reviews, games, profiles] = await Promise.all([
      client.from("reviews").select("*").order("created_at", { ascending: false }),
      client.from("games").select("id,title"),
      client.from("profiles").select("id,name,email")
    ]);
    fail(reviews); fail(games); fail(profiles);
    const gameMap = new Map(games.data.map(g => [g.id, g.title]));
    const profileMap = new Map(profiles.data.map(p => [p.id, p]));
    return reviews.data.map(r => ({
      ...r,
      game_name: gameMap.get(r.game_id) || "لعبة محذوفة",
      username: profileMap.get(r.user_id)?.name || "مستخدم",
      email: profileMap.get(r.user_id)?.email || ""
    }));
  }

  async function api(url, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const pathname = url.split("?")[0];
    const route = pathname.replace(/^\/api/, "");
    const segments = route.split("/").filter(Boolean).map(decodeURIComponent);
    const jsonBody = typeof options.body === "string" ? JSON.parse(options.body) : options.body;

    if (pathname === "/api/me" && method === "GET") return { user: publicUser(await getSignedProfile()) };
    if (pathname === "/api/login" && method === "POST") {
      const result = fail(await client.auth.signInWithPassword({ email: jsonBody.email, password: jsonBody.password }));
      const profile = await getProfile(result.user.id);
      if (!profile || profile.status !== "active") {
        await client.auth.signOut();
        throw new Error("تم تعليق الحساب أو لم يتم إعداد ملف المستخدم.");
      }
      return { user: publicUser(profile) };
    }
    if (pathname === "/api/register" && method === "POST") {
      const result = fail(await client.auth.signUp({
        email: jsonBody.email,
        password: jsonBody.password,
        options: { data: { name: String(jsonBody.name || "").trim().slice(0, 60) } }
      }));
      if (!result.session) return { user: null, requiresConfirmation: true };
      return { user: publicUser(await getProfile(result.user.id)) };
    }
    if (pathname === "/api/logout" && method === "POST") {
      fail(await client.auth.signOut());
      return { ok: true };
    }
    if (pathname === "/api/games" && method === "GET") return { games: await getGames() };
    if (segments[0] === "games" && segments[1] && segments[2] === "download" && method === "GET") {
      const detail = await gameDetails(segments[1]);
      const profile = await getSignedProfile();
      fail(await client.from("downloads").insert({ game_id: detail.game.id, user_id: profile?.id || null }));
      const download = detail.game.download_file || detail.game.download_url;
      if (!download) throw new Error("رابط التحميل غير متاح.");
      return { url: download };
    }
    if (segments[0] === "games" && segments[1] && segments.length === 2 && method === "GET") {
      return gameDetails(segments[1]);
    }
    if (segments[0] === "games" && segments.length === 1 && method === "POST") {
      await requireAdmin();
      return createOrUpdateGame(options.body, null);
    }
    if (segments[0] === "games" && segments[1] && method === "PUT") {
      await requireAdmin();
      return createOrUpdateGame(options.body, segments[1]);
    }
    if (segments[0] === "games" && segments[1] && method === "DELETE") {
      await requireAdmin();
      const game = fail(await client.from("games").select("title").eq("id", segments[1]).single());
      fail(await client.from("games").delete().eq("id", segments[1]));
      await logActivity("game_deleted", game.title);
      return { ok: true };
    }
    if (segments[0] === "games" && segments[1] && segments[2] === "favorite" && method === "POST") {
      const profile = await getSignedProfile();
      if (!profile) throw new Error("سجّل الدخول أولاً.");
      const existing = await client.from("favorites").select("game_id").eq("user_id", profile.id).eq("game_id", segments[1]).maybeSingle();
      fail(existing);
      if (existing.data) fail(await client.from("favorites").delete().eq("user_id", profile.id).eq("game_id", segments[1]));
      else fail(await client.from("favorites").insert({ user_id: profile.id, game_id: segments[1] }));
      return { favorite: !existing.data };
    }
    if (pathname === "/api/me/favorites" && method === "GET") {
      const profile = await getSignedProfile();
      if (!profile) throw new Error("سجّل الدخول أولاً.");
      const rows = fail(await client.from("favorites").select("games(*)").eq("user_id", profile.id));
      return { games: await gameStats(rows.map(r => r.games).filter(Boolean)) };
    }
    if (segments[0] === "games" && segments[1] && segments[2] === "reviews" && method === "POST") {
      const profile = await getSignedProfile();
      if (!profile) throw new Error("سجّل الدخول أولاً.");
      const rating = Number(jsonBody.rating), comment = String(jsonBody.comment || "").trim();
      if (!Number.isInteger(rating) || rating < 1 || rating > 5 || comment.length < 3 || comment.length > 500) throw new Error("التقييم أو التعليق غير صالح.");
      const existing = await client.from("reviews").select("id").eq("user_id", profile.id).eq("game_id", segments[1]).maybeSingle();
      fail(existing);
      if (existing.data) {
        fail(await client.from("reviews").update({ rating, comment }).eq("id", existing.data.id));
      } else {
        fail(await client.from("reviews").insert({ user_id: profile.id, game_id: segments[1], rating, comment }));
      }
      return { ok: true };
    }
    if (pathname === "/api/admin/stats" && method === "GET") return adminStats();
    if (pathname === "/api/admin/users" && method === "GET") return { users: await adminUsers() };
    if (segments[0] === "admin" && segments[1] === "users" && segments[2] && method === "PUT") {
      await requireAdmin();
      const target = await getProfile(segments[2]);
      if (!target) throw new Error("المستخدم غير موجود.");
      fail(await client.rpc("admin_update_profile", {
        target_id: segments[2],
        new_role: jsonBody.role || target.role,
        new_status: jsonBody.status || target.status
      }));
      return { user: await getProfile(segments[2]) };
    }
    if (segments[0] === "admin" && segments[1] === "users" && segments[2] && method === "DELETE") {
      await requireAdmin();
      fail(await client.rpc("admin_delete_user", { target_id: segments[2] }));
      return { ok: true };
    }
    if (pathname === "/api/admin/downloads" && method === "GET") return { downloads: await adminDownloads() };
    if (pathname === "/api/admin/reviews" && method === "GET") return { reviews: await adminReviews() };
    if (segments[0] === "admin" && segments[1] === "reviews" && segments[2] && method === "PUT") {
      await requireAdmin();
      if (!["approved", "pending", "removed"].includes(jsonBody.status)) throw new Error("حالة التقييم غير صالحة.");
      fail(await client.from("reviews").update({ status: jsonBody.status }).eq("id", segments[2]));
      await logActivity("review_updated", `Review #${segments[2]}: ${jsonBody.status}`);
      return { ok: true };
    }
    if (segments[0] === "admin" && segments[1] === "reviews" && segments[2] && method === "DELETE") {
      await requireAdmin();
      fail(await client.from("reviews").delete().eq("id", segments[2]));
      await logActivity("review_deleted", `Review #${segments[2]}`);
      return { ok: true };
    }
    if (pathname === "/api/admin/settings" && method === "GET") {
      await requireAdmin();
      const rows = fail(await client.from("settings").select("key,value"));
      return { settings: Object.fromEntries(rows.map(row => [row.key, row.value])) };
    }
    if (pathname === "/api/admin/settings" && method === "PUT") {
      await requireAdmin();
      const allowed = ["website_name", "website_logo", "primary_color", "banner", "description", "social_links"];
      const rows = allowed.filter(key => Object.hasOwn(jsonBody, key)).map(key => ({ key, value: String(jsonBody[key]).slice(0, 5000) }));
      if (rows.length) fail(await client.from("settings").upsert(rows));
      await logActivity("settings_updated", "Website settings");
      return { ok: true };
    }
    if (pathname === "/api/admin/categories" && method === "GET") {
      await requireAdmin();
      const rows = fail(await client.from("games").select("category"));
      const counts = new Map();
      for (const row of rows) counts.set(row.category, (counts.get(row.category) || 0) + 1);
      return { categories: [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => ({ name, count })) };
    }
    if (pathname === "/api/admin/media" && method === "GET") {
      await requireAdmin();
      const [images, files] = await Promise.all([
        client.storage.from("game-covers").list("", { limit: 100 }),
        client.storage.from("game-files").list("", { limit: 100 })
      ]);
      fail(images); fail(files);
      const withUrls = (bucket, items) => items.map(item => ({
        name: item.name,
        url: client.storage.from(bucket).getPublicUrl(item.name).data.publicUrl
      }));
      return { images: withUrls("game-covers", images.data), files: withUrls("game-files", files.data) };
    }
    throw new Error(`مسار Supabase غير مدعوم: ${method} ${pathname}`);
  }

  window.gamehubCloud = { enabled: true, api };
})();
