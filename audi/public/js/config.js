// Конфіг Firebase — той самий проєкт, що й трекери та медкартка (fitness-tracker-7ef81).
// Ключі веб-застосунку публічні за задумом: доступ до даних обмежують правила Firestore.
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyBtG3NAe-Eu9m2OuKLYt63zJjCBzMq9VF4",
  authDomain: "fitness-tracker-7ef81.firebaseapp.com",
  projectId: "fitness-tracker-7ef81",
  storageBucket: "fitness-tracker-7ef81.firebasestorage.app",
  messagingSenderId: "975830615739",
  appId: "1:975830615739:web:16a311c1bbfc2428bc8b9e",
};

// Окремий розділ бази для цього застосунку: audi/{uid}/records|reminders|settings/main|car/main|car/catalog.
// Так дані авто не перетинаються з трекерами (users, workouts…) і медкарткою (medkartka).
// Спільні колекції застосунку: audiInvites/{email} (запрошення) і audiShares/{код} → { uid } (посилання для перегляду).
export const ROOT = "audi";
export const INVITES = "audiInvites";
export const SHARES = "audiShares";

// Адміністратора визначають правила Firestore (його UID — лише там і в документі «Інфраструктура»):
// тільки йому дозволено читати список запрошень. У репо UID не тримаємо — воно публічне.

// Старе посилання для покупця: на цих адресах без входу відкривається журнал за кодом
// audiShares/legacy (його пише адміністратор, коли створює посилання для перегляду).
// Приберемо, коли стара адреса переадресовуватиме на нову (/v/код).
export const LEGACY_HOSTS = ["vlad-audi-a6.web.app", "vlad-audi-a6.firebaseapp.com"];
export const LEGACY_TOKEN = "legacy";

// AI-розбір нарядів: власний воркер Cloudflare audi-ai (код — workers/audi-ai.js). Він перевіряє вхід
// (Firebase ID token) і запрошення, пускає лише дозволені сайти й передає запит в Anthropic.
// Тіло запиту має починатися з model і max_tokens — воркер перевіряє лише цей початок.
export const AI_URL = "https://audi-ai.wlad-semenyuk97.workers.dev";
export const AI_MODEL = "claude-haiku-5-5";          // швидко й дешево — для друкованих актів
export const AI_MODEL_PRECISE = "claude-sonnet-5-5"; // «Розпізнати точніше»
