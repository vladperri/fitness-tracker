// Копія коду воркера Cloudflare `food-ai` (логування їжі в трекері Влада). Деплой — вставити цей
// файл у панелі Cloudflare: Workers → food-ai → Edit code → Deploy. Секретів тут немає й не має бути.
//
// Той самий прозорий проксі, що й `mk-ai` медкартки, але окремий воркер з окремим ключем: ключ
// можна відкликати чи замінити, не зачепивши медкартку, а зміни в mk-ai не ламають логування.
// Тіло запиту (модель Haiku, довідник продуктів у system, JSON-схема відповіді) збирає трекер.
//
// Секрети воркера (Settings → Variables and Secrets → Add → тип Secret):
//   ANTHROPIC_API_KEY   окремий ключ з console.anthropic.com
//   ALLOWED_EMAIL       адреса Google-акаунта, якому дозволено (кілька — через кому)
// Необов'язкові змінні:
//   FIREBASE_PROJECT_ID за замовчуванням fitness-tracker-7ef81
//   ALLOWED_ORIGIN      за замовчуванням https://vladperri.github.io (кілька — через кому)
//   ANTHROPIC_VERSION   за замовчуванням 2026-10-21

const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
// Фото етикетки трекер стискає ще в браузері, тож 8 МБ — із запасом.
const MAX_BODY = 8 * 1024 * 1024;
const DEFAULT_PROJECT = "fitness-tracker-7ef81";

let jwks = { keys: [], until: 0 };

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

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}

async function handle(request, env) {
  const origins = list(env.ALLOWED_ORIGIN || "https://vladperri.github.io");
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

  const auth = request.headers.get("Authorization") || "";
  let claims;
  try {
    claims = await verifyFirebaseToken(auth.startsWith("Bearer ") ? auth.slice(7) : "", env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT);
  } catch {
    return json({ error: "Invalid token", code: "auth" }, 401, cors);
  }
  const emails = list(env.ALLOWED_EMAIL).map((e) => e.toLowerCase());
  const email = String(claims.email || "").toLowerCase();
  const provider = claims.firebase?.sign_in_provider;
  if (!email || !emails.includes(email) || claims.email_verified !== true || provider !== "google.com") {
    return json({ error: "Not allowed", code: "forbidden" }, 403, cors);
  }
  if (!env.ANTHROPIC_API_KEY) return json({ error: "No API key", code: "config" }, 500, cors);

  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > MAX_BODY) return json({ error: "Too large", code: "too_large" }, 413, cors);
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BODY) return json({ error: "Too large", code: "too_large" }, 413, cors);

  // Тіло передаємо в Anthropic як є, без розбору: так воркер вкладається в ліміт CPU безкоштовного плану.
  let upstream;
  try {
    upstream = await fetch(ANTHROPIC_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": env.ANTHROPIC_VERSION || "2026-10-21",
      },
      body,
    });
  } catch {
    return json({ type: "error", error: { type: "api_error", message: "Anthropic unreachable" } }, 502, cors);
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
