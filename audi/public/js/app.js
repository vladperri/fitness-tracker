/* Журнал авто — логіка екранів.
   Дані приходять із fb.js через подію "audi:auth": { user, db, uid, owner, access, link, gdb } (див. fb.js).
   db має той самий вигляд для Firestore і для тестового моку:
   db.collection(name).onSnapshot(next, err) / .doc(id).set(data); db.doc('a/b').set|update|delete|onSnapshot.
   Маршрути — справжні адреси (History API); Firebase Hosting віддає index.html на будь-який шлях. */
(function () {
  'use strict';
  // Довідник «що і де міняти»: пресет A6 C7 (info.js), довідник авто з бази або загальний — див. applyInfo().
  var PRESET = window.AUDI_PRESET;
  var INFO = window.AUDI_GENERIC;
  var ITEMS = INFO.items;

  /* ---------- допоміжне ---------- */
  var TYPE = { to: 'ТО', repair: 'Ремонт', inspect: 'Огляд', other: 'Інше' };
  var ICON_INFO = '<svg aria-hidden="true"><use href="#i-info"/></svg>';
  var ICON_COPY = '<svg aria-hidden="true"><use href="#i-copy"/></svg>';
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(n) { return Math.round(Number(n)).toLocaleString('uk-UA'); }
  // гроші: копійки показуємо, лише коли вони є (2 122,50 грн, але 3 000 грн)
  function money(n) { var v = Number(n); return v.toLocaleString('uk-UA', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 }) + ' грн'; }
  function isNum(n) { return typeof n === 'number' && isFinite(n); }
  function fd(iso) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? m[3] + '.' + m[2] + '.' + m[1] : ''; }
  function parseD(iso) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; }
  function isoOf(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function addMonths(d, mo) { return new Date(d.getFullYear(), d.getMonth() + mo, d.getDate()); }
  function monthYear(d) { return String(d.getMonth() + 1).padStart(2, '0') + '.' + d.getFullYear(); }
  function today0() { var t = new Date(); t.setHours(0, 0, 0, 0); return t; }
  function setText(id, t) { var el = $(id); if (el) el.textContent = t; }
  function types(r) { return Array.isArray(r.types) ? r.types : (r.type ? [r.type] : ['other']); }
  function svc(r) { return Array.isArray(r.svc) ? r.svc : []; }
  function lower1(s) { return s ? s.charAt(0).toLowerCase() + s.slice(1) : s; }
  function km(n) { return num(n) + ' км'; }
  function field(f, name) { return f.elements.namedItem(name); }
  function numOrNull(v) { if (v === '' || v == null) return null; var n = Number(String(v).replace(',', '.')); return isFinite(n) ? n : null; }
  function newId(p) { return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function plural(n, one, few, many) {
    var a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b === 1) return one;
    if (b >= 2 && b <= 4) return few;
    return many;
  }
  function failMsg(e) {
    var c = e && e.code ? String(e.code) : '';
    if (c.indexOf('permission-denied') >= 0) return 'Немає доступу до бази. Перевірте правила Firestore.';
    if (c.indexOf('resource-exhausted') >= 0 || c === 'quota_exceeded') return 'Вичерпано ліміт бази на сьогодні.';
    return 'Не вдалося зберегти. Спробуйте ще раз.';
  }
  function status(id, text, err) { var st = $(id); st.textContent = text; st.className = 'status' + (err ? ' err' : ''); }

  /* ---------- стан ---------- */
  var S = { mode: 'loading', user: null, db: null, gdb: null, uid: null, access: null, link: null, records: null, reminders: null, settings: { oilIntervalKm: 8000, oilIntervalMonths: 12 }, car: null, carLoaded: false, catalog: null, invites: null, filter: 'all', unsubs: [], preset: null, view: 'home', navs: 0 };

  function sorted() {
    return (S.records || []).slice().sort(function (a, b) {
      return String(b.date || '').localeCompare(String(a.date || '')) || ((b.km || 0) - (a.km || 0));
    });
  }
  // поточний пробіг: найбільший у записах або вказаний у даних авто
  function maxKm() {
    var m = null;
    (S.records || []).forEach(function (r) { if (isNum(r.km) && (m === null || r.km > m)) m = r.km; });
    if (S.car && isNum(S.car.km) && (m === null || S.car.km > m)) m = S.car.km;
    return m;
  }
  function lastOf(code) { var list = sorted(); for (var i = 0; i < list.length; i++) if (svc(list[i]).indexOf(code) >= 0) return list[i]; return null; }
  function lastText(r) { return r ? fd(r.date) + (isNum(r.km) ? ' · ' + km(r.km) : '') : 'немає запису'; }
  function recById(id) { return (S.records || []).filter(function (r) { return r.id === id; })[0] || null; }
  function remById(id) { return (S.reminders || []).filter(function (r) { return r.id === id; })[0] || null; }
  // 'in' — власник, може редагувати; 'view' — чужий журнал лише для перегляду;
  // 'out' — не увійшли (або посилання недійсне); 'noaccess' — увійшли без запрошення
  function signedIn() { return S.mode === 'in'; }
  function hasData() { return S.mode === 'in' || S.mode === 'view'; }
  function viewer() { return S.mode === 'view'; }
  function locked() { return S.mode === 'out' || S.mode === 'noaccess'; }

  /* ---------- авто й довідник ---------- */
  // Авто журналу: дані з бази (car/main). Власний журнал адміністратора без запису в базі — пресет A6 C7
  // (запис із preset з'являється сам, щойно адміністратор відкриє журнал, — див. car/main у onAuth).
  function carData() {
    if (S.car) return S.car.preset === PRESET.preset ? Object.assign({}, PRESET, S.car) : S.car;
    return S.mode === 'in' && (S.access === 'admin' || S.access === 'owner') ? PRESET : null;
  }
  function isPreset() { var c = carData(); return !!c && c.preset === PRESET.preset; }
  function carName(c) { return [c.make, c.model].filter(Boolean).join(' '); }
  function carTitle() { var c = carData(); return c ? (c.title || carName(c) || 'Моє авто') : 'Журнал авто'; }
  function carLine(c) { return c.line || [carName(c), c.engine, c.color].filter(Boolean).join(' · '); }
  function carDesc() {
    var c = carData();
    return c ? (c.desc || [carName(c), c.engine, c.year ? '(' + c.year + ')' : ''].filter(Boolean).join(' ')) : 'невідоме авто';
  }
  function ivLabel(iv) {
    var mo = iv.mo ? (iv.mo % 12 ? iv.mo + ' міс.' : (iv.mo === 12 ? 'щороку' : 'кожні ' + iv.mo / 12 + ' ' + plural(iv.mo / 12, 'рік', 'роки', 'років'))) : '';
    return [iv.km ? km(iv.km) : '', mo].filter(Boolean).join(' або ');
  }
  // Довідник з бази (його складає AI під час онбордингу): беремо лише відомі поля,
  // мастило в двигуні завжди є й рахується за інтервалом із налаштувань.
  var normMemo = { src: null, out: null };
  function normInfo(cat) {
    if (normMemo.src === cat) return normMemo.out;
    var G = window.AUDI_GENERIC, items = {};
    Object.keys(cat.items || {}).forEach(function (k) {
      var it = cat.items[k];
      if (!/^[a-z0-9_]{1,40}$/.test(k) || !it || typeof it.title !== 'string' || !it.title.trim()) return;
      var iv = null;
      if (it.iv && it.iv.oil) iv = { oil: true, label: it.iv.label || 'ваш інтервал із налаштувань' };
      else if (it.iv && (isNum(it.iv.km) || isNum(it.iv.mo))) {
        iv = { km: isNum(it.iv.km) ? it.iv.km : null, mo: isNum(it.iv.mo) ? it.iv.mo : null, src: String(it.iv.src || 'рекомендація') };
        iv.label = it.iv.label ? String(it.iv.label) : ivLabel(iv);
      }
      items[k] = {
        iv: iv, title: it.title, sub: String(it.sub || ''), short: String(it.short || ''), where: String(it.where || ''),
        buy: (Array.isArray(it.buy) ? it.buy : []).filter(function (b) { return b && b.name; }).map(function (b) { return { name: String(b.name), qty: String(b.qty || ''), code: String(b.code || '') }; }),
        fact: it.fact && it.fact.k ? { k: String(it.fact.k), v: String(it.fact.v || '') } : null,
        note: String(it.note || ''), more: '', noLog: !!it.noLog
      };
    });
    if (!items.engine_oil) items.engine_oil = G.items.engine_oil;
    if (!items.engine_oil.iv || !items.engine_oil.iv.oil) items.engine_oil.iv = { oil: true, label: 'ваш інтервал із налаштувань' };
    var only = function (a) { return (Array.isArray(a) ? a : []).filter(function (k, i, x) { return items[k] && x.indexOf(k) === i; }); };
    var tracked = only(cat.tracked);
    if (tracked.indexOf('engine_oil') < 0) tracked.unshift('engine_oil');
    var planned = only(cat.planned).filter(function (k) { return k !== 'engine_oil'; });
    if (!planned.length) planned = Object.keys(items).filter(function (k) { return k !== 'engine_oil'; });
    var out = { items: items, tracked: tracked, planned: planned, basis: String(cat.basis || 'Довідник склав AI за VIN і документами. Перед покупкою звірте номери деталей за VIN.') };
    normMemo = { src: cat, out: out };
    return out;
  }
  function pickInfo() {
    if (isPreset()) return window.AUDI_INFO;
    return S.catalog && S.catalog.items ? normInfo(S.catalog) : window.AUDI_GENERIC;
  }
  function applyInfo() {
    document.body.classList.toggle('preset', isPreset());
    var next = pickInfo();
    if (next === INFO) return;
    INFO = next; ITEMS = INFO.items;
    buildChecks();
  }

  /* ---------- регламент ---------- */
  function intervalOf(k) {
    var iv = ITEMS[k].iv;
    if (!iv) return null;
    if (iv.oil) return { km: Number(S.settings.oilIntervalKm) || 8000, mo: Number(S.settings.oilIntervalMonths) || 12, src: 'ваш інтервал', label: km(Number(S.settings.oilIntervalKm) || 8000) + ' або ' + (Number(S.settings.oilIntervalMonths) || 12) + ' міс.' };
    return iv;
  }
  // Стан однієї планової заміни: коли була, коли наступна, скільки лишилося.
  function planOf(k) {
    var iv = intervalOf(k), cur = maxKm();
    var p = { k: k, iv: iv, last: lastOf(k), state: 'ok', rank: 3, left: Infinity, text: '' };
    if (!iv) { p.state = 'none'; p.rank = 4; p.text = 'За станом, без фіксованого інтервалу'; return p; }
    if (!p.last) { p.state = 'unknown'; p.rank = 1; p.text = 'Немає запису — варто замінити й записати'; return p; }
    var r = p.last, d = parseD(r.date), t = today0();
    p.nextKm = iv.km && isNum(r.km) ? r.km + iv.km : null;
    p.leftKm = p.nextKm !== null && cur !== null ? p.nextKm - cur : null;
    p.nextD = iv.mo && d ? addMonths(d, iv.mo) : null;
    p.leftDays = p.nextD ? Math.round((p.nextD - t) / 86400000) : null;
    var fracs = [];
    if (p.leftKm !== null) fracs.push(p.leftKm / iv.km);
    if (p.leftDays !== null) fracs.push(p.leftDays / (iv.mo * 30.4));
    p.left = fracs.length ? Math.min.apply(null, fracs) : Infinity;
    var late = (p.leftKm !== null && p.leftKm < 0) || (p.leftDays !== null && p.leftDays < 0);
    var soon = !late && ((p.leftKm !== null && p.leftKm <= 1000) || (p.leftDays !== null && p.leftDays <= 30));
    if (late) {
      p.state = 'late'; p.rank = 0;
      var bits = [];
      if (p.leftKm !== null && p.leftKm < 0) bits.push('на ' + km(-p.leftKm));
      if (p.leftDays !== null && p.leftDays < 0) bits.push('з ' + fd(isoOf(p.nextD)));
      p.text = 'Прострочено ' + bits.join(' і ');
    } else {
      p.state = soon ? 'soon' : 'ok'; p.rank = soon ? 2 : 3;
      var parts = [];
      if (p.leftKm !== null) parts.push('через ' + km(p.leftKm));
      if (p.nextD) parts.push((parts.length ? 'або до ' : 'до ') + monthYear(p.nextD));
      p.text = parts.length ? parts.join(' ').replace(/^ч/, 'Ч').replace(/^д/, 'Д') : 'Інтервал не розраховано';
    }
    return p;
  }
  function plans(keys) {
    return keys.map(planOf).sort(function (a, b) { return a.rank - b.rank || a.left - b.left; });
  }
  function planRow(p, meta) {
    var it = ITEMS[p.k];
    return '<li class="yrow ' + p.state + '"><span class="ydot" aria-hidden="true"></span><span class="ytext"><span class="ytitle">' + esc(it.title) + '</span><span class="ystatus">' + esc(p.text) + '</span>' +
      (meta ? '<span class="ymeta">' + esc(meta) + '</span>' : '') + '</span>' +
      '<button class="icon-btn" type="button" data-info="' + p.k + '" aria-label="Що купити: ' + esc(lower1(it.title)) + '">' + ICON_INFO + '</button></li>';
  }
  function metaOf(p) {
    if (!p.iv) return 'Інтервал: за станом';
    return 'Інтервал: ' + p.iv.label + (p.iv.src && p.iv.src !== 'ваш інтервал' ? ' · ' + p.iv.src : '');
  }

  function oilInfo() {
    var last = lastOf('engine_oil');
    if (!last) return null;
    var iv = intervalOf('engine_oil'), cur = maxKm();
    var nextKm = isNum(last.km) ? last.km + iv.km : null;
    var d = parseD(last.date), nextD = d ? addMonths(d, iv.mo) : null;
    var left = (nextKm !== null && cur !== null) ? nextKm - cur : null;
    var pct = left !== null ? Math.min(100, Math.max(0, (iv.km - left) / iv.km * 100)) : 0;
    var daysLeft = nextD ? Math.round((nextD - new Date()) / 86400000) : null;
    return { last: last, iv: iv.km, mo: iv.mo, nextKm: nextKm, nextD: nextD, left: left, pct: pct, daysLeft: daysLeft };
  }
  function oilLate(o) { return !!o && ((o.left !== null && o.left < 0) || (o.daysLeft !== null && o.daysLeft < 0)); }

  function remSorted() {
    return (S.reminders || []).slice().sort(function (a, b) {
      if (!!a.done !== !!b.done) return a.done ? 1 : -1;
      return (a.date || '9999').localeCompare(b.date || '9999') || ((a.km || 9e9) - (b.km || 9e9));
    });
  }
  function remState(r) {
    if (r.done) return '';
    var cur = maxKm(), d = parseD(r.date), t = today0();
    if ((d && d < t) || (isNum(r.km) && cur !== null && cur >= r.km)) return 'late';
    return '';
  }
  // позначка лише для простроченого: дата поруч і так показує, що нагадування близько
  function stateTag(r) { return remState(r) === 'late' ? '<span class="rtag late">Час!</span>' : ''; }

  /* ---------- маршрути ---------- */
  var PATHS = { '/': 'home', '/records': 'records', '/planned-to': 'planned', '/car': 'car', '/catalog': 'catalog', '/profile': 'profile', '/create-fix': 'fix', '/create-reminder': 'remind', '/add': 'add', '/setup': 'setup' };
  var PATH_OF = {}; Object.keys(PATHS).forEach(function (p) { PATH_OF[PATHS[p]] = p; });
  var TAB_OF = { home: 'home', planned: 'home', remind: 'home', records: 'records', fix: 'records', car: 'car', catalog: 'catalog', profile: 'profile', add: 'records', setup: 'car' };
  var TITLE_OF = { records: 'Записи', planned: 'Планові ТО', car: 'Авто', catalog: 'Каталог', profile: 'Профіль', fix: 'Запис', remind: 'Нагадування', add: 'Додати в журнал', setup: 'Дані авто' };
  var FAB_VIEWS = { home: 1, records: 1, planned: 1 };
  var LEGACY = { home: '/', records: '/records', reminders: '/', car: '/car', catalog: '/catalog', where: '/planned-to', 'h-year-box': '/planned-to' };

  function viewOfPath() { var p = location.pathname.replace(/\/index\.html$/, '/').replace(/(.)\/+$/, '$1'); return PATHS[p] || 'home'; }
  function viewOfEl(el) { var host = el && el.closest('[data-view]'); return host ? host.getAttribute('data-view') : null; }
  function nav(url, replace) {
    S.navs++;
    if (replace) history.replaceState(null, '', url); else history.pushState(null, '', url);
    route();
  }
  function goBack(fallback) {
    if (S.navs > 0) history.back(); else nav(fallback, true);
  }
  function route() {
    // старі адреси з # (#records, #s-oil…) переводимо на нові шляхи
    var h = location.hash.slice(1);
    if (h && (location.pathname === '/' || /index\.html$/.test(location.pathname))) {
      if (LEGACY[h]) { history.replaceState(null, '', LEGACY[h]); h = ''; }
      else { var el0 = document.getElementById(h), v0 = viewOfEl(el0); if (v0 && v0 !== 'home') history.replaceState(null, '', PATH_OF[v0] + '#' + h); }
    }
    var v = viewOfPath();
    S.view = v;
    document.querySelectorAll('main [data-view]').forEach(function (s) { s.hidden = s.getAttribute('data-view') !== v; });
    document.querySelectorAll('[data-tab]').forEach(function (a) {
      var on = a.getAttribute('data-tab') === TAB_OF[v];
      a.classList.toggle('on', on);
      if (a.getAttribute('data-tab') === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    setTitle();
    closeFab();
    if (guardView()) return;
    if (v === 'setup') enterSetup();
    if (v === 'fix') enterFix();
    if (v === 'remind') enterRemind();
    if (v === 'profile') loadVersion();
    if (v === 'add') enterAdd();
    applyUpdate();  // пішли з форми — можна оновитись
    renderFab();
    var hash = location.hash.slice(1), target = hash ? document.getElementById(hash) : null;
    requestAnimationFrame(function () {
      if (target && !target.closest('[hidden]')) target.scrollIntoView();
      else window.scrollTo(0, 0);
      if (v === 'fix' || v === 'remind') { var f = v === 'fix' ? $('rec-form') : $('rem-form'), first = field(f, 'title'); if (first && !first.value) first.focus({ preventScroll: true }); }
    });
  }
  window.addEventListener('popstate', route);

  // фото авто: файл сайту (пресет), фото з бази ('fs:car:версія') або порожній силует
  function carPhotoUrl(c) {
    var want = c && c.photo ? String(c.photo) : '';
    if (!want) return Promise.resolve(null);
    if (want.indexOf('fs:') === 0) return photoUrl(want.split(':')[1], want).then(function (p) { return p ? p.url : null; });
    return Promise.resolve(want);
  }
  function heroPhoto(c) {
    var ph = $('car-photo'), want = c && c.photo ? String(c.photo) : '';
    if (ph.getAttribute('data-src') === want) return;
    ph.setAttribute('data-src', want);
    var show = function (u) {
      if (ph.getAttribute('data-src') !== want) return;
      if (ph.getAttribute('src') !== (u || '/img/car-blank.svg')) ph.setAttribute('src', u || '/img/car-blank.svg');
      ph.alt = u ? (c.photoAlt || 'Фото: ' + carName(c)) : '';
      ph.classList.toggle('blank', !u);
    };
    if (want.indexOf('fs:') === 0) show(null);
    carPhotoUrl(c).then(show);
  }
  function setTitle() { document.title = S.view === 'home' ? carTitle() : TITLE_OF[S.view] + ' · ' + carTitle(); }

  /* ---------- головна ---------- */
  function renderHero() {
    var titleText, sub = '';
    var o = S.records ? oilInfo() : null;
    var open = (S.reminders || []).filter(function (r) { return !r.done; });
    var c = carData();
    setText('hero-line', c ? carLine(c) : 'Журнал обслуговування авто');
    heroPhoto(c);
    setTitle();
    if (S.mode === 'loading') titleText = 'Завантажуємо журнал…';
    else if (S.mode === 'noaccess') { titleText = 'Доступ за запрошенням'; sub = 'Ви увійшли як ' + ((S.user && S.user.email) || 'користувач Google') + '. Попросіть власника застосунку надіслати запрошення на цю пошту, а потім оновіть сторінку.'; }
    else if (S.mode === 'out' && S.link && S.link.missing) { titleText = 'Посилання не працює'; sub = 'Власник вимкнув або замінив його. Попросіть нове посилання.'; }
    else if (S.mode === 'out') { titleText = 'Увійдіть, щоб відкрити журнал'; sub = 'Журнал авто — за запрошенням. Записи й нагадування зберігаються у вашому обліковому записі Google.'; }
    else if (!S.records) titleText = 'Завантажуємо журнал…';
    else if (!S.records.length) { titleText = viewer() ? 'Журнал ще порожній' : 'Почніть журнал'; sub = viewer() ? '' : 'Натисніть «+», щоб додати перший запис або нагадування.'; }
    else if (oilLate(o)) titleText = 'Час міняти мастило в двигуні';
    else if (open.some(function (r) { return remState(r) === 'late'; })) titleText = 'Є прострочене нагадування';
    else titleText = 'Готова до дороги';
    setText('hero-title', titleText);
    $('hero-sub').hidden = !sub; setText('hero-sub', sub);
    document.querySelectorAll('.hero-signin').forEach(function (b) { b.hidden = S.mode !== 'out' || !!S.link; });
    document.querySelectorAll('.hero-signout').forEach(function (b) { b.hidden = S.mode !== 'noaccess'; });

    var have = hasData() && S.records;
    if (have && o && o.left !== null) { setText('st-oil', num(Math.abs(o.left))); setText('st-oil-unit', 'км'); setText('st-oil-sub', o.left >= 0 ? 'до заміни мастила в двигуні' : 'заміна мастила прострочена'); }
    else if (have && o && o.daysLeft !== null) { setText('st-oil', String(Math.abs(o.daysLeft))); setText('st-oil-unit', 'дн.'); setText('st-oil-sub', o.daysLeft >= 0 ? 'до заміни мастила в двигуні' : 'заміна мастила прострочена'); }
    else { setText('st-oil', '—'); setText('st-oil-unit', ''); setText('st-oil-sub', have ? 'заміни мастила ще немає в журналі' : 'до заміни мастила в двигуні'); }
    var lk = have ? sorted().filter(function (r) { return isNum(r.km); })[0] : null;
    setText('st-km', lk ? num(lk.km) : '—'); setText('st-km-unit', lk ? 'км' : '');
    setText('st-km-sub', lk ? 'пробіг на записі ' + fd(lk.date).slice(0, 5) : 'пробіг');
  }
  function hint(text) { return '<li class="mrow empty-row"><span class="t">' + esc(text) + '</span></li>'; }
  function renderHome() {
    var box = $('h-rem-box'), next = $('h-next'), hl = $('h-last');
    renderEntry();
    if (!hasData() || !S.records) {
      box.hidden = true;
      var msg = S.mode === 'out' ? 'Увійдіть, щоб бачити дані журналу.' : S.mode === 'noaccess' ? 'Журнал відкривається за запрошенням.' : 'Завантажуємо…';
      next.innerHTML = '<ul class="plain">' + hint(msg) + '</ul>'; hl.innerHTML = hint(msg);
      return;
    }
    var open = remSorted().filter(function (r) { return !r.done; });
    box.hidden = !open.length;
    $('h-rem').innerHTML = open.map(function (r) {
      var inner = '<span class="d">' + esc(r.date ? fd(r.date).slice(0, 5) : '—') + '</span><span class="t">' + esc(r.title) + stateTag(r) + '</span><span class="v">' + (isNum(r.km) ? esc(km(r.km)) : '') + '</span>';
      return signedIn() ? '<li><a class="mlink" href="/create-reminder?id=' + encodeURIComponent(r.id) + '" aria-label="Змінити нагадування: ' + esc(r.title) + '">' + inner + '</a></li>' : '<li class="mrow">' + inner + '</li>';
    }).join('');
    // одне наступне планове ТО; мастило в двигуні вже показано в цифрах героя
    var p = plans(INFO.planned.filter(function (k) { return k !== 'oil_filter' && ITEMS[k].iv; }))[0];
    next.innerHTML = p ? '<ul class="plain next-one">' + planRow(p, ITEMS[p.k].short) + '</ul>' : '<ul class="plain">' + hint('Планових замін немає.') + '</ul>';
    var last = sorted().slice(0, 3);
    hl.innerHTML = last.length ? last.map(function (r) {
      return '<li class="mrow"><span class="d">' + esc(fd(r.date).slice(0, 5)) + '</span><span class="t">' + esc(r.title) + '</span><span class="v">' + (isNum(r.km) ? esc(km(r.km)) : '<span aria-label="без пробігу">—</span>') + '</span></li>';
    }).join('') : hint('Записів ще немає.');
  }

  function renderEntry() {
    var box = $('owner-entry'), btn = $('oe-btn');
    if (!viewer()) { box.hidden = true; return; }
    if (S.link) {
      setText('oe-text', 'Журнал відкрито за посиланням, лише для перегляду.');
      btn.hidden = !S.user || S.access === 'none'; btn.textContent = 'Відкрити свій журнал'; btn.setAttribute('data-act', 'leave');
      box.hidden = false;
    } else {
      setText('oe-text', 'Журнал відкритий лише для перегляду.');
      btn.hidden = false; btn.textContent = 'Увійти як власник'; btn.setAttribute('data-act', 'signin');
      box.hidden = !!S.user;
    }
  }

  /* ---------- записи ---------- */
  function itemRow(it) {
    if (typeof it === 'string') return '<li class="item"><span class="item-text"><span class="item-name">' + esc(it) + '</span></span></li>';
    var meta = [];
    if (it.s) meta.push(it.s);
    var price = isNum(it.p) ? money(it.p) : (it.pt || '');
    if (price) meta.push(price);
    var code = it.c ? '<button class="code" type="button" data-code="' + esc(it.c) + '" aria-label="Скопіювати номер ' + esc(it.c) + '">' + esc(it.c) + ICON_COPY + '</button>' : '';
    return '<li class="item"><span class="item-text"><span class="item-name">' + esc(it.n) + '</span>' + (meta.length ? '<span class="item-meta">' + esc(meta.join(' · ')) + '</span>' : '') + '</span>' + code + '</li>';
  }
  function renderRecords() {
    var box = $('rec-list');
    if (S.mode === 'noaccess') { setText('rec-count', 'Журнал відкривається за запрошенням.'); box.innerHTML = ''; return; }
    if (S.mode === 'out') { setText('rec-count', 'Увійдіть, щоб бачити й додавати записи.'); box.innerHTML = S.link ? '' : '<p class="empty">Журнал зберігається у вашому обліковому записі. <button class="btn btn-primary" type="button" data-signin>Увійти через Google</button></p>'; return; }
    if (!S.records) return;
    var list = sorted();
    setText('rec-count', list.length + ' ' + plural(list.length, 'запис', 'записи', 'записів') + ', нові зверху.');
    if (S.filter !== 'all') list = list.filter(function (r) { return types(r).indexOf(S.filter) >= 0; });
    if (!list.length) { box.innerHTML = '<p class="empty">' + (S.filter === 'all' ? (viewer() ? 'Записів ще немає.' : 'Записів ще немає. Натисніть «+», щоб додати.') : 'Записів такого типу немає.') + '</p>'; return; }
    box.innerHTML = list.map(function (r) { return recCard(r, { preview: !signedIn() }); }).join('');
  }
  // «Разом» у кожному записі з рядками: сума з документа, а якщо її немає — сума рядків.
  // Рядки без суми (лише «8 200 грн/л» чи без ціни) не вгадуємо: пишемо, скільки їх.
  function totalRow(r) {
    var its = Array.isArray(r.items) ? r.items : [];
    if (isNum(r.total)) return '<li class="item-total"><span>Разом</span><span>' + esc(money(r.total)) + '</span></li>';
    if (!its.length) return '';
    var sum = 0, priced = 0;
    its.forEach(function (it) { if (it && typeof it === 'object' && isNum(it.p)) { sum += it.p; priced++; } });
    var miss = its.length - priced;
    if (!priced) return '<li class="item-total"><span>Разом</span><span class="item-total-na">сума не вказана</span></li>';
    var label = miss ? 'Разом<span class="item-total-note">' + miss + ' ' + plural(miss, 'рядок', 'рядки', 'рядків') + ' без суми</span>' : 'Разом';
    return '<li class="item-total"><span>' + label + '</span><span>' + (miss ? 'від ' : '') + esc(money(sum)) + '</span></li>';
  }
  // o.badge — мітка в перегляді посилання («Новий» / «Оновить наявний»); o.preview — без кнопок
  function recCard(r, o) {
    o = o || {};
    var tags = types(r).map(function (t) { return '<span class="tag ' + esc(t) + '">' + esc(TYPE[t] || t) + '</span>'; }).join('');
    if (o.badge) tags += '<span class="tag badge">' + esc(o.badge) + '</span>';
    var rows = (Array.isArray(r.items) ? r.items : []).map(itemRow).join('');
    rows += totalRow(r);
    return '<article class="rec">' +
      '<div class="rec-headline"><div class="rec-meta"><span class="rec-date">' + esc(fd(r.date)) + '</span><span class="rec-km">' + (isNum(r.km) ? esc(km(r.km)) : 'пробіг не записано') + '</span><span class="tags">' + tags + '</span></div>' +
      '<h3 class="rec-title">' + esc(r.title) + '</h3></div>' +
      (r.warn ? '<p class="warnline">' + esc(r.warn) + '</p>' : '') +
      (rows ? '<ul class="items">' + rows + '</ul>' : '') +
      (r.note ? '<p class="rec-note">' + esc(r.note) + '</p>' : '') +
      (!o.noPhotos && photosOf(r).length ? '<button class="btn btn-ghost rec-ph" type="button" data-photos="' + esc(r.id) + '">Фото документів · ' + photosOf(r).length + '</button>' : '') +
      (o.preview ? '' : '<div class="rec-actions"><a class="btn btn-ghost" href="/create-fix?id=' + encodeURIComponent(r.id) + '">Редагувати</a><button class="btn btn-ghost btn-danger" type="button" data-del="records/' + esc(r.id) + '">Видалити</button></div>') +
      '</article>';
  }

  /* ---------- фото документів ----------
     Сховища файлів без плану Blaze немає, тож фото лежать у самій базі: audi/{uid}/photos/{id} —
     одне стиснене фото на документ (ліміт документа 1 МБ). У записі — лише список id (photos).
     Читаємо фото тільки тоді, коли їх відкривають. */
  var PHOTO_MAX = 700000; // байтів на фото, із запасом до ліміту документа
  var PHOTOS_PER_REC = 6;
  function b64Bytes(b64) { return Math.floor(String(b64 || '').length * 3 / 4); }
  // фото → JPEG до 1600 px по довшій стороні; якщо завелике — нижча якість, потім менший розмір.
  // Текст акта лишається читабельним, і фото вміщується в документ бази.
  function readPhoto(file) {
    return new Promise(function (res, rej) {
      if (file.type === 'application/pdf') {
        var fr = new FileReader();
        fr.onload = function () { res({ type: 'application/pdf', data: String(fr.result).split(',')[1], name: file.name || 'document.pdf', url: '' }); };
        fr.onerror = function () { rej(new Error('read')); };
        fr.readAsDataURL(file); return;
      }
      var src = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var side = 1600, q = 0.82, du = '', w = 1, h = 1;
        for (var i = 0; i < 8; i++) {
          var k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
          w = Math.max(1, Math.round(img.naturalWidth * k)); h = Math.max(1, Math.round(img.naturalHeight * k));
          var c = document.createElement('canvas'); c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          du = c.toDataURL('image/jpeg', q);
          if (b64Bytes(du.split(',')[1]) <= PHOTO_MAX) break;
          if (q > 0.6) q -= 0.1; else side = Math.round(side * 0.8);
        }
        URL.revokeObjectURL(src);
        res({ type: 'image/jpeg', data: du.split(',')[1], name: file.name || 'photo.jpg', url: du, w: w, h: h });
      };
      img.onerror = function () { URL.revokeObjectURL(src); rej(new Error('image')); };
      img.src = src;
    });
  }
  // зберегти нові фото запису; PDF, більший за ліміт, пропускаємо
  function savePhotos(files, recId) {
    var ids = [], skipped = 0;
    return (files || []).reduce(function (p, f) {
      return p.then(function () {
        if (b64Bytes(f.data) > PHOTO_MAX) { skipped++; return; }
        var id = newId('p');
        return S.db.putPhoto(id, { rec: recId, kind: 'doc', mime: f.type, name: String(f.name || '').slice(0, 120), w: f.w || null, h: f.h || null, createdAt: new Date().toISOString() }, f.data)
          .then(function () { ids.push(id); });
      });
    }, Promise.resolve()).then(function () { return { ids: ids, skipped: skipped }; });
  }
  function dropPhotos(ids) { (ids || []).forEach(function (id) { if (S.db) S.db.doc('photos/' + id).delete().then(null, function () { /* приберемо наступного разу */ }); }); }
  function skippedText(n) { return n ? ' ' + n + ' PDF ' + plural(n, 'завеликий', 'завеликі', 'завеликі') + ' (понад 700 КБ) — не ' + plural(n, 'додано', 'додано', 'додано') + ' до запису.' : ''; }
  // фото з бази → blob-адреса; кеш за ключем (для фото авто ключ містить версію)
  var PH_CACHE = {};
  function photoUrl(id, key) {
    key = key || id;
    if (!PH_CACHE[key]) {
      PH_CACHE[key] = (S.db && S.db.getPhoto ? S.db.getPhoto(id) : Promise.resolve(null)).then(function (p) {
        if (!p || !p.b64) return null;
        var bin = atob(p.b64), arr = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return { url: URL.createObjectURL(new Blob([arr], { type: p.mime })), mime: p.mime };
      }).then(null, function () { delete PH_CACHE[key]; return null; });
    }
    return PH_CACHE[key];
  }
  function photosOf(r) { return Array.isArray(r && r.photos) ? r.photos.filter(function (x) { return typeof x === 'string' && x; }) : []; }

  // вікно з фото документів запису
  var phDlg = $('ph'), phOpener = null;
  function openPhotos(recId, opener) {
    var r = recById(recId), ids = photosOf(r);
    if (!r || !ids.length) return;
    phOpener = opener || null;
    setText('ph-title', r.title || 'Запис');
    setText('ph-sub', [fd(r.date), isNum(r.km) ? km(r.km) : ''].filter(Boolean).join(' · '));
    var list = $('ph-list');
    list.innerHTML = ids.map(function (id, i) { return '<figure class="ph-item" data-ph="' + esc(id) + '"><span class="ph-wait">Фото ' + (i + 1) + ': завантажуємо…</span></figure>'; }).join('');
    ids.forEach(function (id, i) {
      photoUrl(id).then(function (p) {
        var fig = list.querySelector('[data-ph="' + id + '"]');
        if (!fig) return;
        if (!p) { fig.innerHTML = '<span class="ph-wait">Фото ' + (i + 1) + ' не знайдено.</span>'; return; }
        fig.innerHTML = p.mime === 'application/pdf'
          ? '<a class="btn btn-ghost" href="' + p.url + '" target="_blank" rel="noopener">Відкрити PDF ' + (i + 1) + '</a>'
          : '<a href="' + p.url + '" target="_blank" rel="noopener" aria-label="Відкрити фото ' + (i + 1) + ' повністю"><img src="' + p.url + '" alt="Фото документа ' + (i + 1) + '"></a>';
      });
    });
    if (typeof phDlg.showModal === 'function') { if (!phDlg.open) phDlg.showModal(); } else phDlg.setAttribute('open', '');
    $('ph-close').focus();
  }
  function closePhotos() { if (typeof phDlg.close === 'function' && phDlg.open) phDlg.close(); else phDlg.removeAttribute('open'); }
  phDlg.addEventListener('close', function () { if (phOpener && phOpener.isConnected) phOpener.focus(); phOpener = null; });
  phDlg.addEventListener('click', function (e) { if (e.target === phDlg) closePhotos(); });
  $('ph-close').addEventListener('click', closePhotos);

  // фото у формі запису: наявні (keep) і нові (add); прибрані видаляємо після збереження
  var FPH = { keep: [], add: [] };
  function renderFixPhotos() {
    var n = FPH.keep.length + FPH.add.length;
    $('fph-thumbs').innerHTML = FPH.keep.map(function (id, i) {
      return '<figure class="ai-thumb" data-fph-img="' + esc(id) + '">Фото<button type="button" data-fph-rm="keep:' + i + '" aria-label="Прибрати фото ' + (i + 1) + '"><span aria-hidden="true">×</span></button></figure>';
    }).join('') + FPH.add.map(function (f, i) {
      return '<figure class="ai-thumb">' + (f.url ? '<img src="' + f.url + '" alt="Нове фото ' + (i + 1) + '">' : 'PDF') +
        '<button type="button" data-fph-rm="add:' + i + '" aria-label="Прибрати нове фото ' + (i + 1) + '"><span aria-hidden="true">×</span></button></figure>';
    }).join('');
    FPH.keep.forEach(function (id) {
      photoUrl(id).then(function (p) {
        var fig = $('fph-thumbs').querySelector('[data-fph-img="' + id + '"]');
        if (!fig || !p || fig.querySelector('img')) return;
        if (p.mime !== 'application/pdf') fig.insertAdjacentHTML('afterbegin', '<img src="' + p.url + '" alt="">');
        else fig.firstChild.textContent = 'PDF';
      });
    });
    $('fph-add').hidden = n >= PHOTOS_PER_REC;
  }
  $('fph-thumbs').addEventListener('click', function (e) {
    var b = e.target.closest('[data-fph-rm]'); if (!b) return;
    var p = b.getAttribute('data-fph-rm').split(':');
    FPH[p[0]].splice(Number(p[1]), 1); renderFixPhotos();
  });
  $('fph-file').addEventListener('change', function () {
    var list = Array.prototype.slice.call(this.files || []), input = this;
    var room = PHOTOS_PER_REC - FPH.keep.length - FPH.add.length;
    if (list.length > room) status('rec-status', 'До запису можна додати до ' + PHOTOS_PER_REC + ' фото.', true);
    Promise.all(list.slice(0, Math.max(0, room)).map(function (f) { return readPhoto(f).catch(function () { return null; }); })).then(function (arr) {
      var bad = arr.filter(function (x) { return !x; }).length;
      FPH.add = FPH.add.concat(arr.filter(Boolean));
      renderFixPhotos(); input.value = '';
      if (bad) status('rec-status', 'Не вдалося відкрити ' + bad + ' ' + plural(bad, 'файл', 'файли', 'файлів') + '. Спробуйте фото у форматі JPEG.', true);
    });
  });

  /* ---------- планові ТО ---------- */
  function renderOilCard() {
    var o = hasData() && S.records ? oilInfo() : null;
    $('oil-set').hidden = viewer();
    var bar = $('r-oil-bar'), warn = $('r-oil-warn');
    if (!o) {
      setText('r-oil-km', '—'); setText('r-oil-unit', ''); setText('r-oil-from', ''); setText('r-oil-to', '');
      bar.firstElementChild.style.width = '0%'; bar.setAttribute('aria-label', 'Інтервал заміни ще не розраховано');
      setText('r-oil-sub', locked() ? 'Увійдіть, щоб рахувати наступну заміну.' : (S.records ? 'Додайте запис і позначте «Мастило в двигуні».' : ' '));
      warn.hidden = true;
      return;
    }
    if (o.left !== null) { setText('r-oil-km', num(Math.abs(o.left))); setText('r-oil-unit', o.left >= 0 ? 'км залишилось' : 'км прострочено'); }
    else if (o.daysLeft !== null) { setText('r-oil-km', String(Math.abs(o.daysLeft))); setText('r-oil-unit', o.daysLeft >= 0 ? 'дн. залишилось' : 'дн. прострочено'); }
    else { setText('r-oil-km', '—'); setText('r-oil-unit', ''); }
    bar.classList.toggle('late', oilLate(o));
    bar.firstElementChild.style.width = o.pct.toFixed(1) + '%';
    var used = o.left !== null ? o.iv - o.left : null;
    bar.setAttribute('aria-label', used !== null ? 'Пройдено ' + km(Math.max(0, used)) + ' з інтервалу ' + km(o.iv) : 'Пробіг до наступної заміни невідомий');
    setText('r-oil-from', isNum(o.last.km) ? num(o.last.km) + ' · заміна' : '');
    setText('r-oil-to', o.nextKm !== null ? num(o.nextKm) + ' · наступна' : '');
    setText('r-oil-sub', 'Остання заміна ' + fd(o.last.date) + (isNum(o.last.km) ? ' на ' + km(o.last.km) : '') + '. Наступна — на ' + (o.nextKm !== null ? km(o.nextKm) : '—') + (o.nextD ? ' або до ' + fd(isoOf(o.nextD)) : '') + ', що настане раніше.');
    warn.hidden = !o.last.warn; warn.textContent = o.last.warn ? 'Увага: ' + o.last.warn : '';
  }
  function renderPlanned() {
    renderOilCard();
    var f = $('oil-set');
    if (!f.contains(document.activeElement)) {
      field(f, 'km').value = S.settings.oilIntervalKm || 8000;
      field(f, 'months').value = S.settings.oilIntervalMonths || 12;
    }
    var known = hasData() && S.records;
    var cur = known ? maxKm() : null;
    setText('plan-sub', INFO.basis + (cur !== null ? ' Поточний пробіг — ' + km(cur) + '.' : ''));
    $('plan-list').innerHTML = known
      ? plans(INFO.planned).map(function (p) { return planRow(p, metaOf(p)); }).join('')
      : INFO.planned.map(function (k) {
        var it = ITEMS[k], iv = it.iv ? intervalOf(k) : null;
        return planRow({ k: k, state: 'none', text: locked() ? 'Увійдіть, щоб бачити, коли наступна заміна' : 'Завантажуємо…', iv: iv }, metaOf({ iv: iv }));
      }).join('');
  }

  /* ---------- авто ---------- */
  function kvBox(label, value, small) {
    return '<div class="kv"><span class="label-s">' + esc(label) + '</span><b>' + esc(value) + '</b>' + (small ? '<small>' + esc(small) + '</small>' : '') + '</div>';
  }
  function fillVin(wrap, btn, vin) {
    $(wrap).hidden = !vin;
    if (!vin) return;
    var b = $(btn);
    b.setAttribute('data-code', vin); b.setAttribute('aria-label', 'Скопіювати VIN ' + vin);
    b.firstChild.nodeValue = vin;
  }
  function renderCar() {
    var c = carData(), box = $('car-dyn');
    $('car-edit').hidden = !signedIn();
    if (isPreset()) { fillVin('car-vin-wrap', 'car-vin', c.vin || ''); fillVin('cat-vin-wrap', 'cat-vin', c.vin || ''); return; }
    if (!c) {
      box.innerHTML = '<p class="empty">' + (signedIn() ? 'Даних авто ще немає.' : locked() ? 'Увійдіть, щоб бачити дані авто.' : S.mode === 'loading' || S.db ? 'Завантажуємо…' : 'Даних авто немає.') + '</p>';
      return;
    }
    var vin = c.vin ? '<div class="vin-plate"><span class="label-s">VIN</span><button class="code code-lg" type="button" data-code="' + esc(c.vin) + '" aria-label="Скопіювати VIN ' + esc(c.vin) + '">' + esc(c.vin) + ICON_COPY + '</button></div>' : '';
    var rows = [];
    if (carName(c)) rows.push(kvBox('Марка й модель', carName(c), c.year ? 'рік випуску ' + c.year : ''));
    if (c.engine) rows.push(kvBox('Двигун', c.engine));
    if (c.gearbox) rows.push(kvBox('Коробка передач', c.gearbox));
    if (c.color) rows.push(kvBox('Колір', c.color));
    if (isNum(c.km)) rows.push(kvBox('Пробіг', km(c.km), c.kmDate ? 'на ' + fd(c.kmDate) : ''));
    box.innerHTML = vin + (rows.length ? '<div class="kv-grid">' + rows.join('') + '</div>' : '');
  }

  /* каталог для авто без пресету: усе з довідника — що міняти, коли й що купити */
  function renderCatalogGen() {
    if (isPreset()) return;
    var c = carData();
    setText('catg-title', c && carName(c) ? carName(c) + (c.year ? ' · ' + c.year : '') : 'Каталог');
    var own = !!(S.catalog && S.catalog.items);
    setText('catg-sub', own ? INFO.basis : 'Довідник під ваше авто ще не складено. Поки що тут загальні пункти без номерів деталей.');
    var keys = ['engine_oil'].concat(INFO.planned.filter(function (k) { return k !== 'engine_oil'; }));
    Object.keys(ITEMS).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); });
    $('catg-list').innerHTML = keys.map(function (k) {
      var it = ITEMS[k], iv = it.iv ? intervalOf(k) : null;
      var buy = it.buy.map(function (b) {
        return '<li class="buy-row"><span class="item-text"><span class="item-name">' + esc(b.name) + '</span>' + (b.qty ? '<span class="item-meta">' + esc(b.qty) + '</span>' : '') + '</span>' +
          (b.code ? '<button class="code" type="button" data-code="' + esc(b.code) + '" aria-label="Скопіювати номер ' + esc(b.code) + '">' + esc(b.code) + ICON_COPY + '</button>' : '') + '</li>';
      }).join('');
      return '<article class="card cat-item"><div class="card-head"><h3>' + esc(it.title) + '</h3>' +
        '<button class="icon-btn" type="button" data-info="' + k + '" aria-label="Детальніше: ' + esc(lower1(it.title)) + '">' + ICON_INFO + '</button></div>' +
        '<p class="sub">' + esc([it.sub, iv ? 'Інтервал: ' + iv.label : 'Інтервал: за станом'].filter(Boolean).join(' · ')) + '</p>' +
        (it.where ? '<p class="cat-where">' + esc(it.where) + '</p>' : '') +
        (buy ? '<ul class="plain buy-list">' + buy + '</ul>' : '') + '</article>';
    }).join('');
  }

  /* сторінка «Ваше авто»: перші дані нового журналу й зміна даних авто */
  var setupFor = null;
  function enterSetup(refresh) {
    if (!signedIn()) return;
    var c = carData(), f = $('car-form'), key = S.uid + ':' + (S.car ? JSON.stringify(S.car) : 'none');
    var first = S.carLoaded && !c;
    setText('setup-title', first ? 'Ваше авто' : 'Дані авто');
    setText('setup-sub', first ? 'Почнімо з даних авто. Потім їх можна змінити на сторінці «Авто».' : 'Ці дані видно на головній і на сторінці «Авто».');
    $('setup-back').hidden = first;
    if (refresh && setupFor === key) return;
    if (f.contains(document.activeElement) && setupFor && setupFor.split(':')[0] === S.uid) return;
    setupFor = key;
    ['make', 'model', 'year', 'vin', 'engine', 'gearbox', 'color', 'line', 'km'].forEach(function (n) {
      var v = c ? c[n] : '';
      field(f, n).value = v === null || v === undefined ? '' : v;
    });
    CPH = { file: null, drop: false };
    renderCarPhoto();
    status('car-status', '');
  }
  var CPH = { file: null, drop: false };
  function renderCarPhoto() {
    var box = $('cph-thumbs'), c = carData();
    var has = !!CPH.file || (!CPH.drop && !!(c && c.photo));
    $('cph-pick').textContent = has ? 'Замінити фото' : 'Вибрати фото';
    if (!has) { box.innerHTML = ''; return; }
    box.innerHTML = '<figure class="ai-thumb cph-thumb">' + (CPH.file ? '<img src="' + CPH.file.url + '" alt="Нове фото авто">' : '') +
      '<button type="button" id="cph-rm" aria-label="Прибрати фото авто"><span aria-hidden="true">×</span></button></figure>';
    if (!CPH.file) carPhotoUrl(c).then(function (u) { var fig = box.querySelector('.cph-thumb'); if (u && fig && !fig.querySelector('img') && !CPH.file && !CPH.drop) fig.insertAdjacentHTML('afterbegin', '<img src="' + u + '" alt="Фото авто">'); });
  }
  $('cph-thumbs').addEventListener('click', function (e) {
    if (!e.target.closest('#cph-rm')) return;
    if (CPH.file) CPH.file = null; else CPH.drop = true;
    renderCarPhoto();
  });
  $('cph-file').addEventListener('change', function () {
    var file = this.files && this.files[0], input = this;
    if (!file) return;
    readPhoto(file).then(function (x) { CPH.file = x; CPH.drop = false; renderCarPhoto(); input.value = ''; },
      function () { input.value = ''; status('car-status', 'Не вдалося відкрити фото. Спробуйте JPEG.', true); });
  });
  $('car-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var f = ev.target;
    if (!S.db || !signedIn()) { status('car-status', 'Увійдіть, щоб зберегти.', true); return; }
    var val = function (n) { return String(field(f, n).value || '').trim(); };
    var make = val('make'), model = val('model'), vin = val('vin').toUpperCase().replace(/\s+/g, '');
    if (!make || !model) { status('car-status', 'Вкажіть марку й модель.', true); return; }
    if (vin && !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) { status('car-status', 'VIN — це 17 латинських літер і цифр, без I, O та Q.', true); return; }
    var year = numOrNull(val('year')), kmv = numOrNull(val('km'));
    if (year !== null && (year < 1950 || year > new Date().getFullYear() + 1)) { status('car-status', 'Перевірте рік випуску.', true); return; }
    var base = S.car ? Object.assign({}, S.car) : (isPreset() ? { preset: PRESET.preset } : {});
    var body = Object.assign(base, { make: make, model: model, year: year, vin: vin, engine: val('engine'), gearbox: val('gearbox'), color: val('color'), line: val('line') });
    var oldKm = S.car && isNum(S.car.km) ? S.car.km : null;
    body.km = kmv;
    if (kmv !== oldKm) body.kmDate = kmv === null ? null : isoOf(new Date());
    if (!S.car) body.createdAt = new Date().toISOString();
    var first = !carData(), pic = CPH.file;
    if (CPH.drop && !pic) body.photo = null;
    $('car-submit').disabled = true; status('car-status', pic ? 'Зберігаємо фото…' : 'Зберігаємо…');
    (pic ? S.db.putPhoto('car', { kind: 'car', mime: pic.type, w: pic.w || null, h: pic.h || null, createdAt: new Date().toISOString() }, pic.data).then(function () { body.photo = 'fs:car:' + Date.now(); }) : Promise.resolve())
    .then(function () { return S.db.doc('car/main').set(body); }).then(function () {
      if (CPH.drop && !pic) dropPhotos(['car']);
      CPH = { file: null, drop: false };
      $('car-submit').disabled = false; status('car-status', 'Збережено.');
      // знімок бази з новими даними може прийти трохи пізніше — не повертаємо на цю сторінку
      if (!S.car) { S.car = body; S.carLoaded = true; }
      setupFor = null;
      nav(first ? '/' : '/car', true);
    }, function (e) { $('car-submit').disabled = false; status('car-status', failMsg(e), true); });
  });

  /* ---------- профіль ---------- */
  function renderProfile() {
    var u = S.user, av = $('prof-avatar');
    if (S.mode === 'loading') { setText('prof-name', 'Перевіряємо вхід…'); setText('prof-email', ''); }
    else if (!u) { setText('prof-name', 'Ви не увійшли'); setText('prof-email', viewer() ? 'Журнал відкритий лише для перегляду. Редагувати може власник.' : 'Журнал авто відкривається за запрошенням.'); }
    else { setText('prof-name', u.name || 'Обліковий запис Google'); setText('prof-email', u.email || ''); }
    if (u && u.photo) { av.style.backgroundImage = 'url("' + String(u.photo).replace(/"/g, '') + '")'; av.textContent = ''; }
    else { av.style.backgroundImage = ''; av.textContent = u && (u.name || u.email) ? (u.name || u.email).trim().charAt(0).toUpperCase() : '?'; }
    var hint = S.mode === 'in' ? 'Редагувати журнал можете тільки ви. Показати його іншим можна посиланням для перегляду.'
      : S.mode === 'noaccess' ? 'Для цієї пошти ще немає запрошення. Попросіть власника застосунку додати її.'
      : viewer() && u ? (S.link ? 'Це журнал, відкритий за посиланням: лише перегляд.' : 'Це не обліковий запис власника, тому журнал відкрито лише для перегляду.') : '';
    $('prof-hint').hidden = !hint; setText('prof-hint', hint);
    renderShare();
    renderInvites();
    $('acc-signin').hidden = !!u || S.mode === 'loading';
    $('acc-signout').hidden = !u;
    $('acc-export').hidden = S.mode !== 'in';
    $('acc-import').hidden = S.mode !== 'in';
  }

  /* ---------- посилання для перегляду ----------
     audiShares/{код} → { uid }; у settings/main.share — чинний код. Правила бази дозволяють читати журнал,
     поки share не порожнє. Вимкнути = прибрати share і видалити код. */
  function shareUrl(t) { return location.origin + '/v/' + t; }
  function newToken() {
    var ab = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', a = new Uint8Array(16), s = '';
    crypto.getRandomValues(a);
    for (var i = 0; i < a.length; i++) s += ab.charAt(a[i] % ab.length);
    return s;
  }
  function renderShare() {
    var card = $('share-card');
    card.hidden = S.mode !== 'in';
    if (card.hidden) return;
    var t = S.settings.share || null, u = $('share-url');
    setText('share-sub', t ? 'Хто відкриє це посилання, побачить журнал, записи й дані авто, але нічого не зможе змінити.' : 'Створіть посилання, щоб показати журнал покупцю чи майстру. Змінювати дані за ним не можна.');
    u.hidden = !t;
    if (t) { u.textContent = shareUrl(t).replace(/^https?:\/\//, ''); u.setAttribute('data-code', shareUrl(t)); u.setAttribute('aria-label', 'Скопіювати посилання ' + shareUrl(t)); }
    $('share-make').hidden = !!t;
    $('share-send').hidden = !t || !navigator.share;
    $('share-off').hidden = !t;
  }
  function settingsWith(o) { return Object.assign({}, S.settings, o); }
  $('share-make').addEventListener('click', function () {
    if (!S.db || !S.gdb || S.mode !== 'in') return;
    var t = newToken(), b = this;
    b.disabled = true; status('share-status', 'Створюємо…');
    var at = new Date().toISOString();
    S.gdb.doc('audiShares/' + t).set({ uid: S.uid, createdAt: at })
      .then(function () { return S.db.doc('settings/main').set(settingsWith({ share: t })); })
      // стара адреса без входу показує журнал адміністратора за кодом legacy
      .then(function () { if (S.access === 'admin') return S.gdb.doc('audiShares/legacy').set({ uid: S.uid, createdAt: at }); })
      .then(function () { b.disabled = false; status('share-status', 'Посилання готове. Торкніться його, щоб скопіювати.'); },
        function (e) { b.disabled = false; status('share-status', failMsg(e), true); });
  });
  $('share-send').addEventListener('click', function () {
    var t = S.settings.share;
    if (t && navigator.share) navigator.share({ title: carTitle(), text: 'Журнал обслуговування авто', url: shareUrl(t) }).catch(function () { /* скасовано */ });
  });
  $('share-off').addEventListener('click', function () {
    var b = this, t = S.settings.share;
    if (!t || !S.db) return;
    if (!b.classList.contains('arm')) {
      b.classList.add('arm'); b.textContent = 'Точно вимкнути?';
      setTimeout(function () { if (b.isConnected && b.classList.contains('arm')) { b.classList.remove('arm'); b.textContent = 'Вимкнути посилання'; } }, 4000);
      return;
    }
    b.classList.remove('arm'); b.textContent = 'Вимкнути посилання'; b.disabled = true;
    S.db.doc('settings/main').set(settingsWith({ share: null }))
      .then(function () { return S.gdb.doc('audiShares/' + t).delete().catch(function () { /* журнал уже закрито */ }); })
      .then(function () { if (S.access === 'admin') return S.gdb.doc('audiShares/legacy').delete().catch(function () { /* і так закрито */ }); })
      .then(function () { b.disabled = false; status('share-status', 'Посилання вимкнено. За ним журнал більше не відкривається.'); },
        function (e) { b.disabled = false; status('share-status', failMsg(e), true); });
  });

  /* ---------- запрошення (лише адміністратор) ----------
     audiInvites/{пошта в нижньому регістрі}: людина з такою поштою Google може вести свій журнал. */
  function renderInvites() {
    var card = $('inv-card');
    card.hidden = !(S.mode === 'in' && S.access === 'admin');
    if (card.hidden) return;
    var list = $('inv-list');
    if (S.invites === null) { list.innerHTML = '<li class="mrow empty-row"><span class="t">Завантажуємо…</span></li>'; return; }
    if (S.invites === 'err') { list.innerHTML = '<li class="mrow empty-row"><span class="t">Список не відкрився. Перевірте правила Firestore для audiInvites.</span></li>'; return; }
    list.innerHTML = S.invites.length ? S.invites.map(function (x) {
      return '<li class="mrow inv-row"><span class="t">' + esc(x.id) + (x.at ? '<small>з ' + esc(fd(x.at)) + '</small>' : '') + '</span>' +
        '<button class="btn btn-ghost btn-danger btn-sm" type="button" data-inv-del="' + esc(x.id) + '">Прибрати</button></li>';
    }).join('') : '<li class="mrow empty-row"><span class="t">Запрошень ще немає.</span></li>';
  }
  $('inv-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var f = ev.target, email = String(field(f, 'email').value || '').trim().toLowerCase();
    if (!S.gdb || S.access !== 'admin') return;
    if (!/^[^\s@\/]+@[^\s@\/]+\.[^\s@\/]+$/.test(email)) { status('inv-status', 'Введіть пошту Google, наприклад name@gmail.com.', true); return; }
    status('inv-status', 'Запрошуємо…');
    S.gdb.doc('audiInvites/' + email).set({ by: (S.user && S.user.email) || '', at: isoOf(new Date()) }).then(function () {
      field(f, 'email').value = '';
      status('inv-status', 'Запрошено: ' + email + '. Надішліть людині адресу застосунку — вона увійде через Google з цією поштою.');
    }, function (e) { status('inv-status', failMsg(e), true); });
  });

  /* Версії. GitHub Actions перед деплоєм пише /version.json (остання версія на сервері)
     і ставить той самий коміт у <meta name="app-version"> (версія, що зараз працює).
     Локально й у тестах version.json немає (сервер віддає index.html), а meta = dev. */
  var RUNNING = (document.querySelector('meta[name="app-version"]') || {}).content || 'dev';
  function loadVersion() {
    if (!window.fetch) return;
    fetch('/version.json', { cache: 'no-store' }).then(function (r) {
      return r.ok && /json/.test(r.headers.get('content-type') || '') ? r.json() : null;
    }).then(function (v) {
      if (!v || !v.short) return;
      var d = new Date(v.time), el = $('prof-ver'), btn = $('app-refresh');
      var when = isNaN(d) ? '' : ' · ' + d.toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
      var stale = RUNNING !== 'dev' && RUNNING !== v.short;
      el.textContent = stale ? 'Відкрита версія ' + RUNNING + '. Вийшла нова: ' + v.short + when : 'Версія сайту: ' + v.short + when;
      el.title = v.sha || '';
      el.classList.toggle('is-new', stale);
      if (stale && S.justRefreshed) setText('app-status', 'Телефон усе ще віддає збережену версію. Закрийте застосунок свайпом угору й відкрийте знову.');
      btn.classList.toggle('btn-primary', stale);
      btn.classList.toggle('btn-ghost', !stale);
      el.hidden = false;
    }).catch(function () { /* без версії — не страшно */ });
  }

  /* «Оновити застосунок»: тягнемо свіжі копії всіх файлів сайту в обхід кешу
     (fetch з cache: 'reload' ще й перезаписує кеш браузера), чистимо Cache Storage
     і service worker-и, якщо колись з'являться, і перезавантажуємо сторінку.
     Дані Firestore не чіпаємо: там можуть бути ще не відправлені зміни. */
  var REFRESH_KEY = 'audi-refreshed';
  function refreshApp() {
    var btn = $('app-refresh');
    if (navigator.onLine === false) { setText('app-status', 'Немає з’єднання з інтернетом. Оновіть, коли воно з’явиться.'); return; }
    btn.disabled = true;
    setText('app-status', 'Оновлюю…');
    var seen = {}, urls = [];
    function add(u) { if (u && !seen[u] && !/version\.json/.test(u)) { seen[u] = 1; urls.push(u); } }
    add(location.origin + location.pathname);
    // основні файли — явно (config.js підвантажує fb.js як модуль, у список ресурсів він може не потрапити)
    ['/', '/index.html', '/css/app.css', '/js/app.js', '/js/info.js', '/js/catalog.js', '/js/fb.js', '/js/config.js', '/manifest.webmanifest']
      .forEach(function (p) { add(location.origin + p); });
    try {
      performance.getEntriesByType('resource').forEach(function (e) {
        if (e.name.indexOf(location.origin + '/') === 0) add(e.name.split('#')[0]);
      });
    } catch (e) { /* без списку ресурсів оновимо хоча б сторінку */ }
    var jobs = urls.map(function (u) { return fetch(u, { cache: 'reload', credentials: 'same-origin' }); });
    if (window.caches && caches.keys) jobs.push(caches.keys().then(function (ks) { return Promise.all(ks.map(function (k) { return caches.delete(k); })); }));
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.map(function (r) { return r.unregister(); })); }));
    var all = Promise.all(jobs.map(function (p) { return p.catch(function () {}); }));
    var limit = new Promise(function (res) { setTimeout(res, 8000); });
    Promise.race([all, limit]).then(function () {
      try { sessionStorage.setItem(REFRESH_KEY, '1'); } catch (e) { /* приватний режим */ }
      // не location.reload(): застосунок з домашнього екрана iPhone після reload брав сторінку з кешу.
      // Нова адреса (?fresh=…) змушує завантажити сторінку з сервера; параметр прибираємо після запуску.
      var u = new URL(location.href);
      u.searchParams.set('fresh', Date.now().toString(36));
      location.replace(u.toString());
    });
  }
  function afterRefresh() {
    var done = false;
    try { done = sessionStorage.getItem(REFRESH_KEY) === '1'; sessionStorage.removeItem(REFRESH_KEY); } catch (e) { /* приватний режим */ }
    var u = new URL(location.href);
    if (u.searchParams.has('fresh')) {
      done = true;
      u.searchParams.delete('fresh');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
    S.justRefreshed = done;
    if (done) setText('app-status', 'Застосунок оновлено.');
  }

  /* Автооновлення. Застосунок з домашнього екрана iPhone днями живе в пам'яті й після деплою
     лишається на старій версії, а кнопку в профілі ніхто не натискає. Тому на старті й щоразу,
     коли застосунок повертається на екран, звіряємо /version.json і оновлюємось самі.
     Не посеред введення: на екранах форм, з відкритим вікном чи курсором у полі чекаємо,
     доки людина звідти піде (route() і visibilitychange викликають applyUpdate ще раз).
     Firestore тримає незбережені записи в IndexedDB, тож перезавантаження їх не губить. */
  var EDIT_VIEWS = { fix: 1, remind: 1, setup: 1, add: 1 };
  var AUTO_KEY = 'audi-auto-update';
  var pendingVer = null, lastCheck = 0;
  function busy() {
    var a = document.activeElement;
    var typing = a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && !a.closest('[hidden]');  // фокус у прихованому екрані не рахується
    return !!(EDIT_VIEWS[S.view] || document.querySelector('dialog[open]') || typing);
  }
  function applyUpdate() {
    if (!pendingVer || busy() || document.visibilityState === 'hidden' || navigator.onLine === false) return;
    // На цю версію вже пробували оновитись у цій сесії, а телефон віддав стару з кешу —
    // не крутимо перезавантаження по колу; у профілі підказка закрити застосунок.
    try {
      if (sessionStorage.getItem(AUTO_KEY) === pendingVer) return;
      sessionStorage.setItem(AUTO_KEY, pendingVer);
    } catch (e) { return; }  // без sessionStorage немає захисту від циклу — лишається кнопка
    refreshApp();
  }
  function checkUpdate() {
    if (RUNNING === 'dev' || !window.fetch || Date.now() - lastCheck < 30000) { applyUpdate(); return; }
    lastCheck = Date.now();
    fetch('/version.json', { cache: 'no-store' }).then(function (r) {
      return r.ok && /json/.test(r.headers.get('content-type') || '') ? r.json() : null;
    }).then(function (v) {
      if (v && v.short && v.short !== RUNNING) { pendingVer = v.short; applyUpdate(); }
    }).catch(function () { /* офлайн — перевіримо наступного разу */ });
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') checkUpdate(); });

  function renderAll() { applyInfo(); renderHero(); renderHome(); renderRecords(); renderPlanned(); renderCar(); renderCatalogGen(); renderProfile(); renderAdd(); renderFab(); }

  /* ---------- дані ---------- */
  function note(t) { var n = $('db-note'); n.hidden = !t; n.textContent = t || ''; }
  function stopListeners() { S.unsubs.forEach(function (u) { try { if (typeof u === 'function') u(); } catch (e) { /* вже відписано */ } }); S.unsubs = []; }
  var loadTimer = null;
  function onAuth(state) {
    stopListeners();
    clearTimeout(loadTimer);
    state = state || {};
    S.user = state.user || null;
    S.db = state.db || null;
    S.gdb = state.gdb || null;
    S.uid = state.uid || null;
    S.access = state.access || null;
    S.link = state.link || null;
    if (S.uid !== (state.uid || null)) PH_CACHE = {};
    S.records = null; S.reminders = null; S.car = null; S.carLoaded = false; S.catalog = null; S.invites = null;
    S.settings = { oilIntervalKm: 8000, oilIntervalMonths: 12 };
    if (!S.db) { setMode(S.user && S.access === 'none' && !S.link ? 'noaccess' : 'out'); note(''); guardView(); renderAll(); return; }
    setMode(state.owner ? 'in' : 'view');
    guardView();
    renderAll();
    var db = S.db;
    loadTimer = setTimeout(function () { note('Дані ще не завантажилися. Можливо, немає з’єднання.'); }, 10000);
    function onErr(e) {
      clearTimeout(loadTimer);
      var denied = e && String(e.code || '').indexOf('permission-denied') >= 0;
      // перегляд ще не відкрито правилами бази — показуємо як без входу
      if (denied && S.mode === 'view') { stopListeners(); S.db = null; S.records = null; S.reminders = null; if (S.link) S.link = { token: S.link.token, missing: true }; setMode('out'); note(''); renderAll(); return; }
      note(denied ? 'Немає доступу до бази: додайте правило для розділу audi у Firestore (див. README).' : 'Не вдалося завантажити дані журналу. Оновіть сторінку пізніше.');
      if (S.records === null) { S.records = []; renderAll(); }
    }
    S.unsubs.push(db.collection('records').onSnapshot(function (snap) {
      if (!snap.metadata || !snap.metadata.fromCache) { clearTimeout(loadTimer); note(''); }
      S.records = snap.docs.map(function (d) { var o = Object.assign({}, d.data()); o.id = d.id; return o; });
      renderAll();
      if (S.view === 'fix') enterFix(true);
    }, onErr));
    S.unsubs.push(db.collection('reminders').onSnapshot(function (snap) {
      S.reminders = snap.docs.map(function (d) { var o = Object.assign({}, d.data()); o.id = d.id; return o; });
      renderAll();
      if (S.view === 'remind') enterRemind(true);
    }, onErr));
    S.unsubs.push(db.doc('settings/main').onSnapshot(function (snap) {
      S.settings = Object.assign({ oilIntervalKm: 8000, oilIntervalMonths: 12 }, snap.exists ? snap.data() : {});
      renderAll();
    }, onErr));
    S.unsubs.push(db.doc('car/main').onSnapshot(function (snap) {
      S.car = snap.exists ? snap.data() : null;
      S.carLoaded = true;
      // журнал адміністратора з часів, коли авто було одне: позначаємо пресет у базі,
      // щоб і за посиланням для перегляду він відкривався з довідником A6 C7
      if (!snap.exists && !snap.metadata.fromCache && S.access === 'admin' && S.mode === 'in' && !S.presetMarked) {
        S.presetMarked = true;
        db.doc('car/main').set({ preset: PRESET.preset, createdAt: new Date().toISOString() }).then(null, function () { S.presetMarked = false; });
      }
      renderAll();
      if (!guardView() && S.view === 'setup') enterSetup(true);
    }, onErr));
    S.unsubs.push(db.doc('car/catalog').onSnapshot(function (snap) {
      S.catalog = snap.exists ? snap.data() : null;
      renderAll();
    }, onErr));
    if (S.access === 'admin' && S.mode === 'in' && S.gdb) {
      S.unsubs.push(S.gdb.collection('audiInvites').onSnapshot(function (snap) {
        S.invites = snap.docs.map(function (d) { var o = Object.assign({}, d.data()); o.id = d.id; return o; }).sort(function (a, b) { return a.id.localeCompare(b.id); });
        renderInvites();
      }, function () { S.invites = 'err'; renderInvites(); }));
    }
  }
  function setMode(m) { S.mode = m; document.body.classList.toggle('viewer', m === 'view'); document.body.classList.toggle('locked', locked()); }
  // у перегляді немає сторінок створення й зміни — ведемо на головну;
  // новий журнал без даних авто починається зі сторінки «Ваше авто»
  function guardView() {
    if (!signedIn() && (S.view === 'fix' || S.view === 'remind' || S.view === 'setup') && S.mode !== 'loading') {
      if (viewer() || S.view === 'setup') { nav('/', true); return true; }
    }
    if (signedIn() && S.carLoaded && !carData() && ['setup', 'profile', 'add'].indexOf(S.view) < 0) { nav('/setup', true); return true; }
    return false;
  }
  window.addEventListener('audi:auth', function (e) { onAuth(e.detail); });
  var authWait = setTimeout(function () { if (S.mode === 'loading') note('Не вдалося підключитися до Firebase. Перевірте з’єднання й оновіть сторінку.'); }, 12000);
  window.addEventListener('audi:auth', function () { clearTimeout(authWait); }, { once: true });

  function signIn() {
    if (!window.AudiAuth) { note('Вхід ще завантажується. Спробуйте за мить.'); return; }
    window.AudiAuth.signIn().catch(function (e) {
      var c = e && e.code || '';
      if (c === 'auth/popup-closed-by-user' || c === 'auth/cancelled-popup-request') return;
      var msg = c === 'auth/unauthorized-domain' ? 'Цей домен не додано в Firebase → Authentication → Authorized domains.' : 'Не вдалося увійти. Спробуйте ще раз.';
      status('acc-status', msg, true); note(msg);
    });
  }

  /* ---------- кнопка «+» ---------- */
  var fab = $('fab'), fabMenu = $('fab-menu');
  function renderFab() {
    var show = signedIn() && !!FAB_VIEWS[S.view];
    $('fab-wrap').hidden = !show;
    document.body.classList.toggle('has-fab', show);
  }
  function openFab() { fabMenu.hidden = false; fab.setAttribute('aria-expanded', 'true'); var first = fabMenu.querySelector('a'); if (first) first.focus(); }
  function closeFab() { if (fabMenu.hidden) return; fabMenu.hidden = true; fab.setAttribute('aria-expanded', 'false'); }
  fab.addEventListener('click', function () { if (fabMenu.hidden) openFab(); else { closeFab(); fab.focus(); } });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !fabMenu.hidden) { closeFab(); fab.focus(); } });

  /* ---------- сторінка запису ---------- */
  var EDIT = null;
  function buildChecks() {
    var fs = $('svc-checks');
    var was = [].map.call(fs.querySelectorAll('input[name="svc"]:checked'), function (x) { return x.value; });
    fs.querySelectorAll('label').forEach(function (l) { l.remove(); });
    INFO.tracked.forEach(function (k) {
      var l = document.createElement('label');
      l.innerHTML = '<input type="checkbox" name="svc" value="' + k + '"' + (was.indexOf(k) >= 0 ? ' checked' : '') + '>' + esc(ITEMS[k].title);
      fs.appendChild(l);
    });
  }
  /* рядки «Деталі й роботи»: назва, код, ціна, примітка — окремими полями */
  var rowsBox = $('items-rows');
  function priceText(it) { return isNum(it.p) ? String(it.p).replace('.', ',') : (it.pt || ''); }
  function addRow(it, focus) {
    it = typeof it === 'string' ? { n: it } : (it || {});
    var row = document.createElement('div');
    row.className = 'item-ed'; row.setAttribute('data-row', '');
    row.innerHTML =
      '<div class="item-ed-head"><span data-row-label></span><button class="icon-btn" type="button" data-row-del><svg aria-hidden="true"><use href="#i-trash"/></svg></button></div>' +
      '<label class="field">Назва<input type="text" data-k="n" maxlength="160"></label>' +
      '<div class="fields2"><label class="field">Код деталі<input type="text" data-k="c" maxlength="40" autocapitalize="characters" autocomplete="off" spellcheck="false"></label>' +
      '<label class="field">Ціна, грн<input type="text" data-k="p" inputmode="decimal" maxlength="40"></label></div>' +
      '<label class="field">Примітка<input type="text" data-k="s" maxlength="160" placeholder="Бренд, кількість, робота чи деталь"></label>';
    row.querySelector('[data-k="n"]').value = it.n || '';
    row.querySelector('[data-k="c"]').value = it.c || '';
    row.querySelector('[data-k="p"]').value = priceText(it);
    row.querySelector('[data-k="s"]').value = it.s || '';
    rowsBox.appendChild(row);
    renumberRows();
    if (focus) row.querySelector('[data-k="n"]').focus();
  }
  function renumberRows() {
    var rows = rowsBox.querySelectorAll('[data-row]');
    rows.forEach(function (r, i) {
      r.querySelector('[data-row-label]').textContent = 'Рядок ' + (i + 1);
      r.querySelector('[data-row-del]').setAttribute('aria-label', 'Видалити рядок ' + (i + 1));
    });
    updateSumHint();
  }
  function setRows(items) {
    rowsBox.innerHTML = '';
    var list = Array.isArray(items) ? items : [];
    if (!list.length) addRow(null); else list.forEach(function (it) { addRow(it); });
  }
  function parsePrice(v) { return numOrNull(String(v || '').replace(/\s/g, '').replace(/(грн|₴)\.?$/i, '')); }
  // Збирає рядки у формат запису; повертає { items } або { error }.
  function collectRows() {
    var items = [], error = '';
    rowsBox.querySelectorAll('[data-row]').forEach(function (r, i) {
      var v = {}; ['n', 'c', 'p', 's'].forEach(function (k) { v[k] = r.querySelector('[data-k="' + k + '"]').value.trim(); });
      if (!v.n && !v.c && !v.p && !v.s) return;
      if (!v.n && !error) error = 'Вкажіть назву в рядку ' + (i + 1) + '.';
      var o = { n: v.n };
      if (v.c) o.c = v.c;
      if (v.p) { var n = parsePrice(v.p); if (n !== null) o.p = n; else o.pt = v.p; }
      if (v.s) o.s = v.s;
      items.push(o);
    });
    return error ? { error: error } : { items: items };
  }
  function updateSumHint() {
    var sum = 0, any = false;
    rowsBox.querySelectorAll('[data-k="p"]').forEach(function (inp) { var n = parsePrice(inp.value); if (n !== null) { sum += n; any = true; } });
    field($('rec-form'), 'total').placeholder = any ? 'Сума рядків: ' + money(sum) : '';
  }
  $('item-add').addEventListener('click', function () { addRow(null, true); });
  rowsBox.addEventListener('input', function (e) { if (e.target.getAttribute('data-k') === 'p') updateSumHint(); });
  rowsBox.addEventListener('click', function (e) {
    var del = e.target.closest('[data-row-del]');
    if (!del) return;
    var row = del.closest('[data-row]'), next = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    if (!rowsBox.children.length) addRow(null);
    renumberRows();
    var target = next && next.isConnected ? next.querySelector('[data-k="n"]') : $('item-add');
    if (target) target.focus();
  });
  // Заповнює форму запису за адресою: /create-fix — новий, /create-fix?id=… — редагування.
  // refresh = true: дані щойно приїхали з бази; форму, яку вже почали заповнювати, не чіпаємо.
  var fixFilledFor = null;
  function enterFix(refresh) {
    var id = new URLSearchParams(location.search).get('id');
    var key = id || 'new';
    if (refresh && fixFilledFor === key) return;
    var f = $('rec-form'), rec = id ? recById(id) : null;
    if (refresh && id && !rec) return;
    if (!refresh) { aiReset(); setFixMode(id ? 'manual' : (S.fixMode || 'manual')); }
    $('fix-mode').hidden = !!id;
    f.reset();
    var tmp = f.querySelector('option[data-tmp]'); if (tmp) tmp.remove();
    setRows(rec ? rec.items : null);
    if (!refresh || !FPH.add.length) { FPH = { keep: photosOf(rec), add: [] }; renderFixPhotos(); }
    EDIT = rec ? rec.id : null;
    fixFilledFor = id ? (rec ? key : null) : key;
    setText('fix-title', id ? 'Редагувати запис' : 'Новий запис');
    setText('rec-submit', id ? 'Зберегти зміни' : 'Зберегти');
    var del = $('rec-del'); del.hidden = !rec; del.classList.remove('arm'); del.textContent = 'Видалити запис'; del.disabled = false;
    status('rec-status', id && !rec ? (S.records ? 'Такого запису немає.' : 'Завантажуємо запис…') : '', id && !rec && !!S.records);
    var sel = field(f, 'type');
    if (!rec) {
      field(f, 'date').value = isoOf(new Date());
      var mk = maxKm(); if (mk !== null) field(f, 'km').placeholder = String(mk);
      var pre = S.preset; S.preset = null;
      if (pre && !id) {
        if (pre.title) field(f, 'title').value = pre.title;
        if (pre.type) sel.value = pre.type;
        (pre.svc || []).forEach(function (k) { var c = f.querySelector('input[name="svc"][value="' + k + '"]'); if (c) c.checked = true; });
      }
      return;
    }
    field(f, 'date').value = rec.date || '';
    field(f, 'km').value = isNum(rec.km) ? rec.km : '';
    var ts = types(rec);
    if (ts.length > 1) {
      var o = document.createElement('option'); o.value = ts.join(','); o.setAttribute('data-tmp', '1');
      o.textContent = ts.map(function (t) { return TYPE[t] || t; }).join(' + ');
      sel.appendChild(o); sel.value = o.value;
    } else sel.value = ts[0] || 'other';
    field(f, 'total').value = isNum(rec.total) ? rec.total : '';
    field(f, 'title').value = rec.title || '';
    field(f, 'note').value = rec.note || '';
    var sv = svc(rec);
    f.querySelectorAll('input[name="svc"]').forEach(function (c) { c.checked = sv.indexOf(c.value) >= 0; });
  }
  $('rec-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var f = ev.target;
    if (!S.db) { status('rec-status', 'Увійдіть, щоб зберігати записи.', true); return; }
    var data = {
      date: field(f, 'date').value, km: numOrNull(field(f, 'km').value), types: String(field(f, 'type').value).split(','),
      title: field(f, 'title').value.trim(), items: [],
      total: numOrNull(field(f, 'total').value), note: field(f, 'note').value.trim(),
      svc: Array.prototype.slice.call(f.querySelectorAll('input[name="svc"]:checked')).map(function (c) { return c.value; })
    };
    if (!data.title || !data.date) { status('rec-status', 'Вкажіть дату й що зробили.', true); return; }
    var rows = collectRows();
    if (rows.error) { status('rec-status', rows.error, true); return; }
    data.items = rows.items;
    var id, body;
    if (EDIT) {
      var orig = recById(EDIT);
      if (!orig) { status('rec-status', 'Цей запис уже видалено.', true); return; }
      id = EDIT; body = Object.assign({}, orig, data, { updatedAt: new Date().toISOString() }); delete body.id;
    } else {
      id = newId('r'); body = Object.assign({}, data, { createdAt: new Date().toISOString() });
    }
    var btn = $('rec-submit'); btn.disabled = true; status('rec-status', FPH.add.length ? 'Зберігаємо фото…' : 'Зберігаємо…');
    var before = EDIT ? photosOf(recById(EDIT)) : [], skipped = 0;
    savePhotos(FPH.add, id).then(function (ph) {
      skipped = ph.skipped;
      body.photos = FPH.keep.concat(ph.ids);
      return S.db.collection('records').doc(id).set(body);
    }).then(function () {
      btn.disabled = false; fixFilledFor = null;
      dropPhotos(before.filter(function (x) { return body.photos.indexOf(x) < 0; }));
      FPH = { keep: [], add: [] };
      if (skipped) { status('rec-status', 'Запис збережено.' + skippedText(skipped)); return; }
      nav('/records', true);
    }, function (e) { status('rec-status', failMsg(e), true); btn.disabled = false; });
  });
  $('rec-del').addEventListener('click', function () {
    var b = this;
    if (!EDIT || !S.db) return;
    if (!b.classList.contains('arm')) {
      b.classList.add('arm'); b.textContent = 'Точно видалити?';
      setTimeout(function () { if (b.isConnected && b.classList.contains('arm')) { b.classList.remove('arm'); b.textContent = 'Видалити запис'; } }, 4000);
      return;
    }
    b.disabled = true;
    var gone = photosOf(recById(EDIT));
    S.db.doc('records/' + EDIT).delete().then(function () { dropPhotos(gone); fixFilledFor = null; nav('/records', true); }, function () { b.disabled = false; b.textContent = 'Не вдалося видалити'; });
  });

  /* ---------- AI: розбір наряду, акта чи чека ----------
     Фото й текст → воркер mk-ai (перевіряє вхід, передає в Anthropic) → JSON за схемою → перегляд → збереження.
     Нічого не пишемо в базу, поки власник не натисне «Зберегти запис» або не виправить вручну. */
  var AI_TYPES = ['to', 'repair', 'inspect', 'other'];
  var AI = { files: [], busy: false, draft: null, ctrl: null, model: '' };
  function setFixMode(m) {
    var ai = m === 'ai';
    S.fixMode = m;
    $('mode-manual').setAttribute('aria-selected', String(!ai));
    $('mode-ai').setAttribute('aria-selected', String(ai));
    $('rec-form').hidden = ai;
    $('ai-pane').hidden = !ai;
  }
  $('mode-manual').addEventListener('click', function () { setFixMode('manual'); });
  $('mode-ai').addEventListener('click', function () { setFixMode('ai'); });
  $('fix-mode').addEventListener('keydown', function (e) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    var next = S.fixMode === 'ai' ? 'manual' : 'ai';
    setFixMode(next); $(next === 'ai' ? 'mode-ai' : 'mode-manual').focus(); e.preventDefault();
  });
  function aiReset() {
    if (AI.ctrl) { try { AI.ctrl.abort(); } catch (e) { /* уже зупинено */ } }
    AI.files = []; AI.busy = false; AI.draft = null; AI.ctrl = null;
    $('ai-text').value = ''; $('ai-file').value = '';
    renderThumbs(); aiShowResult(); status('ai-status', ''); aiButtons();
  }
  function aiButtons() {
    $('ai-go').disabled = AI.busy;
    $('ai-go').textContent = AI.busy ? 'Розпізнаю…' : (AI.draft ? 'Розпізнати ще раз' : 'Розпізнати');
    $('ai-go').classList.toggle('btn-primary', !AI.draft);
    $('ai-go').classList.toggle('btn-ghost', !!AI.draft);
    $('ai-stop').hidden = !AI.busy;
    $('ai-retry').disabled = AI.busy; $('ai-save').disabled = AI.busy; $('ai-edit').disabled = AI.busy;
  }
  function renderThumbs() {
    $('ai-thumbs').innerHTML = AI.files.map(function (f, i) {
      return '<figure class="ai-thumb">' + (f.url ? '<img src="' + f.url + '" alt="Фото ' + (i + 1) + '">' : 'PDF') +
        '<button type="button" data-ai-rm="' + i + '" aria-label="Прибрати файл ' + (i + 1) + '"><span aria-hidden="true">×</span></button></figure>';
    }).join('');
  }
  $('ai-thumbs').addEventListener('click', function (e) {
    var b = e.target.closest('[data-ai-rm]'); if (!b || AI.busy) return;
    AI.files.splice(Number(b.getAttribute('data-ai-rm')), 1); renderThumbs();
  });
  var readAiFile = readPhoto;
  $('ai-file').addEventListener('change', function () {
    var list = Array.prototype.slice.call(this.files || []), input = this;
    var room = 6 - AI.files.length;
    if (list.length > room) status('ai-status', 'Можна до 6 файлів за раз.', true);
    Promise.all(list.slice(0, Math.max(0, room)).map(function (f) { return readAiFile(f).catch(function () { return null; }); })).then(function (arr) {
      var bad = arr.filter(function (x) { return !x; }).length;
      AI.files = AI.files.concat(arr.filter(Boolean));
      renderThumbs(); input.value = '';
      if (bad) status('ai-status', 'Не вдалося відкрити ' + bad + ' ' + plural(bad, 'файл', 'файли', 'файлів') + '. Спробуйте фото у форматі JPEG.', true);
    });
  });

  function aiSchema() {
    var str = function (d) { return { type: 'string', description: d }; };
    var numOrNull = function (d) { return { anyOf: [{ type: 'number' }, { type: 'null' }], description: d }; };
    return {
      type: 'object', additionalProperties: false,
      required: ['date', 'km', 'types', 'title', 'items', 'total', 'note', 'svc', 'warnings'],
      properties: {
        date: str('Дата робіт або документа у форматі YYYY-MM-DD; порожній рядок, якщо дати немає.'),
        km: numOrNull('Пробіг авто в кілометрах; null, якщо не вказано.'),
        types: { type: 'array', items: { type: 'string', enum: AI_TYPES }, description: 'to — планове ТО; repair — ремонт; inspect — огляд, діагностика; other — покупки без робіт.' },
        title: str('Коротко, що зробили: 3–8 слів.'),
        items: {
          type: 'array', description: 'Кожен рядок документа окремо: і деталі, і роботи.',
          items: {
            type: 'object', additionalProperties: false, required: ['n', 'c', 'p', 's'],
            properties: {
              n: str('Назва деталі чи роботи.'),
              c: str('Номер деталі (артикул) або порожній рядок.'),
              p: numOrNull('Сума рядка в гривнях, яку фактично сплачено (з ПДВ, після знижки); null, якщо суми немає.'),
              s: str('Уточнення: бренд, «4 шт × 588 грн», «робота, 0,5 н/год, знижка 15 %». Порожній рядок, якщо нічого.')
            }
          }
        },
        total: numOrNull('Сума до сплати в гривнях; null, якщо невідома.'),
        note: str('Документ і виконавець: «Акт № … від …, назва СТО». Порожній рядок, якщо немає.'),
        svc: { type: 'array', items: { type: 'string', enum: INFO.tracked.slice() }, description: 'Планові заміни, які справді зроблено.' },
        warnings: { type: 'array', items: { type: 'string' }, description: 'Що перевірити вручну.' }
      }
    };
  }
  function aiSystem() {
    var svcList = INFO.tracked.map(function (k) { return k + ' — ' + lower1(ITEMS[k].title); }).join('; ');
    return 'Ти допомагаєш вести сервісний журнал авто ' + carDesc() + '. ' +
      'Тобі надсилають фото чи PDF нарядів, актів виконаних робіт, видаткових накладних і чеків від СТО та магазинів запчастин, і/або опис своїми словами. ' +
      'Склади з цього ОДИН запис журналу за схемою. Пиши українською.\n\n' +
      'Головне — точність. Назви, номери деталей, кількість і суми переносиш рівно як у документі. Нічого не вигадуєш. ' +
      'Якщо щось погано видно, суми не сходяться чи даних бракує — додай пункт у warnings.\n\n' +
      'Як заповнювати:\n' +
      '- date — дата документа чи робіт; якщо її немає в документі, візьми з опису; якщо немає ніде — сьогоднішню і додай у warnings «Дату взято сьогоднішню».\n' +
      '- km — пробіг з документа чи опису, інакше null.\n' +
      '- types — to: планове ТО (мастила, фільтри, рідини, свічки); repair: ремонт, заміна несправних деталей; inspect: огляд, діагностика, перевірка; other: покупки без робіт (шини, аксесуари). Можна кілька.\n' +
      '- title — як назвала б людина: «Заміна мастила в редукторах», «Передня підвіска й розвал-сходження». Якщо з опису не видно, що саме робили, — «Роботи на СТО …» і пункт у warnings.\n' +
      '- items — кожен рядок документа окремо: деталі й роботи. p — сума рядка, яку фактично сплачено. s — бренд, «кількість × ціна», «робота, N н/год», знижка. ' +
      'Мастила називай конкретно: «мастило в двигуні», «мастило в коробці передач», «мастило в редукторі», а не просто «масло». ' +
      'Короткий опис без документа (напр. «Робота 1000 грн, робив у СТО …») — це рядок «Робота» з такою сумою.\n' +
      '- total — «до сплати» з документа; якщо його немає — сума рядків.\n' +
      '- note — номер і дата документа та назва СТО, ФОП, магазину чи майстра (з документа або опису). Не переносити IBAN, ІПН чи ДРФО, номери карток, телефони, імена клієнтів.\n' +
      '- svc — які планові заміни справді зроблено: ' + svcList + '.\n' +
      '- warnings — що варто перевірити вручну; порожній масив, якщо все чітко.';
  }
  function aiRequest(model) {
    var lastKm = sorted().filter(function (r) { return isNum(r.km); })[0];
    var lines = ['Сьогодні: ' + isoOf(new Date()) + '.'];
    if (lastKm) lines.push('Останній пробіг у журналі: ' + lastKm.km + ' км (запис від ' + fd(lastKm.date) + ').');
    var t = $('ai-text').value.trim();
    if (t) lines.push('Опис від власника: ' + t);
    if (AI.files.length) lines.push('Файлів: ' + AI.files.length + '.');
    lines.push('Склади запис журналу за схемою.');
    var content = AI.files.map(function (f, i) {
      return f.type === 'application/pdf'
        ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data }, title: f.name || ('Документ ' + (i + 1)) }
        : { type: 'image', source: { type: 'base64', media_type: f.type, data: f.data } };
    });
    content.push({ type: 'text', text: lines.join('\n') });
    return {
      model: model, max_tokens: 16000, stream: true, system: aiSystem(),
      messages: [{ role: 'user', content: content }],
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: aiSchema() } }
    };
  }
  function aiErr(code, text) { var e = new Error(text); e.code = code; return e; }
  function aiHttpError(status, j) {
    var code = j && typeof j.code === 'string' ? j.code : '';
    if (code === 'auth') return aiErr('auth', 'Сесія застаріла. Вийдіть і увійдіть ще раз.');
    if (code === 'forbidden') return aiErr('forbidden', 'AI доступний лише запрошеним. Попросіть власника застосунку надіслати запрошення на вашу пошту.');
    if (code === 'access_check') return aiErr('access_check', 'Не вдалося перевірити запрошення. Спробуйте за хвилину.');
    if (code === 'model') return aiErr('model', 'Воркер AI не прийняв запит. Оновіть застосунок у профілі й спробуйте ще раз.');
    if (code === 'origin') return aiErr('origin', 'Воркер AI ще не дозволяє запити з цього сайту.');
    if (code === 'too_large') return aiErr('too_large', 'Файли завеликі. Спробуйте менше фото за раз.');
    if (code === 'config') return aiErr('config', 'Воркер AI не налаштований: немає ключа Anthropic.');
    if (code === 'config_key') return aiErr('config', 'Ключ Anthropic у воркері вставлено з зайвим (лапки, команда, кілька рядків). У ANTHROPIC_API_KEY має бути лише сам ключ.');
    if (code === 'upstream') return aiErr('upstream', 'Воркер не достукався до Anthropic. Спробуйте ще раз за хвилину.');
    if (j && j.error && j.error.type === 'authentication_error') return aiErr('config', 'Anthropic не прийняв ключ воркера. Перевірте ANTHROPIC_API_KEY: це має бути ключ із розділу API Keys.');
    var msg = j && j.error && j.error.message || '';
    if (/credit balance/i.test(msg)) return aiErr('billing', 'На рахунку Anthropic закінчилися кошти.');
    if (status === 429 || status === 529 || (j && j.error && /overloaded|rate_limit/.test(j.error.type || ''))) return aiErr('busy', 'Claude зараз перевантажений. Спробуйте за хвилину.');
    return aiErr('api', 'Не вдалося розпізнати' + (status ? ' (помилка ' + status + ')' : '') + '. Спробуйте ще раз.');
  }
  // читає відповідь Messages API зі стріму (server-sent events): збирає текст відповіді
  function aiStream(res, onChars) {
    var reader = res.body.getReader(), dec = new TextDecoder(), buf = '', out = { text: '', stop: null, error: null };
    function handle(block) {
      var data = block.split(/\r?\n/).filter(function (l) { return l.indexOf('data:') === 0; }).map(function (l) { return l.slice(5).replace(/^ /, ''); }).join('\n');
      if (!data) return;
      var ev; try { ev = JSON.parse(data); } catch (e) { return; }
      if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') out.text += ev.delta.text;
      else if (ev.type === 'content_block_start' && ev.content_block && ev.content_block.type === 'text' && ev.content_block.text) out.text += ev.content_block.text;
      else if (ev.type === 'message_delta' && ev.delta) out.stop = ev.delta.stop_reason || out.stop;
      else if (ev.type === 'error') out.error = ev.error || { type: 'error' };
    }
    function pump() {
      return reader.read().then(function (r) {
        if (r.done) { if (buf.trim()) handle(buf); return out; }
        buf += dec.decode(r.value, { stream: true });
        var parts = buf.split(/\r?\n\r?\n/); buf = parts.pop();
        parts.forEach(handle);
        if (onChars) onChars(out.text.length);
        return pump();
      });
    }
    return pump();
  }
  function normDraft(raw) {
    var r = raw && typeof raw === 'object' ? raw : {};
    var str = function (v, m) { return typeof v === 'string' ? v.trim().slice(0, m) : ''; };
    var num = function (v) { return typeof v === 'number' && isFinite(v) ? Math.round(v * 100) / 100 : null; };
    var items = (Array.isArray(r.items) ? r.items : []).map(function (it) {
      it = it || {};
      var o = { n: str(it.n, 160) }, c = str(it.c, 40), s = str(it.s, 160), p = num(it.p);
      if (c) o.c = c; if (s) o.s = s; if (p !== null) o.p = p;
      return o;
    }).filter(function (it) { return it.n; }).slice(0, 40);
    var types = (Array.isArray(r.types) ? r.types : []).filter(function (t, i, a) { return AI_TYPES.indexOf(t) >= 0 && a.indexOf(t) === i; });
    var sv = (Array.isArray(r.svc) ? r.svc : []).filter(function (k, i, a) { return INFO.tracked.indexOf(k) >= 0 && a.indexOf(k) === i; });
    var km = num(r.km); if (km !== null) km = Math.round(km); if (km !== null && (km <= 0 || km > 2000000)) km = null;
    var d = {
      date: /^\d{4}-\d{2}-\d{2}$/.test(r.date || '') ? r.date : '', km: km, types: types.length ? types : ['repair'],
      title: str(r.title, 160), items: items, total: num(r.total), note: str(r.note, 300), svc: sv,
      warnings: (Array.isArray(r.warnings) ? r.warnings : []).map(function (w) { return str(w, 300); }).filter(Boolean).slice(0, 8)
    };
    // свої перевірки: дата, пробіг, сума рядків
    if (!d.date) d.warnings.unshift('Дати не знайдено — вкажіть її, натиснувши «Виправити вручну».');
    if (!d.title) d.warnings.unshift('Не вдалося зрозуміти, що зробили — допишіть вручну.');
    var prev = d.date && d.km !== null ? sorted().filter(function (x) { return isNum(x.km) && x.date && x.date < d.date && x.km > d.km; })[0] : null;
    if (prev) d.warnings.push('Пробіг ' + num0(d.km) + ' км менший, ніж у записі від ' + fd(prev.date) + ' (' + num0(prev.km) + ' км). Перевірте.');
    var sum = items.reduce(function (a, it) { return a + (isNum(it.p) ? it.p : 0); }, 0);
    if (d.total !== null && sum && Math.abs(sum - d.total) > 1) d.warnings.push('Сума рядків ' + money(sum) + ' не збігається з «разом» ' + money(d.total) + '.');
    return d;
  }
  function num0(n) { return Number(n).toLocaleString('uk-UA').replace(/\s/g, ' '); }
  function aiShowResult() {
    var d = AI.draft;
    $('ai-result').hidden = !d;
    $('ai-keep-row').hidden = !AI.files.length;
    if (!d) { $('ai-preview').innerHTML = ''; $('ai-warn').innerHTML = ''; return; }
    $('ai-warn').innerHTML = d.warnings.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('');
    var shown = Object.assign({}, d, { date: d.date || '', title: d.title || 'Без назви' });
    $('ai-preview').innerHTML = recCard(shown, { preview: true, noPhotos: true });
    var svcNames = d.svc.map(function (k) { return lower1(ITEMS[k].title); });
    if (svcNames.length) $('ai-preview').insertAdjacentHTML('beforeend', '<p class="view-sub">Позначить у планових ТО: ' + esc(svcNames.join(', ')) + '.</p>');
    $('ai-retry').hidden = AI.model === (window.AudiAI && window.AudiAI.modelPrecise);
    var ok = !!(d.date && d.title);
    $('ai-save').disabled = !ok || AI.busy;
  }
  function aiRun(model) {
    var A = window.AudiAI;
    if (!signedIn() || !S.db) { status('ai-status', 'Увійдіть, щоб додавати записи.', true); return; }
    if (!A || !A.url) { status('ai-status', 'AI ще не налаштовано.', true); return; }
    if (!AI.files.length && !$('ai-text').value.trim()) { status('ai-status', 'Додайте фото або опишіть, що зробили.', true); return; }
    if (!navigator.onLine) { status('ai-status', 'Немає з’єднання з інтернетом.', true); return; }
    var body = aiRequest(model || A.model);
    if (JSON.stringify(body).length > 9000000) { status('ai-status', 'Файли завеликі. Спробуйте менше фото за раз.', true); return; }
    AI.busy = true; AI.model = body.model; AI.ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    aiButtons(); status('ai-status', 'Читаю документ…');
    var t0 = Date.now();
    A.token().then(function (tok) {
      return fetch(A.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: JSON.stringify(body), signal: AI.ctrl ? AI.ctrl.signal : undefined })
        .catch(function (e) {
          if (e && e.name === 'AbortError') throw aiErr('aborted', 'Розпізнавання скасовано.');
          throw aiErr('network', 'Немає зв’язку з AI. Якщо інтернет є, воркер AI ще не налаштований.');
        });
    }, function () { throw aiErr('auth', 'Сесія застаріла. Вийдіть і увійдіть ще раз.'); }).then(function (res) {
      if (!res.ok) return res.json().catch(function () { return null; }).then(function (j) { throw aiHttpError(res.status, j); });
      return aiStream(res, function (n) { status('ai-status', 'Розбираю… ' + Math.round((Date.now() - t0) / 1000) + ' с'); });
    }).then(function (out) {
      if (out.error) throw aiHttpError(0, { error: out.error });
      if (out.stop === 'max_tokens') throw aiErr('long', 'Відповідь вийшла задовгою. Спробуйте менше фото за раз.');
      if (out.stop === 'refusal') throw aiErr('refusal', 'Claude не зміг обробити ці файли.');
      var raw; try { raw = JSON.parse(out.text); } catch (e) { throw aiErr('parse', 'Не вдалося прочитати відповідь. Спробуйте ще раз.'); }
      AI.busy = false; AI.ctrl = null; AI.draft = normDraft(raw);
      aiButtons(); aiShowResult();
      status('ai-status', 'Готово за ' + Math.round((Date.now() - t0) / 1000) + ' с.');
      $('ai-result').scrollIntoView({ block: 'start', behavior: 'smooth' });
    }).catch(function (e) {
      AI.busy = false; AI.ctrl = null; aiButtons(); aiShowResult();
      status('ai-status', e && e.code ? e.message : 'Не вдалося розпізнати. Спробуйте ще раз.', !(e && e.code === 'aborted'));
    });
  }
  $('ai-go').addEventListener('click', function () { aiRun(); });
  $('ai-retry').addEventListener('click', function () { aiRun(window.AudiAI && window.AudiAI.modelPrecise); });
  $('ai-stop').addEventListener('click', function () { if (AI.ctrl) AI.ctrl.abort(); });
  $('ai-save').addEventListener('click', function () {
    var d = AI.draft;
    if (!d || AI.busy || !S.db || !d.date || !d.title) return;
    var body = { date: d.date, km: d.km, types: d.types, title: d.title, items: d.items, total: d.total, note: d.note, warn: '', svc: d.svc, src: 'ai', createdAt: new Date().toISOString() };
    var b = this, id = newId('r'), keep = $('ai-keep').checked ? AI.files.slice() : [], skipped = 0;
    b.disabled = true; status('ai-status', keep.length ? 'Зберігаємо фото…' : 'Зберігаємо…');
    savePhotos(keep, id).then(function (ph) {
      skipped = ph.skipped; body.photos = ph.ids;
      return S.db.collection('records').doc(id).set(body);
    }).then(function () {
      fixFilledFor = null; aiReset();
      if (skipped) { status('ai-status', 'Запис збережено.' + skippedText(skipped)); return; }
      nav('/records', true);
    }, function (e) { b.disabled = false; status('ai-status', failMsg(e), true); });
  });
  // перенести розібране у звичайну форму: там можна виправити будь-яке поле й зберегти
  $('ai-edit').addEventListener('click', function () {
    var d = AI.draft, f = $('rec-form');
    if (!d) return;
    var tmp = f.querySelector('option[data-tmp]'); if (tmp) tmp.remove();
    field(f, 'date').value = d.date || isoOf(new Date());
    field(f, 'km').value = isNum(d.km) ? d.km : '';
    var sel = field(f, 'type');
    if (d.types.length > 1) {
      var o = document.createElement('option'); o.value = d.types.join(','); o.setAttribute('data-tmp', '1');
      o.textContent = d.types.map(function (t) { return TYPE[t] || t; }).join(' + ');
      sel.appendChild(o); sel.value = o.value;
    } else sel.value = d.types[0] || 'repair';
    field(f, 'total').value = isNum(d.total) ? d.total : '';
    field(f, 'title').value = d.title || '';
    field(f, 'note').value = d.note || '';
    setRows(d.items);
    f.querySelectorAll('input[name="svc"]').forEach(function (c) { c.checked = d.svc.indexOf(c.value) >= 0; });
    FPH = { keep: [], add: $('ai-keep').checked ? AI.files.slice(0, PHOTOS_PER_REC) : [] }; renderFixPhotos();
    setFixMode('manual');
    status('rec-status', 'Перенесено з AI. Перевірте й збережіть.');
    field(f, 'title').focus();
  });

  /* ---------- сторінка нагадування ---------- */
  var REM_EDIT = null, remFilledFor = null;
  function enterRemind(refresh) {
    var id = new URLSearchParams(location.search).get('id');
    var key = id || 'new';
    if (refresh && remFilledFor === key) return;
    var f = $('rem-form'), rem = id ? remById(id) : null;
    if (refresh && id && !rem) return;
    f.reset();
    REM_EDIT = rem ? rem.id : null;
    remFilledFor = id ? (rem ? key : null) : key;
    setText('rem-title', id ? 'Редагувати нагадування' : 'Нове нагадування');
    setText('rem-submit', id ? 'Зберегти зміни' : 'Зберегти');
    $('rem-del').hidden = !rem; $('rem-del').classList.remove('arm'); $('rem-del').textContent = 'Видалити'; $('rem-del').disabled = false;
    $('rem-done').hidden = !rem; $('rem-done').textContent = rem && rem.done ? 'Повернути в активні' : 'Позначити виконаним';
    status('rem-status', id && !rem ? (S.reminders ? 'Такого нагадування немає.' : 'Завантажуємо нагадування…') : '', id && !rem && !!S.reminders);
    if (!rem) return;
    field(f, 'title').value = rem.title || '';
    field(f, 'date').value = rem.date || '';
    field(f, 'km').value = isNum(rem.km) ? rem.km : '';
    field(f, 'note').value = rem.note || '';
  }
  $('rem-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var f = ev.target;
    if (!S.db) { status('rem-status', 'Увійдіть, щоб зберігати нагадування.', true); return; }
    var data = { title: field(f, 'title').value.trim(), date: field(f, 'date').value || null, km: numOrNull(field(f, 'km').value), note: field(f, 'note').value.trim() };
    if (!data.title) { status('rem-status', 'Вкажіть, що зробити.', true); return; }
    var id, body;
    if (REM_EDIT) {
      var orig = remById(REM_EDIT);
      if (!orig) { status('rem-status', 'Це нагадування вже видалено.', true); return; }
      id = REM_EDIT; body = Object.assign({}, orig, data, { updatedAt: new Date().toISOString() }); delete body.id;
    } else {
      id = newId('m'); body = Object.assign({}, data, { done: false, createdAt: new Date().toISOString() });
    }
    var btn = $('rem-submit'); btn.disabled = true; status('rem-status', 'Зберігаємо…');
    S.db.collection('reminders').doc(id).set(body).then(function () {
      btn.disabled = false; remFilledFor = null; nav('/', true);
    }, function (e) { status('rem-status', failMsg(e), true); btn.disabled = false; });
  });
  $('rem-done').addEventListener('click', function () {
    var rem = REM_EDIT && remById(REM_EDIT), b = this;
    if (!rem || !S.db) return;
    b.disabled = true;
    S.db.doc('reminders/' + rem.id).update({ done: !rem.done }).then(function () { b.disabled = false; remFilledFor = null; nav('/', true); }, function () { b.disabled = false; status('rem-status', 'Не вдалося зберегти.', true); });
  });
  $('rem-del').addEventListener('click', function () {
    var b = this;
    if (!REM_EDIT || !S.db) return;
    if (!b.classList.contains('arm')) {
      b.classList.add('arm'); b.textContent = 'Точно видалити?';
      setTimeout(function () { if (b.isConnected && b.classList.contains('arm')) { b.classList.remove('arm'); b.textContent = 'Видалити'; } }, 4000);
      return;
    }
    b.disabled = true;
    S.db.doc('reminders/' + REM_EDIT).delete().then(function () { remFilledFor = null; nav('/', true); }, function () { b.disabled = false; b.textContent = 'Не вдалося видалити'; });
  });

  /* ---------- інтервал мастила ---------- */
  $('oil-set').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var f = ev.target;
    if (!S.db) { status('oil-status', 'Увійдіть, щоб зберегти інтервал.', true); return; }
    var kmv = numOrNull(field(f, 'km').value), mo = numOrNull(field(f, 'months').value);
    if (!kmv || !mo) { status('oil-status', 'Вкажіть пробіг і місяці.', true); return; }
    status('oil-status', 'Зберігаємо…');
    S.db.doc('settings/main').set(settingsWith({ oilIntervalKm: kmv, oilIntervalMonths: mo })).then(function () { status('oil-status', 'Збережено.'); }, function (e) { status('oil-status', failMsg(e), true); });
  });

  /* ---------- вікно «Що купити» ---------- */
  var dlg = $('info'), infoKind = null, infoOpener = null;
  function openInfo(kind, opener) {
    var it = ITEMS[kind]; if (!it) return;
    infoKind = kind; infoOpener = opener || null;
    setText('info-title', it.title);
    setText('info-sub', it.sub);
    setText('info-where', it.where);
    $('info-buy').innerHTML = it.buy.map(function (b) {
      return '<li class="buy-row"><span class="item-text"><span class="item-name">' + esc(b.name) + '</span><span class="item-meta">' + esc(b.qty) + '</span></span>' +
        (b.code ? '<button class="code" type="button" data-code="' + esc(b.code) + '" aria-label="Скопіювати номер ' + esc(b.code) + '">' + esc(b.code) + ICON_COPY + '</button>' : '') + '</li>';
    }).join('');
    var facts = [];
    if (INFO.tracked.indexOf(kind) >= 0) facts.push({ k: 'Остання заміна', v: hasData() && S.records ? lastText(lastOf(kind)) : 'після входу' });
    if (it.fact) facts.push(it.fact);
    $('info-facts').innerHTML = facts.map(function (x) { return '<div class="fact"><span class="label-s">' + esc(x.k) + '</span><b>' + esc(x.v) + '</b></div>'; }).join('');
    var nt = $('info-note'); nt.hidden = !it.note; nt.textContent = it.note || '';
    var more = $('info-more'); more.hidden = !it.more; if (it.more) more.setAttribute('href', it.more);
    $('info-log').hidden = !!it.noLog || viewer() || S.mode === 'noaccess';
    $('info-log').textContent = signedIn() ? 'Записати заміну' : 'Увійти, щоб записати заміну';
    if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute('open', '');
    $('info-close').focus();
  }
  function closeInfo() { if (typeof dlg.close === 'function' && dlg.open) dlg.close(); else dlg.removeAttribute('open'); }
  dlg.addEventListener('close', function () { if (infoOpener && infoOpener.isConnected) infoOpener.focus(); infoOpener = null; });
  dlg.addEventListener('click', function (e) { if (e.target === dlg) closeInfo(); });
  $('info-close').addEventListener('click', closeInfo);
  $('info-log').addEventListener('click', function () {
    var it = ITEMS[infoKind];
    infoOpener = null; closeInfo();
    if (!signedIn()) { signIn(); return; }
    S.preset = { title: 'Заміна: ' + lower1(it.title), type: 'to', svc: INFO.tracked.indexOf(infoKind) >= 0 ? [infoKind] : [] };
    fixFilledFor = null;
    nav('/create-fix');
  });

  /* ---------- профіль: вхід, вихід, резервна копія ---------- */
  $('acc-signin').addEventListener('click', signIn);
  $('app-refresh').addEventListener('click', refreshApp);
  $('acc-signout').addEventListener('click', function () { if (window.AudiAuth) window.AudiAuth.signOut(); });
  $('acc-export').addEventListener('click', function () {
    var copy = function (o) { return Object.assign({}, o); };
    var out = { app: 'audi-a6', version: 1, exportedAt: new Date().toISOString(), records: (S.records || []).map(copy), reminders: (S.reminders || []).map(copy), settings: { main: S.settings }, car: { main: S.car, catalog: S.catalog } };
    var blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'audi-a6-backup-' + isoOf(new Date()) + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    status('acc-status', 'Резервну копію збережено у файл.');
  });
  $('acc-import').addEventListener('click', function () { $('acc-file').click(); });
  $('acc-file').addEventListener('change', function () {
    var file = this.files && this.files[0], input = this;
    if (!file || !S.db) return;
    var rd = new FileReader();
    rd.onload = function () {
      input.value = '';
      var data;
      try { data = JSON.parse(String(rd.result)); } catch (e) { status('acc-status', 'Це не файл резервної копії.', true); return; }
      if (!data || data.app !== 'audi-a6' || !Array.isArray(data.records)) { status('acc-status', 'Це не файл резервної копії цього застосунку.', true); return; }
      var ok = /^[A-Za-z0-9_-]{1,64}$/, writes = [];
      data.records.forEach(function (r) { if (r && ok.test(r.id || '')) { var b = Object.assign({}, r); delete b.id; writes.push(['records/' + r.id, b]); } });
      (Array.isArray(data.reminders) ? data.reminders : []).forEach(function (r) { if (r && ok.test(r.id || '')) { var b = Object.assign({}, r); delete b.id; writes.push(['reminders/' + r.id, b]); } });
      if (data.settings && data.settings.main && typeof data.settings.main === 'object') writes.push(['settings/main', Object.assign({}, data.settings.main, { share: S.settings.share || null })]);
      if (data.car && data.car.main && typeof data.car.main === 'object') writes.push(['car/main', data.car.main]);
      if (data.car && data.car.catalog && typeof data.car.catalog === 'object') writes.push(['car/catalog', data.car.catalog]);
      status('acc-status', 'Підвантажуємо…');
      var done = S.db.batchSet ? S.db.batchSet(writes) : Promise.all(writes.map(function (w) { return S.db.doc(w[0]).set(w[1]); }));
      done.then(function () {
        var nr = writes.filter(function (w) { return w[0].indexOf('records/') === 0; }).length;
        var nm = writes.filter(function (w) { return w[0].indexOf('reminders/') === 0; }).length;
        status('acc-status', 'Підвантажено: ' + nr + ' ' + plural(nr, 'запис', 'записи', 'записів') + ', ' + nm + ' ' + plural(nm, 'нагадування', 'нагадування', 'нагадувань') + '.');
      }, function (e) { status('acc-status', failMsg(e), true); });
    };
    rd.readAsText(file);
  });

  /* ---------- «Додати в журнал» за посиланням від Claude ----------
     /add#d=z.<base64url(deflate-raw(JSON))> або /add#d=j.<base64url(JSON)>, JSON — як у файлі резервної копії.
     Частина після # на сервер не йде. У базу нічого не пишемо без натискання «Додати».
     Беремо лише відомі поля запису й нагадування, решту відкидаємо. */
  var ADD_KEY = 'audi-add';
  var REC_KEYS = ['date', 'km', 'types', 'title', 'items', 'total', 'note', 'warn', 'svc', 'src', 'createdAt'];
  var ITEM_KEYS = ['n', 'c', 'p', 'pt', 's'];
  var REM_KEYS = ['title', 'date', 'km', 'note', 'done', 'src', 'createdAt'];
  function pick(o, keys) { var r = {}; keys.forEach(function (k) { if (o[k] !== undefined) r[k] = o[k]; }); return r; }
  function b64urlBytes(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
    var bin = atob(s), a = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return a;
  }
  function decodeAdd(raw) {
    return Promise.resolve().then(function () {
      var m = /^([zj])\.([A-Za-z0-9_-]+)$/.exec(raw || '');
      if (!m) throw new Error('bad');
      var bytes = b64urlBytes(m[2]);
      if (m[1] === 'j') return new TextDecoder().decode(bytes);
      if (typeof DecompressionStream === 'undefined') throw new Error('old');
      return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    }).then(function (txt) {
      var d = JSON.parse(txt), ok = /^[A-Za-z0-9_-]{1,64}$/;
      if (!d || d.app !== 'audi-a6') throw new Error('bad');
      var valid = function (r) { return r && ok.test(r.id || '') && typeof r.title === 'string' && r.title.trim(); };
      var recs = (Array.isArray(d.records) ? d.records : []).filter(valid).slice(0, 50).map(function (r) {
        var b = pick(r, REC_KEYS);
        if (Array.isArray(b.items)) b.items = b.items.filter(function (it) { return it && it.n; }).map(function (it) { return pick(it, ITEM_KEYS); });
        if (!Array.isArray(b.types) || !b.types.length) b.types = ['other'];
        b.src = b.src || 'claude'; b.id = r.id;
        return b;
      });
      var rems = (Array.isArray(d.reminders) ? d.reminders : []).filter(valid).slice(0, 50).map(function (r) {
        var b = pick(r, REM_KEYS); b.id = r.id; if (b.done === undefined) b.done = false; return b;
      });
      if (!recs.length && !rems.length) throw new Error('bad');
      return { records: recs, reminders: rems };
    });
  }
  function enterAdd() {
    var m = /(?:^|&)d=([^&]+)/.exec(location.hash.slice(1)), raw = m ? m[1] : null;
    if (raw) { try { sessionStorage.setItem(ADD_KEY, raw); } catch (e) { /* приватний режим */ } }
    else { try { raw = sessionStorage.getItem(ADD_KEY); } catch (e) { /* приватний режим */ } }
    if (!raw && S.add && S.add.done) { renderAdd(); return; }
    if (raw && S.add && S.add.raw === raw) { renderAdd(); return; }
    var mine = S.add = { raw: raw, data: null, err: raw ? '' : 'bad', done: false, busy: false };
    status('add-status', '');
    renderAdd();
    if (!raw) return;
    decodeAdd(raw).then(function (d) { if (S.add === mine) { mine.data = d; renderAdd(); } },
      function (e) { if (S.add === mine) { mine.err = e && e.message === 'old' ? 'old' : 'bad'; renderAdd(); } });
  }
  function addLabel(nr, nm) {
    var p = [];
    if (nr) p.push(nr + ' ' + plural(nr, 'запис', 'записи', 'записів'));
    if (nm) p.push(nm + ' ' + plural(nm, 'нагадування', 'нагадування', 'нагадувань'));
    return p.join(' і ');
  }
  function remCard(r) {
    return '<article class="rec"><div class="rec-headline"><div class="rec-meta"><span class="rec-date">' + esc(r.date ? fd(r.date) : 'без дати') + '</span>' +
      '<span class="rec-km">' + (isNum(r.km) ? esc(km(r.km)) : '') + '</span><span class="tags"><span class="tag">Нагадування</span></span></div>' +
      '<h3 class="rec-title">' + esc(r.title) + '</h3></div>' + (r.note ? '<p class="rec-note">' + esc(r.note) + '</p>' : '') + '</article>';
  }
  function renderAdd() {
    var a = S.add;
    if (!a) return;
    var list = $('add-list'), go = $('add-go');
    $('add-open').hidden = !a.done;
    $('add-cancel').hidden = a.done;
    $('add-signin').hidden = !((S.mode === 'out' || (viewer() && !S.user)) && a.data && !a.done);
    if (S.mode === 'noaccess') { setText('add-sub', 'Додавати в журнал можна після запрошення.'); list.innerHTML = ''; go.hidden = true; return; }
    go.hidden = true;
    if (a.done) { setText('add-sub', 'Готово. Записи вже в журналі.'); list.innerHTML = ''; return; }
    if (a.err) {
      setText('add-sub', a.err === 'old' ? 'Цей браузер не вміє розпакувати посилання. Оновіть iOS або відкрийте посилання в Safari.' : 'Посилання порожнє або пошкоджене. Попросіть Claude надіслати його ще раз.');
      list.innerHTML = ''; return;
    }
    if (!a.data) { setText('add-sub', 'Читаємо посилання…'); list.innerHTML = ''; return; }
    var d = a.data, have = {};
    (S.records || []).forEach(function (r) { have[r.id] = 1; });
    var upd = d.records.filter(function (r) { return have[r.id]; }).length;
    var lead = S.mode === 'out' || (viewer() && !S.user) ? 'Увійдіть, щоб додати в журнал.' : viewer() ? 'Додавати в журнал може лише власник.' : S.mode === 'loading' ? 'Перевіряємо вхід…' : 'Перевірте й натисніть «Додати».';
    setText('add-sub', lead + (upd ? ' ' + upd + ' ' + plural(upd, 'запис уже є', 'записи вже є', 'записів уже є') + ' в журналі — ' + plural(upd, 'його', 'їх', 'їх') + ' буде оновлено.' : ''));
    var recs = d.records.slice().sort(function (x, y) { return String(y.date || '').localeCompare(String(x.date || '')); });
    list.innerHTML = recs.map(function (r) { return recCard(r, { preview: true, noPhotos: true, badge: S.records ? (have[r.id] ? 'Оновить наявний' : 'Новий') : '' }); }).join('') + d.reminders.map(remCard).join('');
    if (S.mode === 'in') {
      go.hidden = false; go.disabled = !!a.busy;
      go.textContent = a.busy ? 'Додаємо…' : 'Додати ' + addLabel(d.records.length, d.reminders.length);
    }
  }
  $('add-go').addEventListener('click', function () {
    var a = S.add;
    if (!a || !a.data || a.busy || a.done || !S.db) return;
    a.busy = true; renderAdd(); status('add-status', '');
    var writes = [];
    a.data.records.forEach(function (r) { var b = Object.assign({}, r); delete b.id; writes.push(['records/' + r.id, b]); });
    a.data.reminders.forEach(function (r) { var b = Object.assign({}, r); delete b.id; writes.push(['reminders/' + r.id, b]); });
    var done = S.db.batchSet ? S.db.batchSet(writes) : Promise.all(writes.map(function (w) { return S.db.doc(w[0]).set(w[1]); }));
    done.then(function () {
      a.busy = false; a.done = true;
      try { sessionStorage.removeItem(ADD_KEY); } catch (e) { /* приватний режим */ }
      if (S.view === 'add') history.replaceState(null, '', '/add');
      status('add-status', 'Додано: ' + addLabel(a.data.records.length, a.data.reminders.length) + '.');
      renderAdd();
    }, function (e) { a.busy = false; renderAdd(); status('add-status', failMsg(e), true); });
  });
  $('add-cancel').addEventListener('click', function () {
    try { sessionStorage.removeItem(ADD_KEY); } catch (e) { /* приватний режим */ }
    S.add = null;
  });

  /* ---------- фільтри записів ---------- */
  document.querySelectorAll('[data-filter]').forEach(function (b) {
    b.addEventListener('click', function () {
      S.filter = b.getAttribute('data-filter');
      document.querySelectorAll('[data-filter]').forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
      renderRecords();
    });
  });

  /* ---------- делеговані кліки ---------- */
  var live = $('live');
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    if (!fabMenu.hidden && !t.closest('#fab-wrap')) closeFab();
    var si = t.closest('[data-signin]');
    if (si) { signIn(); return; }
    if (t.closest('[data-signout]')) { if (window.AudiAuth) window.AudiAuth.signOut(); return; }
    var act = t.closest('#oe-btn');
    if (act) { if (act.getAttribute('data-act') === 'leave') { if (window.AudiAuth && window.AudiAuth.leaveView) window.AudiAuth.leaveView(); } else signIn(); return; }
    var inv = t.closest('[data-inv-del]');
    if (inv && S.gdb) {
      if (!inv.classList.contains('arm')) {
        inv.classList.add('arm'); inv.textContent = 'Точно?';
        setTimeout(function () { if (inv.isConnected) { inv.classList.remove('arm'); inv.textContent = 'Прибрати'; } }, 4000);
        return;
      }
      inv.disabled = true;
      S.gdb.doc('audiInvites/' + inv.getAttribute('data-inv-del')).delete().then(null, function () { inv.disabled = false; inv.textContent = 'Не вдалося'; });
      return;
    }
    var info = t.closest('[data-info]');
    if (info) { openInfo(info.getAttribute('data-info'), info); return; }
    var back = t.closest('[data-back]');
    if (back && !ev.metaKey && !ev.ctrlKey) { ev.preventDefault(); goBack(back.getAttribute('data-back')); return; }
    var a = t.closest('a[href]');
    if (a && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !a.target && !a.hasAttribute('download')) {
      var href = a.getAttribute('href');
      if (href.charAt(0) === '/' && href.charAt(1) !== '/') {
        ev.preventDefault();
        if (a.closest('dialog')) { infoOpener = null; closeInfo(); }
        nav(href);
        return;
      }
      if (href.charAt(0) === '#' && href.length > 1) {
        var el = document.getElementById(href.slice(1)), v = viewOfEl(el);
        if (v && v !== S.view) { ev.preventDefault(); nav(PATH_OF[v] + href); return; }
      }
    }
    var phb = t.closest('[data-photos]');
    if (phb) { openPhotos(phb.getAttribute('data-photos'), phb); return; }
    var del = t.closest('[data-del]');
    if (del && S.db) {
      if (!del.classList.contains('arm')) {
        del.classList.add('arm'); del.textContent = 'Точно видалити?';
        setTimeout(function () { if (del.isConnected) { del.classList.remove('arm'); del.textContent = 'Видалити'; } }, 4000);
        return;
      }
      del.disabled = true;
      var path = del.getAttribute('data-del'), gone = path.indexOf('records/') === 0 ? photosOf(recById(path.slice(8))) : [];
      S.db.doc(path).delete().then(function () { dropPhotos(gone); }, function () { del.disabled = false; del.textContent = 'Не вдалося'; });
      return;
    }
    var code = t.closest('[data-code]');
    if (code) {
      var txt = code.getAttribute('data-code');
      var ok = function () { code.classList.add('done'); if (live) live.textContent = 'Скопійовано: ' + txt; setTimeout(function () { code.classList.remove('done'); }, 1500); };
      var pick = function () { try { var r = document.createRange(); r.selectNodeContents(code); var s = window.getSelection(); s.removeAllRanges(); s.addRange(r); if (live) live.textContent = 'Код виділено, скопіюйте вручну'; } catch (e) { /* без виділення */ } };
      try { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(ok, pick); else pick(); } catch (e) { pick(); }
    }
  });

  /* ---------- старт ---------- */
  buildChecks();
  route();
  renderAll();
  afterRefresh();
  checkUpdate();
  if (window.__audiAuth) onAuth(window.__audiAuth);
})();
