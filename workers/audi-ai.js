// Копія коду воркера Cloudflare `audi-ai` (журнал авто, «Запис з AI»). Деплой — вставити цей файл
// у панелі Cloudflare: Workers → audi-ai → Edit code → Deploy. Секретів тут немає й не має бути.
//
// Прозорий проксі, як `mk-ai` і `food-ai`: тіло запиту Messages API (модель, system з довідником авто,
// JSON-схема відповіді, фото й PDF документа) збирає застосунок, воркер передає його в Anthropic
// без розбору й стрімить відповідь назад — так він вкладається в ліміт CPU безкоштовного плану.
// Відмінність — хто має доступ: журнал авто відкривається за запрошенням, тож воркер питає Firestore
// з токеном самої людини: є audiInvites/{пошта} — запрошений; правила дали прочитати список
// запрошень — адміністратор. Окремого списку пошт у воркері вести не треба.
//
// Секрети воркера (Settings → Variables and Secrets → Add → тип Secret):
//   ANTHROPIC_API_KEY   окремий ключ з console.anthropic.com (краще з лімітом витрат)
// Необов'язкові:
//   ALLOWED_EMAIL       пошти, яким можна без перевірки запрошення (через кому) — напр. адміністратор,
//                       поки нові правила Firestore ще не опубліковані
//   ALLOWED_ORIGIN      за замовчуванням https://vlad-audi-a6.web.app (кілька — через кому)
//   FIREBASE_PROJECT_ID за замовчуванням fitness-tracker-7ef81
//   MODELS              за замовчуванням claude-haiku-5-5,claude-sonnet-5-5
//   ANTHROPIC_VERSION   за замовчуванням 2026-10-21

const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
// до 6 фото по ~700 КБ у base64 плюс PDF — із запасом, але менше за ліміт Anthropic
const MAX_BODY = 25 * 1024 * 1024;
const MAX_TOKENS = 16000;
const DEFAULT_PROJECT = "fitness-tracker-7ef81";
const DEFAULT_ORIGIN = "https://vlad-audi-a6.web.app";
const DEFAULT_MODELS = "claude-haiku-5-5,claude-sonnet-5-5";
// відповідь Firestore про запрошення пам'ятаємо в межах ізолята: «так» — 10 хв, «ні» — 1 хв,
// щоб щойно запрошена людина не чекала довго
const ACCESS_OK_MS = 10 * 60 * 1000;
const ACCESS_NO_MS = 60 * 1000;

let jwks = { keys: [], until: 0 };
const access = new Map();

const list = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);

function b64urlBytes(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

async function loadKeys(force) {
  const now = Date.now();
  if (!force && jwks.keys.length && now < jwks.until) return jwks.keys;
  const res = await fetch(JWKS_URL);
  if (!res.ok) throw new Error(`jwks ${res.status}`);
  const body = await res.json();
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") || "")?.[1] || 3600);
  jwks = { keys: Array.isArray(body.keys) ? body.keys : [], until: now + Math.min(maxAge, 6 * 3600) * 1000 };
  return jwks.keys;
}

/** Перевіряє Firebase ID token (RS256) і повертає його дані. Кидає помилку, якщо токен недійсний. */
async function verifyFirebaseToken(token, projectId) {
  const now = Date.now() / 1000;
  if (!projectId) throw new Error("no project");
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("format");
  const header = b64urlJson(parts[0]);
  const payload = b64urlJson(parts[1]);
  if (header.alg !== "RS256" || !header.kid) throw new Error("alg");

  let key = (await loadKeys(false)).find((k) => k.kid === header.kid);
  if (!key) key = (await loadKeys(true)).find((k) => k.kid === header.kid);
  if (!key) throw new Error("kid");
  const pub = await crypto.subtle.importKey("jwk", { kty: key.kty, n: key.n, e: key.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pub, b64urlBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new Error("signature");

  if (payload.aud !== projectId) throw new Error("aud");
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error("iss");
  if (typeof payload.sub !== "string" || !payload.sub) throw new Error("sub");
  if (typeof payload.exp !== "number" || payload.exp < now - 30) throw new Error("expired");
  if (typeof payload.iat !== "number" || payload.iat > now + 300) throw new Error("iat");
  return payload;
}

/** Чи має людина доступ до журналу авто: питаємо Firestore її ж токеном, тож відповідають правила. */
async function hasAccess(token, uid, email, projectId) {
  const now = Date.now();
  const hit = access.get(uid);
  if (hit && now < hit.until) return hit.ok;
  const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/audiInvites`;
  const headers = { Authorization: `Bearer ${token}` };
  let ok = false;
  const mine = await fetch(`${base}/${encodeURIComponent(email)}`, { headers });
  if (mine.ok) ok = true;
  else {
    // адміністратор: лише йому правила дозволяють прочитати список запрошень
    const all = await fetch(`${base}?pageSize=1`, { headers });
    ok = all.ok;
  }
  access.set(uid, { ok, until: now + (ok ? ACCESS_OK_MS : ACCESS_NO_MS) });
  return ok;
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}

async function handle(request, env) {
  const origins = list(env.ALLOWED_ORIGIN || DEFAULT_ORIGIN);
  const origin = request.headers.get("Origin") || "";
  const cors = {
    "Access-Control-Allow-Origin": origins.includes(origin) ? origin : origins[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json({ error: "Only POST", code: "method" }, 405, cors);
  if (!origins.includes(origin)) return json({ error: "Origin not allowed", code: "origin" }, 403, cors);

  const projectId = env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT;
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  let claims;
  try {
    claims = await verifyFirebaseToken(token, projectId);
  } catch {
    return json({ error: "Invalid token", code: "auth" }, 401, cors);
  }
  const email = String(claims.email || "").toLowerCase();
  if (!email || claims.email_verified !== true || claims.firebase?.sign_in_provider !== "google.com") {
    return json({ error: "Not allowed", code: "forbidden" }, 403, cors);
  }
  if (!list(env.ALLOWED_EMAIL).map((e) => e.toLowerCase()).includes(email)) {
    let ok = false;
    try {
      ok = await hasAccess(token, claims.sub, email, projectId);
    } catch {
      return json({ error: "Access check failed", code: "access_check" }, 502, cors);
    }
    if (!ok) return json({ error: "Not invited", code: "forbidden" }, 403, cors);
  }
  // ключ часто вставляють із зайвим: пробілом чи переносом у кінці, лапками, цілою командою curl.
  // Пробіли по краях прибираємо; якщо всередині є ще щось — кажемо прямо, бо fetch упаде на заголовку.
  const apiKey = String(env.ANTHROPIC_API_KEY || "").trim();
  if (!apiKey) return json({ error: "No API key", code: "config" }, 500, cors);
  if (!/^[A-Za-z0-9_-]+$/.test(apiKey)) return json({ error: "API key has extra characters", code: "config_key" }, 500, cors);

  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > MAX_BODY) return json({ error: "Too large", code: "too_large" }, 413, cors);
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BODY) return json({ error: "Too large", code: "too_large" }, 413, cors);

  // Тіло не розбираємо (ліміт CPU), але застосунок завжди починає його з моделі й max_tokens —
  // перевіряємо лише цей початок: дозволені моделі й стеля відповіді.
  const head = new TextDecoder().decode(new Uint8Array(body, 0, Math.min(200, body.byteLength)));
  const m = /^\s*\{\s*"model"\s*:\s*"([^"]+)"\s*,\s*"max_tokens"\s*:\s*(\d+)/.exec(head);
  if (!m || !list(env.MODELS || DEFAULT_MODELS).includes(m[1]) || Number(m[2]) > MAX_TOKENS) {
    return json({ error: "Model or max_tokens not allowed", code: "model" }, 400, cors);
  }

  let upstream;
  try {
    upstream = await fetch(ANTHROPIC_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": env.ANTHROPIC_VERSION || "2026-10-21",
      },
      body,
    });
  } catch {
    return json({ type: "error", code: "upstream", error: { type: "api_error", message: "Anthropic unreachable" } }, 502, cors);
  }
  const headers = new Headers(cors);
  headers.set("Content-Type", upstream.headers.get("content-type") || "application/json");
  headers.set("Cache-Control", "no-store");
  return new Response(upstream.body, { status: upstream.status, headers });
}

// Cloudflare дозволяє в модулі воркера лише обробник за замовчуванням, тому все інше не експортується.
export default {
  fetch: (request, env) => handle(request, env),
};
