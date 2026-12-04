// Тести воркера workers/audi-ai.js у Node без мережі: власний ключ RS256 замість ключів Google,
// підставний fetch замість Firestore й Anthropic. Запуск: node tests/worker_test.mjs (з папки audi).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("../../workers/audi-ai.js", import.meta.url)), "utf8");
const worker = (await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"))).default;

const PROJECT = "fitness-tracker-7ef81";
const ORIGIN = "https://vlad-audi-a6.web.app";
let passed = 0, failed = 0;
function check(name, ok, info) {
  if (ok) passed++; else { failed++; console.log("FAIL", name, info === undefined ? "" : JSON.stringify(info)); }
}

// ключ, яким «Google» підписує токени в тестах
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function token(claims, opts = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", kid: opts.kid || "k1", typ: "JWT" }));
  const body = b64url(JSON.stringify({
    aud: PROJECT, iss: "https://securetoken.google.com/" + PROJECT, iat: now - 10, exp: now + 3600,
    email_verified: true, firebase: { sign_in_provider: "google.com" }, ...claims,
  }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(head + "." + body));
  return head + "." + body + "." + (opts.badSig ? b64url(new Uint8Array(256)) : b64url(sig));
}

// підставний інтернет: ключі Google, Firestore (запрошення) і Anthropic
const INVITED = new Set(["friend@example.com"]);
const ADMIN_SUB = "admin-uid";
let calls = [];
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  calls.push({ url, init });
  if (url.startsWith("https://www.googleapis.com/")) return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "cache-control": "max-age=3600" } });
  if (url.startsWith("https://firestore.googleapis.com/")) {
    const tok = String(init.headers?.Authorization || "").slice(7);
    const sub = JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString()).sub;
    if (url.includes("?pageSize=1")) return new Response("{}", { status: sub === ADMIN_SUB ? 200 : 403 });
    const email = decodeURIComponent(url.split("/audiInvites/")[1]);
    return new Response("{}", { status: INVITED.has(email) ? 200 : (sub === ADMIN_SUB ? 404 : 404) });
  }
  if (url === "https://api.anthropic.com/v1/messages") {
    return new Response("event: message_start\ndata: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
  }
  throw new Error("unexpected fetch " + url);
};

const ENV = { ANTHROPIC_API_KEY: "test-key" };
const BODY = JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 16000, stream: true, messages: [{ role: "user", content: "x" }] });
function req(opts = {}) {
  const headers = { Origin: opts.origin === undefined ? ORIGIN : opts.origin, "Content-Type": "application/json" };
  if (opts.token) headers.Authorization = "Bearer " + opts.token;
  return new Request("https://audi-ai.example.workers.dev/", { method: opts.method || "POST", headers, body: opts.method === "OPTIONS" || opts.method === "GET" ? undefined : (opts.body ?? BODY) });
}
const code = async (res) => { try { return (await res.clone().json()).code; } catch { return null; } };

// CORS і метод
let r = await worker.fetch(req({ method: "OPTIONS" }), ENV);
check("preflight 204 with this origin", r.status === 204 && r.headers.get("Access-Control-Allow-Origin") === ORIGIN);
r = await worker.fetch(req({ method: "GET" }), ENV);
check("GET → 405", r.status === 405);
r = await worker.fetch(req({ origin: "https://evil.example" }), ENV);
check("other origin → 403 origin", r.status === 403 && (await code(r)) === "origin");
r = await worker.fetch(req({ origin: "https://other.example" }), { ...ENV, ALLOWED_ORIGIN: "https://a.example, https://other.example" });
check("ALLOWED_ORIGIN list is honoured (goes on to the token check)", r.status === 401 && (await code(r)) === "auth");

// токен
r = await worker.fetch(req({}), ENV);
check("no token → 401 auth", r.status === 401 && (await code(r)) === "auth");
r = await worker.fetch(req({ token: await token({ sub: "u1", email: "friend@example.com" }, { badSig: true }) }), ENV);
check("bad signature → 401", r.status === 401);
r = await worker.fetch(req({ token: await token({ sub: "u1", email: "friend@example.com", aud: "other-project" }) }), ENV);
check("other project → 401", r.status === 401);
r = await worker.fetch(req({ token: await token({ sub: "u1", email: "friend@example.com", exp: 10 }) }), ENV);
check("expired → 401", r.status === 401);
r = await worker.fetch(req({ token: await token({ sub: "u1", email: "friend@example.com", email_verified: false }) }), ENV);
check("unverified email → 403", r.status === 403 && (await code(r)) === "forbidden");

// доступ: запрошення, адміністратор, сторонній
calls = [];
r = await worker.fetch(req({ token: await token({ sub: "u-friend", email: "Friend@Example.com" }) }), ENV);
const up = calls.find((c) => c.url === "https://api.anthropic.com/v1/messages");
check("invited → passes to Anthropic", r.status === 200 && !!up && up.init.headers["x-api-key"] === "test-key" && r.headers.get("Access-Control-Allow-Origin") === ORIGIN);
check("body passed as is", up && new TextDecoder().decode(up.init.body) === BODY);
check("invite looked up by lowercased email with the user's token", calls.some((c) => c.url.endsWith("/audiInvites/friend%40example.com") && String(c.init.headers.Authorization).startsWith("Bearer ")));
calls = [];
await worker.fetch(req({ token: await token({ sub: "u-friend", email: "friend@example.com" }) }), ENV);
check("access answer cached", !calls.some((c) => c.url.includes("firestore")));
r = await worker.fetch(req({ token: await token({ sub: ADMIN_SUB, email: "admin@example.com" }) }), ENV);
check("admin (may list invites) → passes", r.status === 200);
r = await worker.fetch(req({ token: await token({ sub: "u-stranger", email: "stranger@example.com" }) }), ENV);
check("not invited → 403 forbidden", r.status === 403 && (await code(r)) === "forbidden");
calls = [];
r = await worker.fetch(req({ token: await token({ sub: "u-boss", email: "boss@example.com" }) }), { ...ENV, ALLOWED_EMAIL: "x@example.com, Boss@example.com" });
check("ALLOWED_EMAIL skips Firestore", r.status === 200 && !calls.some((c) => c.url.includes("firestore")));

// тіло: модель, стеля відповіді, розмір, ключ
const T = await token({ sub: "u-friend", email: "friend@example.com" });
r = await worker.fetch(req({ token: T, body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 1000 }) }), ENV);
check("other model → 400 model", r.status === 400 && (await code(r)) === "model");
r = await worker.fetch(req({ token: T, body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 64000 }) }), ENV);
check("max_tokens over the cap → 400", r.status === 400 && (await code(r)) === "model");
r = await worker.fetch(req({ token: T, body: JSON.stringify({ max_tokens: 100, model: "claude-haiku-5-5" }) }), ENV);
check("body must start with model → 400", r.status === 400);
r = await worker.fetch(req({ token: T, body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 16000, messages: [] }) }), ENV);
check("sonnet allowed", r.status === 200);
r = await worker.fetch(req({ token: T, body: '{"model":"claude-haiku-5-5","max_tokens":10,"x":"' + "a".repeat(26 * 1024 * 1024) + '"}' }), ENV);
check("too large → 413", r.status === 413 && (await code(r)) === "too_large");
r = await worker.fetch(req({ token: T }), {});
check("no API key → 500 config", r.status === 500 && (await code(r)) === "config");
calls = [];
r = await worker.fetch(req({ token: T }), { ANTHROPIC_API_KEY: "  test-key\n" });
const up2 = calls.find((c) => c.url === "https://api.anthropic.com/v1/messages");
check("key with spaces or newline around is trimmed", r.status === 200 && up2 && up2.init.headers["x-api-key"] === "test-key");
r = await worker.fetch(req({ token: T }), { ANTHROPIC_API_KEY: 'curl https://api.anthropic.com/v1/messages --header "x-api-key: test-key"' });
check("pasted curl instead of key → 500 config_key", r.status === 500 && (await code(r)) === "config_key");
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => { if (String(url).startsWith("https://api.anthropic.com/")) throw new TypeError("network"); return realFetch(url, init); };
r = await worker.fetch(req({ token: T }), ENV);
check("Anthropic unreachable → 502 upstream", r.status === 502 && (await code(r)) === "upstream");
globalThis.fetch = realFetch;

console.log(`worker: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
