#!/usr/bin/env node
"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 4174);
const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(ROOT, "server-data", "state.json");

const ORGANIZER_EMAILS = String(process.env.ORGANIZER_EMAILS || "detrik164@gmail.com")
  .split(",")
  .map((value) => value.trim().toLowerCase())
  .filter(Boolean);
const ORGANIZER_DISCORD_IDS = String(process.env.ORGANIZER_DISCORD_IDS || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const ORGANIZER_CLAIM_CODE = String(process.env.ORGANIZER_CLAIM_CODE || "");

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_AVATAR_DATA_URL = 1.6 * 1024 * 1024;
const DISCORD_CLIENT_ID = String(process.env.DISCORD_CLIENT_ID || "1585633337181995070");
const DISCORD_TOKEN_URL = "https://discord.com/api/oauth2/token";
const DISCORD_USER_URL = "https://discord.com/api/users/@me";

const AVATARS = new Set(["lilac", "pink", "blue", "green", "orange"]);
const NICKNAME_COLORS = new Set(["lilac", "aurora", "rose", "gold", "custom"]);
const NICKNAME_FONTS = new Set([
  "clean", "serif", "display", "mono", "comic", "script", "rounded", "gothic", "typewriter",
  "unbounded", "playfair", "balsamiq", "caveat", "badscript", "comfortaa",
  "pixel", "glitch", "ruslan", "russo", "neucha", "ptmono"
]);

const DEFAULT_RULES = [
  {
    title: "Общие правила",
    items: [
      "Участвуйте только если готовы получить подарок и подготовить его для другого участника.",
      "Относитесь к участникам уважительно: без оскорблений, давления, травли и раскрытия чужих данных.",
      "После начала розыгрыша состав участников и пары считаются зафиксированными.",
      "Если обстоятельства изменились, заранее напишите организатору, а не пропадайте молча."
    ]
  },
  {
    title: "Желания",
    items: [
      "Пишите адекватные и выполнимые пожелания: подойдут обычные и цифровые подарки.",
      "Подарок должен стоить не больше 500 рублей.",
      "Не указывайте политические, оскорбляющие, осуждающие или провокационные пожелания.",
      "Запрещены материалы 18+, опасные, незаконные и нарушающие правила сервиса."
    ]
  },
  {
    title: "Ссылки",
    items: [
      "Добавляйте только безопасные ссылки, которые действительно помогают выбрать подарок.",
      "Ссылки должны вести на нужный товар, список или пример, а не на подозрительные страницы.",
      "Не размещайте ссылки на материалы 18+, политический контент, вредоносные файлы и сбор личных данных.",
      "Ссылка — это ориентир, а не требование купить ровно этот товар."
    ]
  },
  {
    title: "Дополнительные пожелания",
    items: [
      "Можно указать размер, любимый цвет, хобби, аллергии и другие полезные детали.",
      "Не публикуйте пароли, адрес проживания, номера документов и другие лишние личные данные.",
      "Дополнительные заметки тоже должны оставаться в рамках бюджета и уважительного общения.",
      "Организатор может скрыть или попросить изменить пункт, который нарушает правила."
    ]
  }
];

function defaultRules() {
  return DEFAULT_RULES.map((category) => ({
    title: category.title,
    items: [...category.items]
  }));
}

function normalizeRules(value) {
  if (!Array.isArray(value)) return defaultRules();
  const categories = value.slice(0, 12).map((category) => {
    if (!category || typeof category !== "object") return null;
    const title = cleanText(category.title, 80);
    const items = Array.isArray(category.items)
      ? category.items.map((item) => cleanText(item, 360)).filter(Boolean).slice(0, 16)
      : [];
    return title && items.length ? { title, items } : null;
  }).filter(Boolean);
  return categories.length ? categories : defaultRules();
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8"
};

const BLOCKED_STATIC_PATHS = new Set([
  "server.js",
  "package.json",
  "package-lock.json",
  ".gitignore"
]);
const BLOCKED_STATIC_PREFIXES = ["server-data/", ".git/", "node_modules/", "uploads/", ".browser/"];

function emptyState() {
  return {
    version: 1,
    revision: 0,
    users: [],
    participants: [],
    rules: defaultRules(),
    drawStarted: false,
    drawStartedAt: null,
    assignments: {},
    sessions: {},
    updatedAt: Date.now()
  };
}

function normalizeLoadedState(value) {
  const base = emptyState();
  if (!value || typeof value !== "object") return base;
  return {
    ...base,
    ...value,
    users: Array.isArray(value.users) ? value.users : [],
    participants: Array.isArray(value.participants) ? value.participants : [],
    rules: normalizeRules(value.rules),
    assignments: value.assignments && typeof value.assignments === "object" ? value.assignments : {},
    sessions: value.sessions && typeof value.sessions === "object" ? value.sessions : {},
    drawStarted: Boolean(value.drawStarted),
    drawStartedAt: value.drawStartedAt || null,
    revision: Number.isFinite(Number(value.revision)) ? Number(value.revision) : 0
  };
}

function loadState() {
  try {
    if (!fs.existsSync(DATA_FILE)) return emptyState();
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    return normalizeLoadedState(JSON.parse(raw));
  } catch (error) {
    console.error("Не удалось прочитать состояние, создаю резервную копию:", error.message);
    try {
      if (fs.existsSync(DATA_FILE)) {
        const backup = `${DATA_FILE}.corrupt-${Date.now()}`;
        fs.renameSync(DATA_FILE, backup);
        console.error(`Повреждённый файл сохранён как ${backup}`);
      }
    } catch (backupError) {
      console.error("Не удалось сохранить резервную копию:", backupError.message);
    }
    return emptyState();
  }
}

let state = loadState();

function pruneSessions() {
  const now = Date.now();
  let changed = false;
  for (const [tokenHash, session] of Object.entries(state.sessions)) {
    if (!session || !session.expiresAt || session.expiresAt <= now) {
      delete state.sessions[tokenHash];
      changed = true;
    }
  }
  return changed;
}

function saveState() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const temporary = `${DATA_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(temporary, DATA_FILE);
}

function touchState() {
  state.revision = Number(state.revision || 0) + 1;
  state.updatedAt = Date.now();
  saveState();
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function createSession(userId) {
  pruneSessions();
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  state.sessions[hashToken(token)] = {
    userId,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS
  };
  saveState();
  return token;
}

// Токен сессии принимается из заголовка Authorization (Bearer), из тела JSON
// (поле token) или из query-параметра token. Тело нужно, чтобы клиент на
// GitHub Pages мог отправлять «простые» CORS-запросы без preflight.
function extractAuthToken(req, body) {
  const header = String(req.headers.authorization || "");
  if (header) {
    const match = header.match(/^Bearer\s+(.+)$/i);
    return { present: true, token: match ? match[1].trim() : "" };
  }
  if (body && typeof body.token === "string" && body.token.trim()) {
    return { present: true, token: body.token.trim() };
  }
  const headerToken = String(req.headers["x-session-token"] || "").trim();
  if (headerToken) return { present: true, token: headerToken };
  try {
    const url = new URL(req.url || "/", "http://localhost");
    const queryToken = String(url.searchParams.get("token") || "").trim();
    if (queryToken) return { present: true, token: queryToken };
  } catch {
    /* некорректный URL — считаем, что токена нет */
  }
  return { present: false, token: "" };
}

function getAuth(req, body = null) {
  const extracted = extractAuthToken(req, body);
  if (!extracted.present) return { present: false, user: null, tokenHash: null };
  if (!extracted.token) return { present: true, user: null, tokenHash: null };
  const tokenHash = hashToken(extracted.token);
  const session = state.sessions[tokenHash];
  if (!session || session.expiresAt <= Date.now()) {
    if (session) {
      delete state.sessions[tokenHash];
      saveState();
    }
    return { present: true, user: null, tokenHash };
  }
  const user = state.users.find((item) => item.id === session.userId) || null;
  if (!user) {
    delete state.sessions[tokenHash];
    saveState();
    return { present: true, user: null, tokenHash };
  }
  return { present: true, user, tokenHash };
}

function isOrganizerUser(user) {
  if (!user) return false;
  const email = String(user.email || "").trim().toLowerCase();
  return ORGANIZER_EMAILS.includes(email)
    || (user.discordId && ORGANIZER_DISCORD_IDS.includes(String(user.discordId)));
}

function hasWish(wish) {
  return Boolean(
    wish
    && (
      String(wish.text || "").trim()
      || (Array.isArray(wish.links) && wish.links.length)
      || String(wish.notes || "").trim()
    )
  );
}

function defaultWish() {
  return { text: "", links: [], notes: "" };
}

function normalizeWishStyle(value) {
  const input = value && typeof value === "object" ? value : {};
  const color = NICKNAME_COLORS.has(input.color) ? input.color : "lilac";
  const font = NICKNAME_FONTS.has(input.font) ? input.font : "clean";
  const customColor = /^#[0-9a-f]{6}$/i.test(String(input.customColor || ""))
    ? String(input.customColor)
    : "#c7b1ff";
  return { color, font, customColor };
}

function publicUser(user) {
  return {
    id: user.id,
    nickname: user.nickname,
    avatar: user.avatar,
    avatarUrl: user.avatarUrl || "",
    nicknameStyle: normalizeWishStyle(user.nicknameStyle),
    isOrganizer: isOrganizerUser(user),
    createdAt: user.createdAt || null
  };
}

function selfUser(user) {
  return {
    ...publicUser(user),
    email: user.email || "",
    discordLinked: Boolean(user.discordId),
    discordId: user.discordId || ""
  };
}

function sanitizeStateFor(auth) {
  const viewer = auth?.user || null;
  const viewerIsOrganizer = Boolean(viewer && isOrganizerUser(viewer));
  const viewerAssignment = viewer && state.drawStarted ? state.assignments[viewer.id] : null;

  const visibleUserIds = new Set(state.participants.map((person) => person.userId));
  if (viewer) visibleUserIds.add(viewer.id);

  const users = state.users
    .filter((user) => visibleUserIds.has(user.id))
    .map((user) => (viewer && user.id === viewer.id ? selfUser(user) : publicUser(user)));

  const participants = state.participants.map((person) => {
    const item = {
      userId: person.userId,
      joinedAt: person.joinedAt || null,
      wishFilled: hasWish(person.wish)
    };
    if (viewerIsOrganizer || (viewer && (person.userId === viewer.id || (state.drawStarted && viewerAssignment === person.userId)))) {
      item.wish = {
        text: String(person.wish?.text || ""),
        links: Array.isArray(person.wish?.links) ? [...person.wish.links] : [],
        notes: String(person.wish?.notes || "")
      };
    }
    return item;
  });

  let assignments = {};
  if (viewerIsOrganizer) {
    assignments = state.drawStarted ? { ...state.assignments } : {};
  } else if (viewer && state.drawStarted && state.assignments[viewer.id]) {
    assignments = { [viewer.id]: state.assignments[viewer.id] };
  }

  return {
    revision: Number(state.revision || 0),
    drawStarted: Boolean(state.drawStarted),
    drawStartedAt: state.drawStartedAt || null,
    participants,
    rules: normalizeRules(state.rules),
    users,
    assignments,
    me: viewer ? selfUser(viewer) : null,
    serverTime: Date.now()
  };
}

function setCommonHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  setCommonHeaders(res);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function sendError(res, status, message, code = "") {
  sendJson(res, status, { error: message, ...(code ? { code } : {}) });
}

function httpError(status, message, code = "") {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        reject(httpError(413, "Слишком большой запрос."));
        return;
      }
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(httpError(400, "Ожидался JSON-объект."));
          return;
        }
        resolve(parsed);
      } catch {
        reject(httpError(400, "Некорректный JSON."));
      }
    });
    req.on("error", () => reject(httpError(400, "Не удалось прочитать запрос.")));
  });
}

function cleanText(value, maxLength) {
  return String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, maxLength);
}

function normalizeEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
  return email;
}

function validateNickname(value) {
  const nickname = cleanText(value, 24);
  if (!nickname) throw httpError(400, "Укажите никнейм.");
  return nickname;
}

function validatePassword(value) {
  const password = String(value ?? "");
  if (password.length < 6) throw httpError(400, "Пароль должен содержать минимум 6 символов.");
  if (password.length > 128) throw httpError(400, "Пароль слишком длинный.");
  return password;
}

function normalizeAvatarUrl(value) {
  const url = String(value || "").trim();
  if (!url) return "";
  if (url.length > MAX_AVATAR_DATA_URL) throw httpError(413, "Аватарка слишком большая.");
  if (/^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=\s]+$/i.test(url)) return url;
  if (/^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/avatars\/\d+\/[a-z0-9_]+\.(?:png|jpe?g|webp|gif)(?:\?[a-z0-9=&_-]*)?$/i.test(url)) {
    return url;
  }
  throw httpError(400, "Недопустимый адрес аватарки.");
}

function normalizeNicknameStyle(value, fallback) {
  const input = value && typeof value === "object" ? value : {};
  const base = normalizeWishStyle(fallback);
  return {
    color: NICKNAME_COLORS.has(input.color) ? input.color : base.color,
    font: NICKNAME_FONTS.has(input.font) ? input.font : base.font,
    customColor: /^#[0-9a-f]{6}$/i.test(String(input.customColor || ""))
      ? String(input.customColor)
      : base.customColor
  };
}

function normalizeLink(value) {
  let link = String(value || "").trim();
  if (!link || link.length > 500) return "";
  if (/^https?:\/\//i.test(link)) {
    try {
      const url = new URL(link);
      return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
    } catch {
      return "";
    }
  }
  if (/^(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?:[/?#][^\s]*)?$/i.test(link)) {
    try {
      return new URL(`https://${link}`).href;
    } catch {
      return "";
    }
  }
  return "";
}

function normalizeWish(value) {
  const input = value && typeof value === "object" ? value : {};
  const text = cleanText(input.text, 500);
  const notes = cleanText(input.notes, 180);
  const rawLinks = Array.isArray(input.links) ? input.links : [];
  const links = [];
  for (const item of rawLinks.slice(0, 20)) {
    const link = normalizeLink(item);
    if (link && !links.includes(link)) links.push(link);
    if (links.length >= 12) break;
  }
  return { text, links, notes };
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
}

function verifyPassword(password, user) {
  if (!user?.passwordHash || !user?.passwordSalt) return false;
  try {
    const actual = Buffer.from(hashPassword(password, user.passwordSalt), "hex");
    const expected = Buffer.from(user.passwordHash, "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function createPasswordUser({ email, password, nickname, avatar, avatarUrl, nicknameStyle }) {
  const salt = crypto.randomBytes(16).toString("hex");
  return {
    id: crypto.randomUUID(),
    email,
    passwordSalt: salt,
    passwordHash: hashPassword(password, salt),
    nickname,
    avatar: AVATARS.has(avatar) ? avatar : "lilac",
    avatarUrl: avatarUrl || "",
    nicknameStyle: normalizeNicknameStyle(nicknameStyle),
    discordId: "",
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
}

function shuffle(values) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = crypto.randomInt(0, index + 1);
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
}

function buildDerangement(ids) {
  if (ids.length === 2) return [ids[1], ids[0]];
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const shuffled = shuffle(ids);
    if (shuffled.every((id, index) => id !== ids[index])) return shuffled;
  }
  return ids.slice(1).concat(ids[0]);
}

const rateBuckets = new Map();

function checkRateLimit(req, bucketName, limit = 60, windowMs = 10 * 60 * 1000) {
  const ip = req.socket.remoteAddress || "unknown";
  const key = `${bucketName}:${ip}`;
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (rateBuckets.size > 5000) {
    for (const [entryKey, entry] of rateBuckets) {
      if (entry.resetAt <= now) rateBuckets.delete(entryKey);
    }
  }
  return bucket.count <= limit;
}

function requireUser(req, res, body = null) {
  const auth = getAuth(req, body);
  if (!auth.present) {
    sendError(res, 401, "Войдите в профиль.", "UNAUTHORIZED");
    return null;
  }
  if (!auth.user) {
    sendError(res, 401, "Сессия истекла. Войдите снова.", "SESSION_EXPIRED");
    return null;
  }
  return auth;
}

function requireOrganizer(req, res, body = null) {
  const auth = requireUser(req, res, body);
  if (!auth) return null;
  if (!isOrganizerUser(auth.user)) {
    sendError(res, 403, "Это действие доступно только организатору.", "FORBIDDEN");
    return null;
  }
  return auth;
}

async function exchangeDiscordToken(code, codeVerifier, redirectUri) {
  const response = await fetch(DISCORD_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: DISCORD_CLIENT_ID,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier
    }),
    signal: AbortSignal.timeout(12000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw httpError(400, data.error_description || data.error || "Discord не принял код авторизации.", "DISCORD_TOKEN_ERROR");
  }
  return data;
}

async function fetchDiscordUser(accessToken) {
  const response = await fetch(DISCORD_USER_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(12000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.id) {
    throw httpError(401, "Не удалось подтвердить аккаунт Discord.", "DISCORD_USER_ERROR");
  }
  return data;
}

async function handleApi(req, res, pathname) {
  if (req.method === "OPTIONS") {
    setCommonHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (pathname === "/api/health" && req.method === "GET") {
    sendJson(res, 200, {
      ok: true,
      service: "dsp-secret-santa-api",
      time: new Date().toISOString()
    });
    return;
  }

  if (pathname === "/api/state" && (req.method === "GET" || req.method === "POST")) {
    const body = req.method === "POST" ? await readJsonBody(req) : null;
    const auth = getAuth(req, body);
    if (auth.present && !auth.user) {
      sendError(res, 401, "Сессия истекла. Войдите снова.", "SESSION_EXPIRED");
      return;
    }
    sendJson(res, 200, sanitizeStateFor(auth));
    return;
  }

  if (pathname === "/api/register" && req.method === "POST") {
    if (!checkRateLimit(req, "register", 40)) {
      sendError(res, 429, "Слишком много попыток. Попробуйте позже.");
      return;
    }
    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email);
    if (!email) throw httpError(400, "Введите корректный email.");
    if (state.users.some((user) => user.email && user.email === email)) {
      throw httpError(409, "Профиль с таким email уже существует.", "EMAIL_EXISTS");
    }
    const password = validatePassword(body.password);
    const nickname = validateNickname(body.nickname);
    const avatarUrl = normalizeAvatarUrl(body.avatarUrl);
    if (ORGANIZER_EMAILS.includes(email) && ORGANIZER_CLAIM_CODE) {
      if (String(body.claimCode || "") !== ORGANIZER_CLAIM_CODE) {
        throw httpError(403, "Для регистрации организатора нужен код подтверждения.", "ORGANIZER_CODE_REQUIRED");
      }
    }
    const user = createPasswordUser({
      email,
      password,
      nickname,
      avatar: body.avatar,
      avatarUrl,
      nicknameStyle: body.nicknameStyle
    });
    state.users.push(user);
    state.revision = Number(state.revision || 0) + 1;
    state.updatedAt = Date.now();
    const token = createSession(user.id);
    sendJson(res, 201, { token, state: sanitizeStateFor({ user }) });
    return;
  }

  if (pathname === "/api/login" && req.method === "POST") {
    if (!checkRateLimit(req, "login", 60)) {
      sendError(res, 429, "Слишком много попыток. Попробуйте позже.");
      return;
    }
    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email);
    const password = String(body.password ?? "");
    const user = email ? state.users.find((item) => item.email === email) : null;
    if (!user || !verifyPassword(password, user)) {
      throw httpError(401, "Неверный email или пароль.", "INVALID_CREDENTIALS");
    }
    const token = createSession(user.id);
    sendJson(res, 200, { token, state: sanitizeStateFor({ user }) });
    return;
  }

  if (pathname === "/api/logout" && req.method === "POST") {
    const body = await readJsonBody(req);
    const auth = getAuth(req, body);
    if (auth.tokenHash && state.sessions[auth.tokenHash]) {
      delete state.sessions[auth.tokenHash];
      saveState();
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/auth/discord" && req.method === "POST") {
    if (!checkRateLimit(req, "discord", 40)) {
      sendError(res, 429, "Слишком много попыток. Попробуйте позже.");
      return;
    }
    const body = await readJsonBody(req);
    let discordUser;

    if (body.accessToken) {
      discordUser = await fetchDiscordUser(String(body.accessToken));
    } else if (body.code && body.codeVerifier && body.redirectUri) {
      const tokenData = await exchangeDiscordToken(
        String(body.code),
        String(body.codeVerifier),
        String(body.redirectUri)
      );
      discordUser = await fetchDiscordUser(String(tokenData.access_token || ""));
    } else {
      throw httpError(400, "Не передан токен Discord.");
    }

    const discordId = String(discordUser.id);
    const verifiedEmail = discordUser.verified === true && discordUser.email
      ? normalizeEmail(discordUser.email)
      : "";
    const avatarUrl = discordUser.avatar
      ? `https://cdn.discordapp.com/avatars/${discordId}/${discordUser.avatar}.${String(discordUser.avatar).startsWith("a_") ? "gif" : "png"}?size=256`
      : "";

    let user = state.users.find((item) => item.discordId === discordId) || null;
    if (!user && verifiedEmail) {
      user = state.users.find((item) => item.email === verifiedEmail) || null;
    }

    let changed = false;
    if (!user) {
      user = {
        id: crypto.randomUUID(),
        email: verifiedEmail || "",
        passwordSalt: "",
        passwordHash: "",
        nickname: cleanText(discordUser.global_name || discordUser.username || "Участник Discord", 24) || "Участник Discord",
        avatar: "lilac",
        avatarUrl,
        nicknameStyle: normalizeNicknameStyle(null),
        discordId,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      state.users.push(user);
      changed = true;
    } else {
      if (user.discordId && user.discordId !== discordId) {
        throw httpError(409, "Этот email уже привязан к другому аккаунту Discord.", "DISCORD_ALREADY_LINKED");
      }
      if (!user.discordId) {
        user.discordId = discordId;
        changed = true;
      }
      if (!user.email && verifiedEmail) {
        user.email = verifiedEmail;
        changed = true;
      }
      if (!user.avatarUrl && avatarUrl) {
        user.avatarUrl = avatarUrl;
        changed = true;
      }
      if (changed) user.updatedAt = Date.now();
    }

    if (changed) {
      state.revision = Number(state.revision || 0) + 1;
      state.updatedAt = Date.now();
    }
    const token = createSession(user.id);
    sendJson(res, 200, { token, state: sanitizeStateFor({ user }) });
    return;
  }

  if (pathname === "/api/join" && req.method === "POST") {
    const body = await readJsonBody(req);
    const auth = requireUser(req, res, body);
    if (!auth) return;
    if (state.drawStarted) {
      throw httpError(409, "Розыгрыш уже начался. Новые участники не могут присоединиться.", "DRAW_STARTED");
    }
    if (!state.participants.some((person) => person.userId === auth.user.id)) {
      state.participants.push({
        userId: auth.user.id,
        joinedAt: Date.now(),
        wish: defaultWish(),
        wishUpdatedAt: null
      });
      touchState();
    }
    sendJson(res, 200, sanitizeStateFor(auth));
    return;
  }

  if (pathname === "/api/leave" && req.method === "POST") {
    const body = await readJsonBody(req);
    const auth = requireUser(req, res, body);
    if (!auth) return;
    if (state.drawStarted) {
      throw httpError(409, "После розыгрыша выйти из лобби нельзя.", "DRAW_STARTED");
    }
    const index = state.participants.findIndex((person) => person.userId === auth.user.id);
    if (index === -1) throw httpError(404, "Вы не участвуете в лобби.", "NOT_JOINED");
    state.participants.splice(index, 1);
    touchState();
    sendJson(res, 200, sanitizeStateFor(auth));
    return;
  }

  if (pathname === "/api/remove-participant" && req.method === "POST") {
    const body = await readJsonBody(req);
    const auth = requireOrganizer(req, res, body);
    if (!auth) return;
    if (state.drawStarted) {
      throw httpError(409, "После розыгрыша состав участников зафиксирован.", "DRAW_STARTED");
    }
    const userId = String(body.userId || "");
    const index = state.participants.findIndex((person) => person.userId === userId);
    if (index === -1) throw httpError(404, "Участник не найден.", "NOT_FOUND");
    state.participants.splice(index, 1);
    touchState();
    sendJson(res, 200, sanitizeStateFor(auth));
    return;
  }

  if (pathname === "/api/wish" && (req.method === "PUT" || req.method === "POST")) {
    const body = await readJsonBody(req);
    const auth = requireUser(req, res, body);
    if (!auth) return;
    const participant = state.participants.find((person) => person.userId === auth.user.id);
    if (!participant) throw httpError(403, "Сначала присоединитесь к лобби.", "NOT_JOINED");
    participant.wish = normalizeWish(body);
    participant.wishUpdatedAt = Date.now();
    touchState();
    sendJson(res, 200, sanitizeStateFor(auth));
    return;
  }

  if (pathname === "/api/profile" && (req.method === "PUT" || req.method === "POST")) {
    const body = await readJsonBody(req);
    const auth = requireUser(req, res, body);
    if (!auth) return;
    const user = auth.user;
    if (Object.prototype.hasOwnProperty.call(body, "nickname")) {
      user.nickname = validateNickname(body.nickname);
    }
    if (Object.prototype.hasOwnProperty.call(body, "avatar")) {
      user.avatar = AVATARS.has(body.avatar) ? body.avatar : user.avatar;
    }
    if (Object.prototype.hasOwnProperty.call(body, "avatarUrl")) {
      user.avatarUrl = normalizeAvatarUrl(body.avatarUrl);
    }
    if (Object.prototype.hasOwnProperty.call(body, "nicknameStyle")) {
      user.nicknameStyle = normalizeNicknameStyle(body.nicknameStyle, user.nicknameStyle);
    }
    user.updatedAt = Date.now();
    touchState();
    sendJson(res, 200, sanitizeStateFor(auth));
    return;
  }

  if (pathname === "/api/rules" && req.method === "POST") {
    const body = await readJsonBody(req);
    const auth = requireOrganizer(req, res, body);
    if (!auth) return;
    state.rules = normalizeRules(body.rules);
    touchState();
    sendJson(res, 200, sanitizeStateFor(auth));
    return;
  }

  if (pathname === "/api/draw" && req.method === "POST") {
    const body = await readJsonBody(req);
    const auth = requireOrganizer(req, res, body);
    if (!auth) return;
    if (state.drawStarted) throw httpError(409, "Розыгрыш уже проведён.", "DRAW_STARTED");
    if (state.participants.length < 2) throw httpError(409, "Нужно минимум два участника.", "NOT_ENOUGH_PARTICIPANTS");
    const ids = state.participants.map((person) => person.userId);
    const shuffled = buildDerangement(ids);
    state.assignments = Object.fromEntries(ids.map((id, index) => [id, shuffled[index]]));
    state.drawStarted = true;
    state.drawStartedAt = Date.now();
    touchState();
    sendJson(res, 200, sanitizeStateFor(auth));
    return;
  }

  if (pathname === "/api/reset-draw" && req.method === "POST") {
    const body = await readJsonBody(req);
    const auth = requireOrganizer(req, res, body);
    if (!auth) return;
    state.drawStarted = false;
    state.drawStartedAt = null;
    state.assignments = {};
    touchState();
    sendJson(res, 200, sanitizeStateFor(auth));
    return;
  }

  sendError(res, 404, "Метод API не найден.", "NOT_FOUND");
}

function serveStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendError(res, 405, "Метод не поддерживается.");
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendError(res, 400, "Некорректный путь.");
    return;
  }
  let relative = decoded.replace(/^\/+/, "");
  if (!relative) relative = "index.html";
  if (relative.endsWith("/")) relative += "index.html";
  const resolved = path.resolve(ROOT, relative);
  if (resolved !== ROOT && !resolved.startsWith(`${ROOT}${path.sep}`)) {
    sendError(res, 403, "Доступ запрещён.");
    return;
  }
  const relativeFromRoot = path.relative(ROOT, resolved).replace(/\\/g, "/");
  if (
    BLOCKED_STATIC_PATHS.has(relativeFromRoot)
    || BLOCKED_STATIC_PREFIXES.some((prefix) => relativeFromRoot.startsWith(prefix))
  ) {
    sendError(res, 404, "Файл не найден.");
    return;
  }
  fs.stat(resolved, (statError, stat) => {
    if (statError || !stat.isFile()) {
      setCommonHeaders(res);
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("404 — страница не найдена");
      return;
    }
    const extension = path.extname(resolved).toLowerCase();
    setCommonHeaders(res);
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[extension] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": extension === ".html" ? "no-cache" : "public, max-age=3600"
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(resolved).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      await handleApi(req, res, pathname.replace(/\/+$/, "") || "/api");
      return;
    }
    serveStatic(req, res, pathname);
  } catch (error) {
    if (res.headersSent) {
      res.end();
      return;
    }
    const status = Number(error.status) || 500;
    if (status >= 500) console.error(error);
    sendError(
      res,
      status,
      status >= 500 ? "Внутренняя ошибка сервера." : error.message,
      error.code || ""
    );
  }
});

server.on("clientError", (error, socket) => {
  if (!socket.writable) return;
  socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`DSP Secret Santa API запущен на порту ${PORT}`);
  console.log(`Организатор: ${ORGANIZER_EMAILS.join(", ") || "не задан"}`);
});
