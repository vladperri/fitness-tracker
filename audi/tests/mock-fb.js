// Тестова заміна js/fb.js: той самий інтерфейс (подія "audi:auth", window.AudiAuth), дані в пам'яті.
// Режим задає ?mock=…:
//   in — адміністратор (пресет A6 C7); empty — адміністратор з порожнім журналом; deny — без доступу до бази;
//   out — не увійшли; view — без входу на старій адресі (журнал адміністратора); other — увійшов без запрошення на старій адресі;
//   viewdeny — перегляд, але правила не пускають; guest — запрошений з власним авто й довідником;
//   newuser — запрошений без даних авто; noaccess — увійшов без запрошення; link — журнал guest за посиланням; badlink — посилання недійсне.
const MODE = new URLSearchParams(location.search).get("mock") || "in";
const seed = {
  records: {
    r20260328: { date: "2026-03-28", km: 179490, types: ["to", "repair"], title: "ТО й ремонт: фільтри, подушки двигуна", items: [{ n: "Масло Aral", s: "5 л", p: 2700 }, { n: "Подушка двигуна ліва FEBI", p: 5800 }], total: 22250, note: "Накладна № 10036", warn: "Без допуску VW 502 00", svc: ["engine_oil", "oil_filter", "air", "cabin"] },
    r20260624: { date: "2026-06-24", km: 182000, types: ["to"], title: "Мастило в коробці передач і Torsen", items: [{ n: "Заміна мастила", s: "ремкомплект ZF" }, { n: "Torsen", s: "оригінал", pt: "8 200 грн/л" }], total: null, note: "", warn: "", svc: ["atf", "transfer"] },
    r20261106: { date: "2026-11-06", km: 187690, types: ["to"], title: "Заміна мастила в двигуні з фільтрами", items: [{ n: "Фільтр Mahle", c: "OC 456", p: 670 }, { n: "Повітряний Wunder", c: "WH 142", p: 650 }], total: 4650, note: "Рахунок", warn: "Немає VW 502 00", svc: ["engine_oil", "oil_filter", "air", "cabin"] },
    r20261119: { date: "2026-11-19", km: 188054, types: ["repair"], title: "Передня підвіска й розвал-сходження", items: [{ n: "Наконечник рульової тяги", c: "35742 01", s: "Lemförder", p: 350 }, { n: "Підшипник маточини", c: "713 6109 00", s: "FAG", p: 1000 }], total: 5250, note: "", warn: "", svc: [] },
    r20261123: { date: "2026-11-23", km: null, types: ["to"], title: "Щітки склоочисника", items: [{ n: "Bosch Aerotwin" }], total: null, note: "", warn: "", svc: [] },
  },
  reminders: { m1: { title: "Діагностика задньої підвіски", date: "2026-11-30", km: null, note: "Шевчук", done: false } },
  settings: { main: { oilIntervalKm: 8000, oilIntervalMonths: 12 } },
  car: { main: { preset: "a6c7-caed", vin: "WAUZZZ4GXFN000001" } },
};
const guestSeed = {
  records: {
    g1: { date: "2026-10-10", km: 95000, types: ["to"], title: "Заміна мастила в двигуні", items: [{ n: "Мастило Toyota 0W-20", s: "4,4 л", p: 2100 }], total: 2600, note: "", warn: "", svc: ["engine_oil", "oil_filter"], photos: ["p1", "gone"] },
  },
  photos: { p1: { rec: "g1", kind: "doc", mime: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" } },
  reminders: {},
  settings: { main: { oilIntervalKm: 10000, oilIntervalMonths: 12, share: "tok123abc" } },
  car: {
    main: { make: "Toyota", model: "Camry", year: 2018, vin: "4T1B11HK5JU123456", engine: "2.5 л, A25A-FKS", gearbox: "автомат 8 ст.", color: "сірий", km: 97000, kmDate: "2026-11-20" },
    catalog: {
      basis: "Довідник склав AI за VIN. Перед покупкою звірте номери деталей.",
      items: {
        engine_oil: { iv: { oil: true }, title: "Мастило в двигуні", sub: "0W-20, 4,4 л", short: "Піддон двигуна", where: "Пробка в піддоні", buy: [{ name: "Toyota 0W-20", qty: "5 л", code: "08880-83264" }] },
        spark_plugs: { iv: { km: 96000, src: "Toyota" }, title: "Свічки запалювання", sub: "4 шт.", short: "Під котушками", where: "Зверху на двигуні", buy: [{ name: "Denso FK20HBR11", qty: "4 шт", code: "90919-01275" }] },
        air: { iv: { km: 48000, mo: 36, src: "рекомендація" }, title: "Повітряний фільтр двигуна", sub: "", short: "Корпус фільтра", where: "Корпус ліворуч", buy: [{ name: "Фільтр", qty: "1 шт", code: "17801-F0020" }] },
        bad: { title: "" },
      },
      tracked: ["engine_oil", "spark_plugs", "air", "ghost"],
      planned: ["spark_plugs", "air"],
    },
  },
};
const PICK = { empty: { records: {}, reminders: {}, settings: {} }, guest: guestSeed, link: guestSeed, newuser: { records: {}, reminders: {}, settings: {} } };
const store = JSON.parse(JSON.stringify(PICK[MODE] || seed));
const gstore = { audiInvites: { "friend@example.com": { by: "vlad@example.com", at: "2026-12-01" } }, audiShares: { tok123abc: { uid: "guest-uid" } } };
window.__store = store; window.__gstore = gstore; window.__writes = []; window.__gwrites = []; window.__unsubs = 0;
let listeners = [];
const copy = (x) => JSON.parse(JSON.stringify(x));
function notify() { setTimeout(() => listeners.forEach((l) => l.fn()), 5); }
function sub(fn) { const l = { fn }; listeners.push(l); setTimeout(fn, 15); return () => { window.__unsubs++; listeners = listeners.filter((x) => x !== l); }; }
const DENY = MODE === "deny" || MODE === "viewdeny";
const deny = (err) => { setTimeout(() => err && err({ code: "permission-denied" }), 15); return () => {}; };
function makeDb(st, log, denyAll) {
  const coll = (n) => st[n] || (st[n] = {});
  function docApi(path) {
    const [c, id] = path.split("/");
    return {
      set(d) { if (window.__FAIL_WRITES) return Promise.reject({ code: "unavailable" }); log.push(["set", path, copy(d)]); coll(c)[id] = copy(d); notify(); return Promise.resolve(); },
      update(d) { log.push(["update", path, copy(d)]); if (!coll(c)[id]) return Promise.reject({ code: "not-found" }); Object.assign(coll(c)[id], copy(d)); notify(); return Promise.resolve(); },
      delete() { log.push(["delete", path]); delete coll(c)[id]; notify(); return Promise.resolve(); },
      onSnapshot(next, err) { if (denyAll) return deny(err); return sub(() => { const x = coll(c)[id]; next({ id, exists: !!x, data: () => (x ? copy(x) : undefined), metadata: { fromCache: false } }); }); },
    };
  }
  return {
    putPhoto(id, meta, b64) { if (window.__FAIL_WRITES) return Promise.reject({ code: "unavailable" }); log.push(["putPhoto", "photos/" + id, copy(meta), b64.length]); coll("photos")[id] = { ...copy(meta), data: b64 }; return Promise.resolve(); },
    getPhoto(id) { const x = coll("photos")[id]; window.__photoReads = (window.__photoReads || 0) + 1; return Promise.resolve(x ? { mime: x.mime, w: x.w, h: x.h, b64: x.data } : null); },
    collection: (name) => ({
      doc: (id) => docApi(name + "/" + id),
      onSnapshot(next, err) { if (denyAll) return deny(err); return sub(() => { const c = coll(name); next({ metadata: { fromCache: false }, docs: Object.keys(c).sort().map((id) => ({ id, data: () => copy(c[id]) })) }); }); },
    }),
    doc: (path) => docApi(path),
  };
}
const db = makeDb(store, window.__writes, DENY);
const gdb = makeDb(gstore, window.__gwrites, false);
function emit(s) { window.__audiAuth = s; window.dispatchEvent(new CustomEvent("audi:auth", { detail: s })); }
const ADMIN = "owner-uid-123";
const base = { gdb, link: null, access: null };
const VLAD = { email: "vlad@example.com", name: "Vlad", uid: ADMIN };
const IN = { ...base, user: VLAD, db, uid: ADMIN, owner: true, access: "admin" };
const VIEW = { ...base, user: null, db, uid: ADMIN, owner: false };
const OTHER = { ...base, user: { email: "buyer@example.com", name: "Buyer", uid: "buyer-uid" }, db, uid: ADMIN, owner: false, access: "none" };
const GUEST_USER = { email: "friend@example.com", name: "Friend", uid: "guest-uid" };
const STATES = {
  out: { ...base, user: null, db: null, uid: null, owner: false },
  view: VIEW, viewdeny: VIEW, other: OTHER,
  guest: { ...base, user: GUEST_USER, db, uid: "guest-uid", owner: true, access: "invited" },
  newuser: { ...base, user: { email: "new@example.com", name: "New", uid: "new-uid" }, db, uid: "new-uid", owner: true, access: "invited" },
  noaccess: { ...base, user: { email: "stranger@example.com", name: "Stranger", uid: "x-uid" }, db: null, uid: null, owner: false, access: "none" },
  link: { ...base, user: null, db, uid: "guest-uid", owner: false, link: { token: "tok123abc" } },
  badlink: { ...base, user: null, db: null, uid: null, owner: false, link: { token: "nope1234", missing: true } },
};
window.AudiAI = { url: "https://ai.test/worker", model: "claude-haiku-5-5", modelPrecise: "claude-sonnet-5-5", token: () => Promise.resolve("test-token") };
window.AudiAuth = {
  signIn: () => { setTimeout(() => emit(IN), 10); return Promise.resolve(); },
  signOut: () => { setTimeout(() => emit(STATES.out), 10); return Promise.resolve(); },
  leaveView: () => { window.__left = true; },
};
setTimeout(() => emit(STATES[MODE] || IN), 20);
