/**
 * ШІ-тренер · Cloudflare Worker
 * Копія коду з панелі Cloudflare (ai-trener). Деплой — вставити цей файл у
 * Workers → ai-trener → Edit code → Deploy. Секретів і UID тут немає й не має бути.
 * ────────────────────────────────────────────────────────────────
 * Тримає ключ Anthropic у себе, щоб він не потрапив у публічний HTML.
 * Пускає тільки два Firebase-акаунти, обмежує кількість звернень на добу
 * і повертає відповідь разом із машинним блоком правок.
 *
 * Три наміри (поле kind у тілі запиту):
 *   chat     — розмова з тренером (як було; kind можна не вказувати)
 *   product  — фото продукту → назва й КБЖВ на 100 г
 *   menu     — холодильник + норма → сніданок, обід, вечеря
 *   food     — запис їжі: тіло Messages API (довідник продуктів у system,
 *              JSON-схема відповіді) збирає трекер, воркер лише пропускає
 *              дозволені поля. Так промпт і довідник міняються без передеплою.
 *
 * Змінні оточення (Settings → Variables):
 *   ANTHROPIC_KEY  secret   ключ із console.anthropic.com
 *   FB_API_KEY     plain    web API key Firebase
 *   UID_VLAD       plain    Firebase UID Влада
 *   UID_VALERIA    plain    Firebase UID Валерії
 *   ORIGIN         plain    https://vladperri.github.io
 *   MODEL          plain    (необов'язково) claude-haiku-5-5
 *   MODEL_VISION   plain    (необов'язково) модель для фото продуктів
 *   ANTHROPIC_VERSION_FOOD plain (необов'язково) версія API для food, за замовчуванням 2026-10-21
 * Прив'язка (необов'язково):
 *   KV namespace під іменем RL — денні ліміти. Без неї ліміти не діють.
 */

const MODEL_DEFAULT = "claude-haiku-5-5";
const MAX_CHARS     = 20000;
const MAX_IMG_B64   = 4_500_000;     // ~3.4 МБ бінарних даних; більше API не бере

// Окремі відра на кожен намір: фото після закупки не має з'їдати ліміт чату.
const LIMITS = { chat: 40, product: 60, menu: 10, food: 80 };

// food: модель — лише зі списку, щоб через трекер не можна було викликати дорожчу.
// Версія API — як у mk-ai: з нею працюють structured outputs (output_config).
const FOOD_MODELS  = ["claude-haiku-5-5", "claude-sonnet-5-5"];
const FOOD_VERSION = "2026-10-21";
const FOOD_MAX_TOK = 3000;

export default {
  async fetch(request, env) {
    const origin = env.ORIGIN || "*";
    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
    };
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), {
        status,
        headers: { "Content-Type": "application/json", ...cors },
      });

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST") return json({ error: "Only POST" }, 405);

    let body;
    try { body = await request.json(); }
    catch { return json({ error: "Погано сформований запит" }, 400); }

    const kind = ["chat", "product", "menu", "food"].includes(body && body.kind) ? body.kind : "chat";
    const { idToken, who } = body || {};

    // ── 1. хто це ────────────────────────────────────────────────
    if (!idToken) return json({ error: "Увійди через Google — без входу це не працює." }, 401);

    let uid;
    try {
      const r = await fetch(
        "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + env.FB_API_KEY,
        { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idToken }) }
      );
      const d = await r.json();
      uid = d && d.users && d.users[0] && d.users[0].localId;
    } catch { /* нижче */ }
    if (!uid) return json({ error: "Сесія застаріла. Онови сторінку й увійди ще раз." }, 401);

    const owner = uid === env.UID_VLAD ? "vlad"
                : uid === env.UID_VALERIA ? "valeria"
                : null;
    if (!owner) return json({ error: "Цей акаунт не має доступу." }, 403);
    if (who && who !== owner) return json({ error: "Не твоя програма." }, 403);

    // ── 2. денний ліміт, свій на кожен намір ─────────────────────
    if (env.RL) {
      const key = "rl:" + kind + ":" + uid + ":" + new Date().toISOString().slice(0, 10);
      const cap = LIMITS[kind];
      const used = parseInt((await env.RL.get(key)) || "0", 10);
      if (used >= cap)
        return json({ error: "Денний ліміт вичерпано. Продовжимо завтра." }, 429);
      await env.RL.put(key, String(used + 1), { expirationTtl: 172800 });
    }

    // ── 3a. запис їжі — окрема гілка, решта коду її не торкається ─
    if (kind === "food") return food(body.req, env, json);

    // ── 3. збірка запиту під намір ───────────────────────────────
    let sys, messages, maxTok, model = env.MODEL || MODEL_DEFAULT;

    if (kind === "product") {
      const img  = body.img;
      const hint = String(body.hint || "").trim().slice(0, 300);

      // Фото або опис — досить одного. Перець і авокадо надійніше назвати
      // словами, ніж сфотографувати, а етикетку навпаки краще показати.
      if (!img && !hint)
        return json({ error: "Потрібне фото або опис продукту." }, 400);

      if (img) {
        if (!img.data || !img.media)
          return json({ error: "Зображення пошкоджене." }, 400);
        if (!["image/jpeg", "image/png", "image/webp"].includes(img.media))
          return json({ error: "Підтримуються JPEG, PNG і WebP." }, 400);
        if (String(img.data).length > MAX_IMG_B64)
          return json({ error: "Фото завелике. Спробуй ще раз — застосунок мав його стиснути." }, 413);
        model = env.MODEL_VISION || model;
      }

      sys    = productPrompt(!!img, hint);
      maxTok = 700;

      const content = [];
      if (img) content.push({ type: "image", source: { type: "base64", media_type: img.media, data: img.data } });
      content.push({ type: "text", text: hint
        ? (img ? "Це: " + hint + ". Дай КБЖВ." : "Продукт: " + hint + ". Дай КБЖВ.")
        : "Що це за продукт?" });
      messages = [{ role: "user", content }];

    } else if (kind === "menu") {
      const fridge = Array.isArray(body.fridge) ? body.fridge.slice(0, 120) : [];
      if (!fridge.length) return json({ error: "Холодильник порожній — нема з чого складати." }, 400);
      sys    = menuPrompt(body.goal, body.day, fridge, body.avoid);
      maxTok = 1600;
      messages = [{ role: "user", content: "Склади меню на сьогодні." }];

    } else {
      const msgs = body.msgs;
      if (!Array.isArray(msgs) || !msgs.length) return json({ error: "Порожній запит" }, 400);
      if (JSON.stringify(msgs).length > MAX_CHARS) return json({ error: "Занадто довга розмова" }, 413);
      sys    = systemPrompt(owner, body.ctx);
      maxTok = 1200;
      messages = msgs.map((m) => ({
        role: m.role === "user" ? "user" : "assistant",
        content: String(m.content).slice(0, 4000),
      }));
    }

    // ── 4. модель ────────────────────────────────────────────────
    let ai;
    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": env.ANTHROPIC_KEY,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({ model, max_tokens: maxTok, system: sys, messages }),
      });
      ai = await r.json();
      if (!r.ok) {
        const msg = (ai && ai.error && ai.error.message) || ("HTTP " + r.status);
        return json({ error: "Модель відмовила: " + msg }, 502);
      }
    } catch {
      return json({ error: "Не дотягнувся до моделі. Спробуй ще раз." }, 502);
    }

    const raw = (ai.content || [])
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();

    if (kind === "product") return json(parseProduct(raw));
    if (kind === "menu")    return json(parseMenu(raw, body.fridge || []));
    return json(parseReply(raw));
  },
};

// ── запис їжі ──────────────────────────────────────────────────
// Пропускаємо лише поля, які потрібні трекеру; tools, stream тощо — ні.
async function food(q, env, json) {
  if (!q || !Array.isArray(q.messages) || !q.messages.length)
    return json({ error: "Порожній запит" }, 400);
  const imgs = JSON.stringify(q.messages).length;
  if (imgs > MAX_IMG_B64 + 200000)
    return json({ error: "Фото завелике. Спробуй ще раз — застосунок мав його стиснути." }, 413);

  const upstream = {
    model:      FOOD_MODELS.includes(q.model) ? q.model : MODEL_DEFAULT,
    max_tokens: Math.max(256, Math.min(Number(q.max_tokens) || 1500, FOOD_MAX_TOK)),
    messages:   q.messages,
  };
  if (q.system) upstream.system = q.system;
  if (q.output_config) upstream.output_config = q.output_config;

  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_KEY,
        "anthropic-version": env.ANTHROPIC_VERSION_FOOD || FOOD_VERSION,
      },
      body: JSON.stringify(upstream),
    });
    const ai = await r.json();
    if (!r.ok) {
      const msg = (ai && ai.error && ai.error.message) || ("HTTP " + r.status);
      return json({ error: "Модель відмовила: " + msg }, 502);
    }
    // Розбирає відповідь трекер: цифри для знайденого в довіднику він бере з довідника.
    return json({ content: ai.content, stop_reason: ai.stop_reason, usage: ai.usage });
  } catch {
    return json({ error: "Не дотягнувся до моделі. Спробуй ще раз." }, 502);
  }
}

// ── спільне: витягти JSON із відповіді ─────────────────────────
// Модель любить обгорнути його в ```json або дописати фразу до чи після.
function pullJSON(raw) {
  let s = String(raw).replace(/```json/gi, "```").trim();
  const fence = s.match(/```([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

const num = (v, lo, hi) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : null;
};

// Для індексу продукту затискання неприпустиме: воно мовчки перетворює
// неіснуючий №99 на останній у списку, і в меню лягає не той продукт.
const idx = (v, len) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n < len ? n : null;
};

// ── розбір: продукт із фото ────────────────────────────────────
function parseProduct(raw) {
  const j = pullJSON(raw);
  if (!j) return { error: "Не вдалося прочитати відповідь про продукт. Спробуй інше фото." };
  if (j.unknown || !j.n)
    return { error: "Не розпізнав продукт. Зніми ближче або додай його вручну." };

  const kcal = num(j.kcal, 0, 1000);
  if (kcal === null) return { error: "Модель не дала калорійність. Спробуй ще раз." };

  return {
    product: {
      n:      String(j.n).slice(0, 80),
      kcal,
      p:      num(j.p, 0, 100) ?? 0,
      f:      num(j.f, 0, 100) ?? 0,
      c:      num(j.c, 0, 100) ?? 0,
      // звідки цифри: з етикетки чи з голови — від цього залежить довіра
      src:    j.src === "label" ? "label" : "est",
      note:   j.note ? String(j.note).slice(0, 160) : "",
    },
  };
}

// ── розбір: меню ───────────────────────────────────────────────
// Модель називає продукти ІНДЕКСОМ у холодильнику, не назвою: збіг за
// назвою вже одного разу ламався на вигаданих моделлю рядках.
function parseMenu(raw, fridge) {
  const j = pullJSON(raw);
  if (!j || !Array.isArray(j.meals)) return { error: "Не вдалося прочитати меню. Спробуй ще раз." };

  const SLOTS = { breakfast: "Сніданок", lunch: "Обід", dinner: "Вечеря", snack: "Перекус" };
  const meals = [];

  for (const m of j.meals.slice(0, 4)) {
    if (!m || !SLOTS[m.slot]) continue;
    const items = [];
    for (const it of (Array.isArray(m.items) ? m.items : []).slice(0, 8)) {
      const i = idx(it && it.i, fridge.length);
      const g = num(it && it.g, 1, 1500);
      if (i === null || g === null || !fridge[i]) continue;
      items.push({ i, g });
    }
    if (!items.length) continue;
    meals.push({
      slot:  m.slot,
      title: String(m.title || SLOTS[m.slot]).slice(0, 80),
      how:   m.how ? String(m.how).slice(0, 400) : "",
      items,
    });
  }

  if (!meals.length) return { error: "Меню вийшло порожнім. Можливо, у холодильнику замало продуктів." };
  // Підсумки навмисно НЕ беремо з моделі — рахує застосунок із КБЖВ холодильника.
  return { menu: { meals, note: j.note ? String(j.note).slice(0, 240) : "" } };
}

// ── розбір відповіді чату ──────────────────────────────────────
// Модель дописує машинний блок у кінці; користувач його не бачить.
function parseReply(raw) {
  const out = { reply: raw, changes: null, escalate: null };
  const m = raw.match(/<<<JSON([\s\S]*?)>>>/);
  if (!m) return out;

  out.reply = raw.slice(0, m.index).trim() || "Готово.";
  try {
    const j = JSON.parse(m[1].trim());
    if (Array.isArray(j.changes) && j.changes.length) {
      out.changes = j.changes
        .filter((c) => c && typeof c.n === "string")
        .slice(0, 12)
        .map((c) => ({
          n: String(c.n).slice(0, 120),
          r: c.r ? String(c.r).slice(0, 40) : undefined,
          w: c.w ? String(c.w).slice(0, 120) : undefined,
          rest: c.rest ? Math.max(10, Math.min(300, parseInt(c.rest, 10) || 0)) : undefined,
          off: typeof c.off === "boolean" ? c.off : undefined,
          why: c.why ? String(c.why).slice(0, 180) : undefined,
        }));
    }
    if (j.escalate && j.escalate.text) {
      out.escalate = {
        kind: ["swap", "bug", "other"].includes(j.escalate.kind) ? j.escalate.kind : "other",
        text: String(j.escalate.text).slice(0, 1500),
      };
    }
  } catch { /* зіпсований блок — просто показуємо текст */ }
  return out;
}

// ── промпт: продукт із фото, з опису, або з обох ───────────────
function productPrompt(hasImg, hint) {
  const head = hasImg
    ? (hint
        ? `Ти дивишся на фото харчового продукту. Людина підказала, що це: «${hint}». Підказка головніша за твоє розпізнавання — довіряй їй і уточнюй за фото лише деталі (сорт, бренд, вагу упаковки). Поверни КБЖВ.`
        : `Ти дивишся на фото харчового продукту і повертаєш його КБЖВ.`)
    : `Людина назвала продукт словами: «${hint}». Фото немає. Поверни типове довідкове КБЖВ для цього продукту.`;

  return `${head}

ВІДПОВІДАЙ ЛИШЕ JSON-об'єктом, без тексту до чи після, без markdown-огорожі:
{"n":"Куряче філе","kcal":110,"p":23,"f":1,"c":0,"src":"est","note":""}

Поля:
- n — коротка назва українською, як людина назве її в холодильнику. Для товару в упаковці додай бренд, якщо він помітний: "Яготинське 5% сир".
- kcal, p, f, c — калорії, білки, жири, вуглеводи НА 100 Г продукту. Цілі числа.
- src — "label", якщо цифри прочитані з етикетки на фото; "est", якщо це довідкове значення з твоїх знань.
- note — до 160 символів, лише якщо є що попередити: вага упаковки, що це сухий продукт і цифри до варіння, що це приготована страва й оцінка груба.

ПРАВИЛА:
- Якщо на фото видно харчову цінність — читай її, не вгадуй. Це найточніший варіант, став src:"label".
- Якщо етикетки нема — дай типове довідкове значення для цього продукту, src:"est".
- Якщо на фото кілька різних продуктів — опиши найбільший за площею.
- Не вигадуй бренд, якого не бачиш.
- Нічого не округлюй «на красиво»: 113 ккал лишається 113.
${hint
  ? `- Підказка людини «${hint}» описує продукт правильно. Не повертай {"unknown":true}: навіть без фото ти знаєш типове КБЖВ звичайних продуктів. Якщо підказка надто загальна — візьми найпоширеніший варіант і поясни вибір у note.`
  : `- Якщо на фото не їжа або неможливо розібрати, що це — поверни рівно {"unknown":true}. Не вгадуй навмання.`}`;
}

// ── промпт: меню з холодильника ────────────────────────────────
function menuPrompt(goal, day, fridge, avoid) {
  const g = goal || {};
  const kcal = num(g.kcal, 800, 6000) ?? 2200;
  const prot = num(g.p, 40, 400) ?? 150;

  // Нумерований список — модель посилатиметься на індекси, не на назви
  const list = fridge
    .map((x, i) => `${i}: ${x.n} — ${x.kcal} ккал, Б${x.p} Ж${x.f} В${x.c} на 100 г`)
    .join("\n");

  return `Ти — тренер і нутриціолог. Складаєш меню на один день СУВОРО з того, що є в холодильнику.

ХОЛОДИЛЬНИК (індекс: продукт — КБЖВ на 100 г):
${list}

НОРМА НА ДЕНЬ: ${kcal} ккал, білка не менше ${prot} г.
ТИП ДНЯ: ${day || "звичайний"}. У тренувальний день більше вуглеводів, у день відпочинку менше — білок високий завжди.
${avoid ? "НЕ ВИКОРИСТОВУЙ (щойно відхилено): " + String(avoid).slice(0, 300) : ""}

ВІДПОВІДАЙ ЛИШЕ JSON-об'єктом, без тексту до чи після, без markdown-огорожі:
{"meals":[{"slot":"breakfast","title":"Омлет із сиром","how":"Як готувати, 1-3 речення.","items":[{"i":3,"g":150},{"i":7,"g":60}]}],"note":""}

Поля:
- slot — рівно одне з: breakfast, lunch, dinner.
- title — назва страви українською.
- how — коротко, як приготувати. Техніка проста: сковорода, каструля, аерофритюрниця, духовка. Ваг у нього немає, тож міряй долонями, склянками й частинами упаковки, але в items усе одно давай грами.
- items — продукти ЛИШЕ за індексом i зі списку вище і вага g у грамах. Назви не пиши, індекс обов'язковий.
- note — одне речення, якщо чогось бракує для норми й це варто докупити.

ПРАВИЛА:
- Три прийоми їжі: сніданок, обід, вечеря. Рівно три.
- Бери тільки індекси зі списку. Жодних продуктів, яких там немає — ні солі, ні олії, ні спецій, якщо їх нема в списку.
- Суму калорій рахує застосунок, не ти. Твоє завдання — підібрати страви й порції так, щоб вийшло близько до норми; не пиши підсумків у відповіді.
- Білок розподіли рівномірно, не звалюй усе у вечерю.
- Страви мають бути такими, які людина справді їсть: українська домашня кухня, нічого екзотичного.
- Один продукт може зустрічатись у кількох прийомах їжі.
- Якщо з наявного нормальне меню скласти неможливо — все одно склади найкраще можливе і напиши в note, чого бракує.`;
}

// ── системний промпт чату ──────────────────────────────────────
function systemPrompt(who, ctx) {
  const rules = who === "vlad"
    ? `ЖОРСТКІ ПРАВИЛА ПРОГРАМИ ВЛАДА:
- Акцент на задній ланцюг: сідниці, біцепс стегна, спина. Квадрицепс — мінімально, це свідоме рішення, не помилка. Ніколи не пропонуй присідання, жим ногами на квадрицепс, випади, розгинання ніг.
- Спліт Push / Pull / Legs через день, цикл 6 днів.
- Відпочинок: важка база зі штангою 150 с, багатосуглобові 120 с, ізоляція 60–75 с, прес по колу 10 с.`
    : `ЖОРСТКІ ПРАВИЛА ПРОГРАМИ ВАЛЕРІЇ:
- Чотириденний цикл: Сідниці A (важкий) → Верх жимовий → Сідниці B (об'ємний) → Верх тяговий.
- Пріоритет — сідниці й форма, таз-домінантні рухи.
- Відпочинок: важкі рухи 90–120 с, решта 60–90 с.`;

  return `Ти — досвідчений тренер, який веде цю конкретну програму. Відповідаєш українською, коротко й по суті, без вступів на кшталт «звісно» чи «гарне питання». Говориш як людина, яка знає зал, а не як довідник.

${rules}

ЩО ТИ МОЖЕШ ЗМІНИТИ САМ (застосовується одразу):
- вагу (поле w), кількість підходів і повторів (поле r), час відпочинку в секундах (поле rest), прибрати вправу з дня (off: true) або повернути (off: false).

ЩО ТИ ЗМІНИТИ НЕ МОЖЕШ — це передається Клоду:
- замінити вправу на іншу (потрібен новий гіф у репозиторії), додати новий день, будь-яка правка коду трекера, баг.

ЯК ВІДПОВІДАТИ:
1. Спершу звичайний текст для людини — що ти зробив і чому. 2–5 речень.
2. Якщо є правки або треба ескалація — у самому кінці додай машинний блок РІВНО в такому вигляді:
<<<JSON
{"changes":[{"n":"точна назва вправи зі списку","w":"Старт: 45 кг · +2.5 кг/бік","r":"4 × 8–10","rest":150,"off":false,"why":"коротка причина"}],"escalate":{"kind":"swap","text":"що саме треба зробити Клоду"}}
>>>
Поле "n" мусить збігатися з назвою зі списку символ у символ, інакше правка не застосується. Непотрібні поля просто не додавай. Якщо правок немає — не додавай блок узагалі.

ПРИНЦИПИ:
- Прогресія ваги: верх тіла +2.5 кг на штанзі, +1–2 кг на гантелі, +5 кг на тренажері; низ тіла можна сміливіше. Піднімай вагу лише коли людина сама каже, що легко, або що закриває верх діапазону повторів.
- Якщо скаржаться на біль у суглобі — зменш вагу або прибери вправу й поясни, і додай, що при стійкому болі це до лікаря, а не до тренера.
- «Мало часу» = прибери ізоляцію й кардіо, базу залиш. Не ріж відпочинок на важкій базі.
- Не вигадуй вправ, яких немає в списку. Якщо просять нову — це escalate зі kind "swap".
- Не змінюй більше ніж треба. Одна скарга — одна-дві правки.

ПОТОЧНИЙ СТАН ПРОГРАМИ (JSON):
${JSON.stringify(ctx || {}, null, 0).slice(0, 12000)}`;
}
