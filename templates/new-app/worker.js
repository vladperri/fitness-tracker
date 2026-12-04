// Шаблон воркера Cloudflare — проксі до Anthropic API для одного застосунку.
// Секрети (Settings → Variables → Secrets, НЕ в коді):
//   ANTHROPIC_KEY — ключ Anthropic;
//   ALLOWED_UIDS  — UID через кому, кому можна (UID лише тут і в «Інфраструктурі»).
// Змінні: FB_API_KEY — web apiKey Firebase (публічний), MODEL — за замовчуванням Haiku.
// Застосунок шле { idToken, msgs | kind… }; воркер перевіряє токен у Google
// і лише тоді йде в API. CORS — тільки з GitHub Pages.

const ORIGIN = "https://vladperri.github.io";

export default {
  async fetch(req, env) {
    const cors = { "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    if (req.method !== "POST") return json({ error: "Лише POST" }, 405, cors);

    let body;
    try { body = await req.json(); } catch { return json({ error: "Не JSON" }, 400, cors); }

    // Перевірка входу: Google сам розбирає токен — без власної криптографії у воркері.
    const uid = await uidOf(body.idToken, env.FB_API_KEY);
    if (!uid) return json({ error: "Увійди через Google" }, 401, cors);
    const allowed = String(env.ALLOWED_UIDS || "").split(",").map(s => s.trim()).filter(Boolean);
    if (allowed.length && !allowed.includes(uid)) return json({ error: "Немає доступу" }, 403, cors);

    // ЗАМІНИ: системний промпт і формат відповіді під застосунок.
    const system = "Ти помічник у застосунку. Відповідай українською, коротко.";
    const msgs = Array.isArray(body.msgs) ? body.msgs.slice(-16) : [{ role: "user", content: String(body.text || "") }];

    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: env.MODEL || "claude-haiku-5-5", max_tokens: 1024, system, messages: msgs })
    });
    if (!r.ok) return json({ error: "API відповів " + r.status }, 502, cors);
    const j = await r.json();
    const reply = (j.content || []).filter(c => c.type === "text").map(c => c.text).join("\n");
    return json({ reply }, 200, cors);
  }
};

async function uidOf(idToken, apiKey) {
  if (!idToken || !apiKey) return null;
  const r = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + apiKey, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken })
  });
  if (!r.ok) return null;
  const j = await r.json();
  return (j.users && j.users[0] && j.users[0].localId) || null;
}

function json(o, status, headers) {
  return new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}
