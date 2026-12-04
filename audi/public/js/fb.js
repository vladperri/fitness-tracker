// Firebase для журналу авто: вхід через Google і Firestore з кешем на пристрої.
// Віддає app.js подію "audi:auth" зі станом:
//   user     — хто увійшов (або null);
//   db       — журнал, який показуємо: collection(name).onSnapshot / .doc(id).set,
//              doc('a/b').set|update|delete|onSnapshot, batchSet([[path, data]]),
//              putPhoto(id, meta, base64) / getPhoto(id) → { mime, w, h, b64 } | null; null — журналу немає;
//   uid      — чий це журнал; owner — чи може той, хто увійшов, його редагувати;
//   access   — 'admin' | 'invited' | 'none' для того, хто увійшов; 'owner' — правила ще старі
//              й запрошення не перевірити: відкриваємо власний журнал, писати дозволять лише правила;
//   link     — { token, missing } коли журнал відкрито за посиланням /v/код;
//   gdb      — спільні колекції (запрошення, посилання): той самий інтерфейс, шляхи від кореня бази.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, onAuthStateChanged, signOut,
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, getDoc, getDocFromServer, getDocsFromServer, query, limit, onSnapshot, setDoc, updateDoc, deleteDoc, writeBatch, Bytes,
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { FIREBASE_CONFIG, ROOT, INVITES, SHARES, LEGACY_HOSTS, LEGACY_TOKEN, AI_URL, AI_MODEL, AI_MODEL_PRECISE } from "./config.js";

// Окреме ім'я застосунку, щоб вхід і кеш не перетиналися з трекерами на тому самому домені.
const app = initializeApp(FIREBASE_CONFIG, "audi-a6");
const auth = getAuth(app);
let db;
try {
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch {
  db = initializeFirestore(app, {});
}

// Firestore не приймає undefined; JSON прибирає такі поля й лишає null.
const clean = (v) => JSON.parse(JSON.stringify(v));
const meta = (m) => ({ fromCache: m.fromCache, hasPendingWrites: m.hasPendingWrites });
const qsnap = (s) => ({ metadata: meta(s.metadata), docs: s.docs.map((d) => ({ id: d.id, data: () => d.data() })) });
const dsnap = (s) => ({ id: s.id, exists: s.exists(), data: () => s.data(), metadata: meta(s.metadata) });

function docApi(ref) {
  return {
    set: (d) => setDoc(ref, clean(d)),
    update: (d) => updateDoc(ref, clean(d)),
    delete: () => deleteDoc(ref),
    onSnapshot: (next, err) => onSnapshot(ref, { includeMetadataChanges: true }, (s) => next(dsnap(s)), err),
  };
}

// base — сегменти шляху, від яких рахуються doc('a/b') і collection(name)
function adapter(base) {
  const at = (path) => doc(db, ...base, ...path.split("/"));
  return {
    collection(name) {
      const ref = collection(db, ...base, name);
      return {
        doc: (id) => docApi(doc(ref, id)),
        onSnapshot: (next, err) => onSnapshot(ref, { includeMetadataChanges: true }, (s) => next(qsnap(s)), err),
      };
    },
    doc: (path) => docApi(at(path)),
    // Фото документів лежать у самій базі (без плану Blaze немає сховища файлів): photos/{id}, байти в полі data.
    putPhoto: (id, meta, b64) => setDoc(at("photos/" + id), { ...clean(meta), data: Bytes.fromBase64String(b64) }),
    async getPhoto(id) {
      const s = await getDoc(at("photos/" + id));
      if (!s.exists()) return null;
      const d = s.data();
      return { mime: d.mime || "image/jpeg", w: d.w || null, h: d.h || null, b64: d.data && d.data.toBase64 ? d.data.toBase64() : "" };
    },
    async batchSet(entries) {
      // Firestore дозволяє до 500 операцій в одному пакеті.
      for (let i = 0; i < entries.length; i += 450) {
        const b = writeBatch(db);
        entries.slice(i, i + 450).forEach(([path, data]) => b.set(at(path), clean(data)));
        await b.commit();
      }
    },
  };
}
const journal = (uid) => adapter([ROOT, uid]);
const gdb = {
  collection: (name) => adapter([]).collection(name),
  doc: (path) => adapter([]).doc(path),
};

// Посилання для перегляду: /v/код. Код тримаємо в sessionStorage, щоб переходи між вкладками
// й перезавантаження сторінки лишались у тому самому журналі.
const VIEW_KEY = "audi-view";
function viewToken() {
  const m = /^\/v\/([A-Za-z0-9_-]{6,64})\/?$/.exec(location.pathname);
  try {
    if (m) sessionStorage.setItem(VIEW_KEY, m[1]);
    return m ? m[1] : sessionStorage.getItem(VIEW_KEY);
  } catch {
    return m ? m[1] : null;
  }
}
const legacyHost = () => LEGACY_HOSTS.indexOf(location.hostname) >= 0;

// Доступ того, хто увійшов. Адміністратору правила дозволяють читати список запрошень;
// запрошеному — свій документ audiInvites/{пошта}. Питаємо сервер, а не кеш; останню відповідь
// пам'ятаємо, щоб без мережі журнал теж відкривався.
const deniedErr = (e) => !!e && e.code === "permission-denied";
async function accessOf(u) {
  const key = "audi-access-" + u.uid;
  const remember = (a) => { try { localStorage.setItem(key, a); } catch { /* приватний режим */ } return a; };
  const cached = () => { try { return localStorage.getItem(key) || "none"; } catch { return "none"; } };
  try {
    await getDocsFromServer(query(collection(db, INVITES), limit(1)));
    return remember("admin");
  } catch (e) {
    if (!deniedErr(e)) return cached();
  }
  try {
    const s = await getDocFromServer(doc(db, INVITES, String(u.email || "").toLowerCase()));
    return remember(s.exists() ? "invited" : "none");
  } catch (e) {
    // старі правила не дають навіть перевірити запрошення — власний журнал, як було раніше
    return deniedErr(e) ? "owner" : cached();
  }
}
// чий журнал показувати на старій адресі без входу
async function legacyUid() {
  try {
    const s = await getDoc(doc(db, SHARES, LEGACY_TOKEN));
    return s.exists() ? s.data().uid || null : null;
  } catch {
    return null;
  }
}

async function resolve(u) {
  const user = u ? { email: u.email, name: u.displayName, photo: u.photoURL, uid: u.uid } : null;
  const base = { user, gdb, access: null, link: null };
  const token = viewToken();
  if (token) {
    if (u) base.access = await accessOf(u);
    try {
      const s = await getDoc(doc(db, SHARES, token));
      const uid = s.exists() ? s.data().uid : null;
      if (uid) return { ...base, db: journal(uid), uid, owner: false, link: { token } };
    } catch { /* немає мережі або доступу — як недійсне посилання */ }
    return { ...base, db: null, uid: null, owner: false, link: { token, missing: true } };
  }
  if (u) {
    const access = await accessOf(u);
    if (access !== "none") return { ...base, access, db: journal(u.uid), uid: u.uid, owner: true };
    base.access = access;
  }
  const lu = legacyHost() ? await legacyUid() : null;
  if (lu) return { ...base, db: journal(lu), uid: lu, owner: false };
  return { ...base, db: null, uid: null, owner: false };
}

function emit(state) {
  window.__audiAuth = state;
  window.dispatchEvent(new CustomEvent("audi:auth", { detail: state }));
}

window.AudiAuth = {
  async signIn() {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    try {
      await signInWithPopup(auth, provider);
    } catch (e) {
      const code = e && e.code;
      if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
        return signInWithRedirect(auth, provider);
      }
      throw e;
    }
  },
  signOut: () => signOut(auth),
  // вийти з журналу за посиланням і відкрити свій
  leaveView() {
    try { sessionStorage.removeItem(VIEW_KEY); } catch { /* приватний режим */ }
    location.replace("/");
  },
};

// AI-розбір нарядів: адреса воркера, моделі й токен входу для нього.
window.AudiAI = {
  url: AI_URL,
  model: AI_MODEL,
  modelPrecise: AI_MODEL_PRECISE,
  token: () => (auth.currentUser ? auth.currentUser.getIdToken() : Promise.reject(Object.assign(new Error("auth"), { code: "auth" }))),
};

let seq = 0;
onAuthStateChanged(auth, (u) => {
  const mine = ++seq;
  resolve(u).then((state) => { if (mine === seq) emit(state); });
});
