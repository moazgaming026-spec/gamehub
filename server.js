require("dotenv").config();
const express = require("express");
const cookieSession = require("cookie-session");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const SERVERLESS_ROOT = process.env.VERCEL ? "/tmp/gamehub" : ROOT;
const DATA_DIR = path.join(SERVERLESS_ROOT, "data");
const COVER_DIR = path.join(SERVERLESS_ROOT, "uploads", "covers");
const GAME_DIR = path.join(SERVERLESS_ROOT, "uploads", "games");
for (const dir of [DATA_DIR, COVER_DIR, GAME_DIR]) fs.mkdirSync(dir, { recursive: true });

const db = new Database(path.join(DATA_DIR, "gamehub.sqlite"));
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 email TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS games (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 title TEXT NOT NULL,
 category TEXT NOT NULL DEFAULT 'Adventure',
 description TEXT NOT NULL,
 requirements TEXT NOT NULL DEFAULT 'راجع صفحة المطور لمتطلبات التشغيل.',
 cover TEXT,
 download_url TEXT,
 download_file TEXT,
 featured INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS favorites (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
 PRIMARY KEY(user_id, game_id)
);
CREATE TABLE IF NOT EXISTS reviews (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
 rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
 comment TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(user_id, game_id)
);
CREATE TABLE IF NOT EXISTS downloads (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
 game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

function ensureColumns(table, columns) {
  const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
  for (const column of columns) {
    if (!existing.has(column.name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column.name} ${column.type}`);
  }
}
ensureColumns("users", [
  { name: "status", type: "TEXT NOT NULL DEFAULT 'active'" }
]);
ensureColumns("games", [
  { name: "size", type: "TEXT NOT NULL DEFAULT ''" },
  { name: "version", type: "TEXT NOT NULL DEFAULT ''" },
  { name: "release_date", type: "TEXT" }
]);
ensureColumns("reviews", [
  { name: "status", type: "TEXT NOT NULL DEFAULT 'approved'" }
]);
ensureColumns("downloads", [
  { name: "status", type: "TEXT NOT NULL DEFAULT 'completed'" }
]);
db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  details TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

const count = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role='admin'").get().n;
if (!count && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
  const hash = bcrypt.hashSync(process.env.ADMIN_PASSWORD, 12);
  db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,'admin')")
    .run(process.env.ADMIN_NAME || "GAMEHUB Admin", process.env.ADMIN_EMAIL.toLowerCase(), hash);
  console.log("Initial admin account created from .env");
}

app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieSession({
  name: "gamehub.sid",
  keys: [process.env.SESSION_SECRET || "development-only-change-this-secret"],
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  maxAge: 7 * 24 * 60 * 60 * 1000
}));
app.use(express.static(path.join(ROOT, "public")));
app.use("/uploads/covers", express.static(COVER_DIR));
app.use("/uploads/games", express.static(GAME_DIR));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false });
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, file.fieldname === "cover" ? COVER_DIR : GAME_DIR),
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname).toLowerCase())
  }),
  limits: { fileSize: 500 * 1024 * 1024, files: 2 },
  fileFilter: (req, file, cb) => {
    if (file.fieldname === "cover") {
      return cb(null, ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype));
    }
    if (file.fieldname === "gameFile") {
      return cb(null, [".zip", ".7z", ".rar"].includes(path.extname(file.originalname).toLowerCase()));
    }
    cb(null, false);
  }
});

function publicUser(user) {
  return user ? { id: user.id, name: user.name, email: user.email, role: user.role } : null;
}
function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: "سجّل الدخول أولاً." });
  next();
}
function requireAdmin(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: "سجّل الدخول أولاً." });
  const user = db.prepare("SELECT role,status FROM users WHERE id=?").get(req.session.userId);
  if (!user || user.role !== "admin" || user.status !== "active") return res.status(403).json({ error: "هذه الصفحة للإدارة فقط." });
  next();
}
function gameById(id) {
  return db.prepare(`
    SELECT g.*,
      (SELECT COUNT(*) FROM downloads d WHERE d.game_id=g.id) AS downloads,
      (SELECT ROUND(AVG(rating),1) FROM reviews r WHERE r.game_id=g.id AND r.status='approved') AS average_rating,
      (SELECT COUNT(*) FROM reviews r WHERE r.game_id=g.id AND r.status='approved') AS review_count
    FROM games g WHERE g.id=?
  `).get(id);
}
function cleanGame(g) {
  return { ...g, featured: Boolean(g.featured) };
}
function logActivity(action, details) {
  db.prepare("INSERT INTO activity(action,details) VALUES(?,?)").run(action, String(details).slice(0, 500));
}

app.get("/api/me", (req, res) => {
  const user = req.session.userId ? db.prepare("SELECT * FROM users WHERE id=?").get(req.session.userId) : null;
  res.json({ user: publicUser(user) });
});
app.post("/api/register", authLimiter, async (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name?.trim() || !/^\S+@\S+\.\S+$/.test(email || "") || !password || password.length < 8)
    return res.status(400).json({ error: "اكتب الاسم وبريدًا صحيحًا وكلمة مرور من 8 أحرف على الأقل." });
  try {
    const hash = await bcrypt.hash(password, 12);
    const info = db.prepare("INSERT INTO users(name,email,password_hash) VALUES(?,?,?)")
      .run(name.trim().slice(0,60), email.trim().toLowerCase(), hash);
    req.session.userId = info.lastInsertRowid;
    res.json({ user: publicUser(db.prepare("SELECT * FROM users WHERE id=?").get(info.lastInsertRowid)) });
  } catch (e) {
    res.status(409).json({ error: "البريد الإلكتروني مستخدم بالفعل." });
  }
});
app.post("/api/login", authLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  const user = db.prepare("SELECT * FROM users WHERE email=?").get((email || "").trim().toLowerCase());
  if (!user || !(await bcrypt.compare(password || "", user.password_hash)))
    return res.status(401).json({ error: "البريد الإلكتروني أو كلمة المرور غير صحيحة." });
  if (user.status !== "active") return res.status(403).json({ error: "تم تعليق هذا الحساب." });
  req.session.userId = user.id;
  res.json({ user: publicUser(user) });
});
app.post("/api/logout", (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get("/api/games", (req, res) => {
  const games = db.prepare(`
    SELECT g.*,
      (SELECT COUNT(*) FROM downloads d WHERE d.game_id=g.id) AS downloads,
      (SELECT ROUND(AVG(rating),1) FROM reviews r WHERE r.game_id=g.id) AS average_rating,
      (SELECT COUNT(*) FROM reviews r WHERE r.game_id=g.id) AS review_count
    FROM games g ORDER BY g.featured DESC, g.created_at DESC
  `).all().map(cleanGame);
  res.json({ games });
});
app.get("/api/games/:id", (req, res) => {
  const game = gameById(Number(req.params.id));
  if (!game) return res.status(404).json({ error: "اللعبة غير موجودة." });
  const reviews = db.prepare(`SELECT r.rating,r.comment,r.created_at,u.name FROM reviews r JOIN users u ON u.id=r.user_id WHERE r.game_id=? AND r.status='approved' ORDER BY r.created_at DESC`).all(game.id);
  const favorite = req.session.userId ? Boolean(db.prepare("SELECT 1 FROM favorites WHERE user_id=? AND game_id=?").get(req.session.userId, game.id)) : false;
  res.json({ game: cleanGame(game), reviews, favorite });
});
app.post("/api/games", requireAdmin, upload.fields([{ name: "cover", maxCount: 1 }, { name: "gameFile", maxCount: 1 }]), (req, res) => {
  const { title, category, description, requirements, downloadUrl, featured, size, version, releaseDate } = req.body;
  if (!title?.trim() || !description?.trim()) return res.status(400).json({ error: "اسم اللعبة والوصف مطلوبان." });
  if (!req.files?.gameFile?.[0] && !/^https:\/\/\S+/i.test(downloadUrl || "")) return res.status(400).json({ error: "أضف رابط تحميل HTTPS رسميًا أو ملف ZIP/7Z/RAR تملك حق توزيعه." });
  const cover = req.files?.cover?.[0]?.filename || null;
  const gameFile = req.files?.gameFile?.[0]?.filename || null;
  const info = db.prepare("INSERT INTO games(title,category,description,requirements,cover,download_url,download_file,featured,size,version,release_date) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(title.trim(), category || "Adventure", description.trim(), requirements || "راجع صفحة المطور لمتطلبات التشغيل.", cover, downloadUrl || null, gameFile, featured === "on" || featured === "true" ? 1 : 0, String(size || "").slice(0,50), String(version || "").slice(0,30), releaseDate || null);
  logActivity("game_added", title.trim());
  res.json({ game: cleanGame(gameById(info.lastInsertRowid)) });
});
app.put("/api/games/:id", requireAdmin, upload.fields([{ name: "cover", maxCount: 1 }, { name: "gameFile", maxCount: 1 }]), (req, res) => {
  const old = gameById(Number(req.params.id));
  if (!old) return res.status(404).json({ error: "اللعبة غير موجودة." });
  const { title, category, description, requirements, downloadUrl, featured, size, version, releaseDate } = req.body;
  const cover = req.files?.cover?.[0]?.filename || old.cover;
  const gameFile = req.files?.gameFile?.[0]?.filename || old.download_file;
  const url = downloadUrl || old.download_url;
  if (!gameFile && !/^https:\/\/\S+/i.test(url || "")) return res.status(400).json({ error: "اللعبة تحتاج إلى رابط تحميل رسمي أو ملف." });
  db.prepare("UPDATE games SET title=?,category=?,description=?,requirements=?,cover=?,download_url=?,download_file=?,featured=?,size=?,version=?,release_date=? WHERE id=?")
    .run((title || old.title).trim(), category || old.category, (description || old.description).trim(), requirements || old.requirements, cover, url, gameFile, featured === "on" || featured === "true" ? 1 : 0, size ?? old.size ?? "", version ?? old.version ?? "", releaseDate || old.release_date || null, old.id);
  logActivity("game_updated", title || old.title);
  res.json({ game: cleanGame(gameById(old.id)) });
});
app.delete("/api/games/:id", requireAdmin, (req, res) => {
  const game = gameById(Number(req.params.id));
  if (!game) return res.status(404).json({ error: "اللعبة غير موجودة." });
  db.prepare("DELETE FROM games WHERE id=?").run(game.id);
  logActivity("game_deleted", game.title);
  res.json({ ok: true });
});
app.get("/api/games/:id/download", (req, res) => {
  const game = gameById(Number(req.params.id));
  if (!game) return res.status(404).send("اللعبة غير موجودة.");
  db.prepare("INSERT INTO downloads(user_id,game_id) VALUES(?,?)").run(req.session.userId || null, game.id);
  if (game.download_file) {
    const filePath = path.join(GAME_DIR, path.basename(game.download_file));
    if (!fs.existsSync(filePath)) return res.status(404).send("ملف اللعبة غير موجود على الخادم.");
    return res.download(filePath, path.basename(filePath));
  }
  if (game.download_url) return res.redirect(game.download_url);
  res.status(404).send("رابط التحميل غير متاح.");
});
app.post("/api/games/:id/favorite", requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!gameById(id)) return res.status(404).json({ error: "اللعبة غير موجودة." });
  const exists = db.prepare("SELECT 1 FROM favorites WHERE user_id=? AND game_id=?").get(req.session.userId, id);
  if (exists) db.prepare("DELETE FROM favorites WHERE user_id=? AND game_id=?").run(req.session.userId, id);
  else db.prepare("INSERT INTO favorites(user_id,game_id) VALUES(?,?)").run(req.session.userId, id);
  res.json({ favorite: !exists });
});
app.get("/api/me/favorites", requireAuth, (req, res) => {
  const games = db.prepare(`SELECT g.* FROM favorites f JOIN games g ON g.id=f.game_id WHERE f.user_id=? ORDER BY g.title`).all(req.session.userId);
  res.json({ games: games.map(cleanGame) });
});
app.post("/api/games/:id/reviews", requireAuth, (req, res) => {
  const id = Number(req.params.id), rating = Number(req.body.rating), comment = (req.body.comment || "").trim();
  if (!gameById(id)) return res.status(404).json({ error: "اللعبة غير موجودة." });
  if (!Number.isInteger(rating) || rating < 1 || rating > 5 || comment.length < 3 || comment.length > 500)
    return res.status(400).json({ error: "اختر تقييمًا من 1 إلى 5 واكتب تعليقًا من 3 إلى 500 حرف." });
  db.prepare(`INSERT INTO reviews(user_id,game_id,rating,comment) VALUES(?,?,?,?)
    ON CONFLICT(user_id,game_id) DO UPDATE SET rating=excluded.rating,comment=excluded.comment,created_at=CURRENT_TIMESTAMP`)
    .run(req.session.userId, id, rating, comment);
  res.json({ ok: true });
});
app.get("/api/admin/stats", requireAdmin, (req, res) => {
  const chart = db.prepare(`
    SELECT substr(created_at,1,10) AS date, COUNT(*) AS count
    FROM downloads
    WHERE created_at >= date('now','-29 days')
    GROUP BY substr(created_at,1,10)
    ORDER BY date
  `).all();
  res.json({
    games: db.prepare("SELECT COUNT(*) n FROM games").get().n,
    users: db.prepare("SELECT COUNT(*) n FROM users").get().n,
    downloads: db.prepare("SELECT COUNT(*) n FROM downloads").get().n,
    reviews: db.prepare("SELECT COUNT(*) n FROM reviews").get().n,
    chart,
    recentGames: db.prepare("SELECT g.*, (SELECT COUNT(*) FROM downloads d WHERE d.game_id=g.id) downloads FROM games g ORDER BY g.created_at DESC LIMIT 6").all().map(cleanGame),
    latestUsers: db.prepare("SELECT id,name,email,role,status,created_at FROM users ORDER BY created_at DESC LIMIT 6").all(),
    topGames: db.prepare(`SELECT g.id,g.title,g.cover,COUNT(d.id) AS downloads FROM games g LEFT JOIN downloads d ON d.game_id=g.id GROUP BY g.id ORDER BY downloads DESC LIMIT 6`).all(),
    activity: db.prepare("SELECT * FROM activity ORDER BY created_at DESC LIMIT 12").all()
  });
});
app.get("/admin", (req, res) => res.sendFile(path.join(ROOT, "public", "admin.html")));
app.get("/api/admin/users", requireAdmin, (req, res) => {
  res.json({ users: db.prepare("SELECT id,name,email,role,status,created_at FROM users ORDER BY created_at DESC").all() });
});
app.put("/api/admin/users/:id", requireAdmin, (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id=?").get(Number(req.params.id));
  if (!user) return res.status(404).json({ error: "المستخدم غير موجود." });
  const role = ["user", "admin"].includes(req.body.role) ? req.body.role : user.role;
  const status = ["active", "suspended"].includes(req.body.status) ? req.body.status : user.status;
  if (user.role === "admin" && role !== "admin" && db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin'").get().n === 1)
    return res.status(400).json({ error: "لا يمكن إزالة دور المشرف الوحيد." });
  db.prepare("UPDATE users SET role=?,status=? WHERE id=?").run(role, status, user.id);
  logActivity("user_updated", `${user.name}: ${role}, ${status}`);
  res.json({ user: db.prepare("SELECT id,name,email,role,status,created_at FROM users WHERE id=?").get(user.id) });
});
app.delete("/api/admin/users/:id", requireAdmin, (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id=?").get(Number(req.params.id));
  if (!user) return res.status(404).json({ error: "المستخدم غير موجود." });
  if (user.role === "admin" && db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin'").get().n === 1)
    return res.status(400).json({ error: "لا يمكن حذف المشرف الوحيد." });
  db.prepare("DELETE FROM users WHERE id=?").run(user.id);
  logActivity("user_deleted", user.name);
  res.json({ ok: true });
});
app.get("/api/admin/downloads", requireAdmin, (req, res) => {
  const downloads = db.prepare(`
    SELECT d.id,d.status,d.created_at,g.title AS game_name,u.name AS username,u.email
    FROM downloads d
    JOIN games g ON g.id=d.game_id
    LEFT JOIN users u ON u.id=d.user_id
    ORDER BY d.created_at DESC
  `).all();
  res.json({ downloads });
});
app.get("/api/admin/reviews", requireAdmin, (req, res) => {
  const reviews = db.prepare(`
    SELECT r.id,r.rating,r.comment,r.status,r.created_at,u.name AS username,u.email,g.title AS game_name
    FROM reviews r
    JOIN users u ON u.id=r.user_id
    JOIN games g ON g.id=r.game_id
    ORDER BY r.created_at DESC
  `).all();
  res.json({ reviews });
});
app.put("/api/admin/reviews/:id", requireAdmin, (req, res) => {
  if (!["approved", "pending", "removed"].includes(req.body.status))
    return res.status(400).json({ error: "حالة التقييم غير صالحة." });
  const review = db.prepare("SELECT * FROM reviews WHERE id=?").get(Number(req.params.id));
  if (!review) return res.status(404).json({ error: "التقييم غير موجود." });
  db.prepare("UPDATE reviews SET status=? WHERE id=?").run(req.body.status, review.id);
  logActivity("review_updated", `Review #${review.id}: ${req.body.status}`);
  res.json({ ok: true });
});
app.delete("/api/admin/reviews/:id", requireAdmin, (req, res) => {
  const review = db.prepare("SELECT * FROM reviews WHERE id=?").get(Number(req.params.id));
  if (!review) return res.status(404).json({ error: "التقييم غير موجود." });
  db.prepare("DELETE FROM reviews WHERE id=?").run(review.id);
  logActivity("review_deleted", `Review #${review.id}`);
  res.json({ ok: true });
});
app.get("/api/admin/settings", requireAdmin, (req, res) => {
  const rows = db.prepare("SELECT key,value FROM settings").all();
  res.json({ settings: Object.fromEntries(rows.map(r => [r.key, r.value])) });
});
app.put("/api/admin/settings", requireAdmin, (req, res) => {
  const allowed = ["website_name", "website_logo", "primary_color", "banner", "description", "social_links"];
  const tx = db.transaction(() => {
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(req.body, key))
        db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
          .run(key, String(req.body[key]).slice(0, 5000));
    }
  });
  tx();
  logActivity("settings_updated", "Website settings");
  res.json({ ok: true });
});
app.get("/api/admin/categories", requireAdmin, (req, res) => {
  res.json({ categories: db.prepare("SELECT category AS name, COUNT(*) AS count FROM games GROUP BY category ORDER BY category").all() });
});
app.get("/api/admin/media", requireAdmin, (req, res) => {
  res.json({
    images: fs.readdirSync(COVER_DIR).filter(name => !name.startsWith(".")).map(name => ({ name, url: `/uploads/covers/${encodeURIComponent(name)}` })),
    files: fs.readdirSync(GAME_DIR).filter(name => !name.startsWith(".")).map(name => ({ name, url: `/uploads/games/${encodeURIComponent(name)}` }))
  });
});
app.get("*", (req, res) => res.sendFile(path.join(ROOT, "public", "index.html")));
app.use((err, req, res, next) => {
  console.error(err);
  if (err instanceof multer.MulterError) return res.status(400).json({ error: "تعذر رفع الملف. تأكد من نوعه وحجمه (الحد الأقصى 500MB)." });
  res.status(500).json({ error: "حدث خطأ غير متوقع في الخادم." });
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`GAMEHUB is running at http://localhost:${PORT}`));
}

module.exports = app;
