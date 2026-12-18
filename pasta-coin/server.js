"use strict";
/* Pasta Coin - servidor sin dependencias (solo Node 18+).
   Datos en DATA_DIR/data.json (escritura atómica). Catálogo en catalog.json. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "data.json");
const CATALOG_FILE = path.join(__dirname, "catalog.json");
const PUBLIC_DIR = path.join(__dirname, "public");
const DAY = 86400000;
const SESSION_DAYS = 60;
const ADMIN_SESSION_HOURS = 8;

/* ---------- Persistencia ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
let db;
function save() {
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DATA_FILE);
}
function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(secret, salt, 32);
  return salt.toString("hex") + ":" + h.toString("hex");
}
function checkSecret(secret, stored) {
  const [s, h] = String(stored || "").split(":");
  if (!s || !h) return false;
  const calc = crypto.scryptSync(secret, Buffer.from(s, "hex"), 32);
  const want = Buffer.from(h, "hex");
  return want.length === calc.length && crypto.timingSafeEqual(calc, want);
}
function loadDb() {
  if (fs.existsSync(DATA_FILE)) {
    db = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    return;
  }
  db = { customers: [], movements: [], vouchers: [], sessions: [], adminHash: null };
  let pass = process.env.ADMIN_PASSWORD;
  if (!pass) {
    pass = crypto.randomBytes(6).toString("base64url");
    console.log("\n=== CLAVE DE ADMINISTRADOR INICIAL (guardala y cambiala): " + pass + " ===\n");
  }
  db.adminHash = hashSecret(pass);
  save();
}
loadDb();

function catalog() { return JSON.parse(fs.readFileSync(CATALOG_FILE, "utf8")); }

/* ---------- Utilidades ---------- */
const sha = t => crypto.createHash("sha256").update(t).digest("hex");
const normPhone = v => String(v || "").replace(/\D/g, "");
const newId = () => crypto.randomBytes(9).toString("base64url");
const adminSessions = new Map(); // tokenHash -> expires (en memoria; al reiniciar se pide la clave de nuevo)

function genCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = "PC-";
    for (let i = 0; i < 6; i++) code += alphabet[crypto.randomInt(alphabet.length)];
  } while (db.vouchers.some(v => v.code === code));
  return code;
}
function addMovement(customerId, type, description, delta) {
  db.movements.unshift({ id: newId(), customerId, at: Date.now(), type, description, delta });
}
function voucherStatus(v) {
  if (v.status === "used") return "used";
  return Date.now() > v.expiresAt ? "expired" : "pending";
}

/* Límite de intentos: 8 fallos / 15 min por clave */
const fails = new Map();
function tooMany(key) {
  const f = fails.get(key);
  return f && f.until > Date.now() && f.n >= 8;
}
function noteFail(key) {
  const now = Date.now();
  const f = fails.get(key);
  if (!f || f.until < now) fails.set(key, { n: 1, until: now + 15 * 60000 });
  else f.n++;
}
setInterval(() => { const now = Date.now(); for (const [k, f] of fails) if (f.until < now) fails.delete(k); }, 60000).unref();

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = msg => new HttpError(400, msg);

/* ---------- Sesiones (cookies) ---------- */
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function setCookie(req, res, name, value, maxAgeSec) {
  const secure = req.headers["x-forwarded-proto"] === "https" || req.socket.encrypted;
  const c = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}` + (secure ? "; Secure" : "");
  const prev = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", prev ? [].concat(prev, c) : c);
}
function customerFromReq(req) {
  const t = parseCookies(req).pc_session;
  if (!t) return null;
  const h = sha(t);
  const s = db.sessions.find(x => x.tokenHash === h && x.expires > Date.now());
  return s ? db.customers.find(c => c.id === s.customerId) || null : null;
}
function isAdmin(req) {
  const t = parseCookies(req).pc_admin;
  if (!t) return false;
  const exp = adminSessions.get(sha(t));
  return !!exp && exp > Date.now();
}
function startSession(req, res, customer) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  db.sessions = db.sessions.filter(s => s.expires > now);
  db.sessions.push({ tokenHash: sha(token), customerId: customer.id, expires: now + SESSION_DAYS * DAY });
  save();
  setCookie(req, res, "pc_session", token, SESSION_DAYS * 86400);
}

/* ---------- Vistas de datos ---------- */
function publicCustomer(c) { return { id: c.id, name: c.name, phone: c.phone, balance: c.balance }; }
function publicVoucher(v) { return { ...v, status: voucherStatus(v), customerId: undefined }; }
function config(cat) {
  return { pointStep: cat.pointStep, pointsPerStep: cat.pointsPerStep, voucherDays: cat.voucherDays };
}

/* ---------- Rutas ---------- */
const routes = {};
const route = (m, p, fn) => { routes[m + " " + p] = fn; };

route("POST", "/api/register", (req, res, body) => {
  const name = String(body.name || "").trim().slice(0, 60);
  const phone = normPhone(body.phone);
  const password = String(body.password || "");
  if (name.length < 2) throw bad("Ingresá tu nombre.");
  if (phone.length < 8 || phone.length > 15) throw bad("Ingresá un teléfono válido (8 a 15 dígitos).");
  if (password.length < 6 || password.length > 100) throw bad("La clave debe tener al menos 6 caracteres.");
  if (db.customers.some(c => c.phone === phone)) throw new HttpError(409, "Ese teléfono ya está registrado. Ingresá con tu clave.");
  const c = { id: newId(), name, phone, passHash: hashSecret(password), balance: 0, createdAt: Date.now() };
  db.customers.push(c);
  startSession(req, res, c);
  return { customer: publicCustomer(c) };
});

route("POST", "/api/login", (req, res, body) => {
  const phone = normPhone(body.phone);
  const key = "c:" + phone + ":" + req.socket.remoteAddress;
  if (tooMany(key)) throw new HttpError(429, "Demasiados intentos. Probá de nuevo en 15 minutos.");
  const c = db.customers.find(x => x.phone === phone);
  if (!c || !checkSecret(String(body.password || ""), c.passHash)) {
    noteFail(key);
    throw new HttpError(401, "Teléfono o clave incorrectos.");
  }
  fails.delete(key);
  startSession(req, res, c);
  return { customer: publicCustomer(c) };
});

route("POST", "/api/logout", (req, res) => {
  const t = parseCookies(req).pc_session;
  if (t) { const h = sha(t); db.sessions = db.sessions.filter(s => s.tokenHash !== h); save(); }
  setCookie(req, res, "pc_session", "", 0);
  return {};
});

route("GET", "/api/me", (req) => {
  const c = customerFromReq(req);
  const cat = catalog();
  if (!c) return { customer: null, config: config(cat) };
  return {
    customer: publicCustomer(c),
    config: config(cat),
    rewards: cat.rewards,
    products: cat.products,
    vouchers: db.vouchers.filter(v => v.customerId === c.id && v.status !== "used").map(publicVoucher),
    movements: db.movements.filter(m => m.customerId === c.id).slice(0, 100)
  };
});

route("POST", "/api/redeem", (req, res, body) => {
  const c = customerFromReq(req);
  if (!c) throw new HttpError(401, "Tu sesión venció. Volvé a ingresar.");
  const cat = catalog();
  const r = cat.rewards.find(x => x.id === body.rewardId);
  if (!r) throw bad("La recompensa ya no está disponible.");
  if (c.balance < r.cost) throw bad("No tenés suficientes Pasta Coins.");
  let chosen = [], itemsTotal = 0;
  if (r.pick) {
    if (!Array.isArray(body.items) || !body.items.length) throw bad("Elegí al menos un producto.");
    const qty = {};
    for (const it of body.items) {
      const q = Number(it && it.qty);
      if (!it || !Number.isInteger(q) || q < 1 || q > 20) throw bad("Cantidad inválida.");
      qty[it.id] = (qty[it.id] || 0) + q;
    }
    for (const id of Object.keys(qty)) {
      const p = cat.products.find(x => x.id === id);
      if (!p) throw bad("Un producto ya no está disponible.");
      chosen.push({ id: p.id, name: p.name, price: p.price, qty: qty[id] });
      itemsTotal += p.price * qty[id];
    }
    if (itemsTotal > r.value) throw bad("La selección supera el valor del beneficio.");
  }
  c.balance -= r.cost;
  const v = {
    code: genCode(), customerId: c.id, rewardId: r.id, rewardName: r.name, cost: r.cost,
    value: r.value, minPurchase: r.minPurchase || 0, status: "pending",
    createdAt: Date.now(), usedAt: null, expiresAt: Date.now() + cat.voucherDays * DAY,
    items: chosen, itemsTotal
  };
  db.vouchers.unshift(v);
  addMovement(c.id, "Canje", "Canje: " + r.name + " (" + v.code + ")", -r.cost);
  save();
  return { voucher: publicVoucher(v), balance: c.balance };
});

/* ----- Admin ----- */
route("POST", "/api/admin/login", (req, res, body) => {
  const key = "a:" + req.socket.remoteAddress;
  if (tooMany(key)) throw new HttpError(429, "Demasiados intentos. Probá de nuevo en 15 minutos.");
  if (!checkSecret(String(body.password || ""), db.adminHash)) { noteFail(key); throw new HttpError(401, "Clave incorrecta."); }
  fails.delete(key);
  const token = crypto.randomBytes(32).toString("base64url");
  adminSessions.set(sha(token), Date.now() + ADMIN_SESSION_HOURS * 3600000);
  setCookie(req, res, "pc_admin", token, ADMIN_SESSION_HOURS * 3600);
  return {};
});
route("POST", "/api/admin/logout", (req, res) => {
  const t = parseCookies(req).pc_admin;
  if (t) adminSessions.delete(sha(t));
  setCookie(req, res, "pc_admin", "", 0);
  return {};
});

function requireAdmin(req) { if (!isAdmin(req)) throw new HttpError(401, "Acceso de administrador requerido."); }

route("GET", "/api/admin/state", (req) => {
  if (!isAdmin(req)) return { admin: false };
  const cat = catalog();
  const pend = db.vouchers.filter(v => voucherStatus(v) === "pending");
  const done = db.vouchers.filter(v => v.status === "used").sort((a, b) => (b.usedAt || 0) - (a.usedAt || 0));
  const worth = v => (v.items && v.items.length) ? v.itemsTotal : (v.value || 0);
  const coinsOut = db.customers.reduce((a, c) => a + c.balance, 0);
  const name = id => (db.customers.find(c => c.id === id) || {}).name || "?";
  const phone = id => (db.customers.find(c => c.id === id) || {}).phone || "";
  return {
    admin: true,
    config: config(cat),
    stats: {
      customers: db.customers.length, pending: pend.length, coinsOut,
      liability: Math.round(coinsOut * cat.valuePerPc + pend.reduce((a, v) => a + (v.value || 0), 0)),
      delivered: done.length, deliveredValue: done.reduce((a, v) => a + worth(v), 0)
    },
    customers: db.customers.map(c => ({ id: c.id, name: c.name, phone: c.phone, balance: c.balance })),
    pending: pend.map(v => ({ ...v, customerName: name(v.customerId), customerPhone: phone(v.customerId) })),
    deliveredList: done.slice(0, 200).map(v => ({ ...v, worth: worth(v), customerName: name(v.customerId) }))
  };
});

route("GET", "/api/admin/history", (req, res, body, url) => {
  requireAdmin(req);
  const id = url.searchParams.get("customerId");
  return { movements: db.movements.filter(m => m.customerId === id).slice(0, 200) };
});

route("POST", "/api/admin/purchase", (req, res, body) => {
  requireAdmin(req);
  const cat = catalog();
  const c = db.customers.find(x => x.id === body.customerId);
  if (!c) throw bad("Seleccioná un cliente.");
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) throw bad("Ingresá un importe válido.");
  const blocks = Math.floor(amount / cat.pointStep);
  if (blocks < 1) throw bad("La compra no alcanza los $" + cat.pointStep.toLocaleString("es-AR") + " necesarios para sumar " + cat.pointsPerStep.toLocaleString("es-AR") + " PC.");
  const points = blocks * cat.pointsPerStep;
  c.balance += points;
  addMovement(c.id, "Compra", "Compra registrada por $" + amount.toLocaleString("es-AR"), points);
  save();
  return { points, balance: c.balance };
});

function findUsable(code) {
  code = String(code || "").trim().toUpperCase();
  const v = db.vouchers.find(x => x.code === code);
  if (!v) throw bad("Código inexistente.");
  if (v.status === "used") throw bad("Ese código ya fue utilizado (" + new Date(v.usedAt).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" }) + ").");
  if (voucherStatus(v) === "expired") throw bad("Ese código venció el " + new Date(v.expiresAt).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" }) + ".");
  return v;
}
route("POST", "/api/admin/voucher/lookup", (req, res, body) => {
  requireAdmin(req);
  const v = findUsable(body.code);
  const c = db.customers.find(x => x.id === v.customerId);
  return { voucher: { ...v, status: voucherStatus(v), customerName: c ? c.name : "?", customerPhone: c ? c.phone : "" } };
});
route("POST", "/api/admin/voucher/deliver", (req, res, body) => {
  requireAdmin(req);
  const v = findUsable(body.code);
  v.status = "used";
  v.usedAt = Date.now();
  save();
  return { voucher: v };
});

route("POST", "/api/admin/password", (req, res, body) => {
  requireAdmin(req);
  const p = String(body.password || "");
  if (p.length < 8 || p.length > 100) throw bad("La clave de administrador debe tener al menos 8 caracteres.");
  db.adminHash = hashSecret(p);
  save();
  return {};
});

route("POST", "/api/admin/reset-customer-password", (req, res, body) => {
  requireAdmin(req);
  const c = db.customers.find(x => x.id === body.customerId);
  if (!c) throw bad("Seleccioná un cliente.");
  const p = String(body.password || "");
  if (p.length < 6 || p.length > 100) throw bad("La clave debe tener al menos 6 caracteres.");
  c.passHash = hashSecret(p);
  db.sessions = db.sessions.filter(s => s.customerId !== c.id);
  save();
  return {};
});

/* ---------- HTTP ---------- */
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml",
  ".png": "image/png", ".ico": "image/x-icon"
};

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", ch => { size += ch.length; if (size > 50000) { reject(new HttpError(413, "Solicitud demasiado grande.")); req.destroy(); } else chunks.push(ch); });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try { const b = JSON.parse(Buffer.concat(chunks).toString("utf8")); resolve(b && typeof b === "object" ? b : {}); }
      catch { reject(bad("Solicitud inválida.")); }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'");
  try {
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/api/")) {
      const fn = routes[req.method + " " + url.pathname];
      if (!fn) throw new HttpError(404, "No encontrado.");
      if (req.method === "POST") {
        // Defensa CSRF: solo se aceptan pedidos del mismo origen
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, "Origen no permitido.");
      }
      const body = req.method === "POST" ? await readBody(req) : {};
      return send(res, 200, fn(req, res, body, url) || {});
    }
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Método no permitido.");
    let p = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
    const file = path.normalize(path.join(PUBLIC_DIR, p));
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, "No encontrado.");
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": file.endsWith(".html") ? "no-cache" : "public, max-age=3600" });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (res.headersSent) return res.end();
    const status = e.status || 500;
    if (status === 500) console.error(e);
    send(res, status, { error: status === 500 ? "Error del servidor." : e.message });
  }
});

server.listen(PORT, () => console.log("Pasta Coin escuchando en el puerto " + PORT));
