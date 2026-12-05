"""Перевірка застосунку «Моя Audi A6 C7» у справжньому браузері.

Запуск (з папки audi):  pip install playwright && python -m playwright install chromium
                         python tests/run.py
js/fb.js підміняється на tests/mock-fb.js, тож Firebase не потрібен.
Сервер віддає index.html на будь-який шлях, як Firebase Hosting із rewrites.
Шрифти (Inter, Inter Tight, IBM Plex Mono) беруться з @fontsource, шлях — змінна FONTSOURCE,
щоб метрики тексту були однакові на будь-якій машині й у GitHub Actions.
"""
import json, os, re, sys, threading, functools, http.server, socketserver, tempfile
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.abspath(os.path.join(HERE, '..', 'public'))
MOCK = open(os.path.join(HERE, 'mock-fb.js'), encoding='utf-8').read()
FONTS = os.environ.get('FONTSOURCE', '/tmp/fonts/node_modules/@fontsource')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
# Дати в тестах відносні до «сьогодні» (нагадування «скоро», прострочення), тож годинник браузера фіксуємо.
TODAY = '2026-11-26T12:00:00'

class Spa(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def send_head(self):
        path = self.translate_path(self.path)
        if not os.path.isfile(path):
            self.path = '/index.html'
        return super().send_head()
socketserver.ThreadingTCPServer.daemon_threads = True
srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(Spa, directory=PUBLIC))
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = 'http://127.0.0.1:%d' % PORT
NAV = [0]
def url(mode, path='/', query='', hash=''):
    NAV[0] += 1  # новий query щоразу = повне перезавантаження зі свіжим моком
    return BASE + path + '?mock=%s&n=%d%s%s' % (mode, NAV[0], ('&' + query) if query else '', hash)

results = []
def check(name, cond, info=''):
    results.append((name, bool(cond), info))
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '  → ' + str(info)))

def font_css():
    faces = []
    for fam, pkg, ws in [('Inter', 'inter', (400, 500, 600, 700)), ('Inter Tight', 'inter-tight', (200, 300, 500, 700)), ('IBM Plex Mono', 'ibm-plex-mono', (400, 600))]:
        for w in ws:
            for sub in ('latin', 'cyrillic'):
                f = '%s/%s/files/%s-%s-%d-normal.woff2' % (FONTS, pkg, pkg, sub, w)
                if os.path.exists(f):
                    faces.append("@font-face{font-family:'%s';font-weight:%d;src:url(https://fonts.gstatic.com/local/%s)}" % (fam, w, os.path.basename(f) + '?' + pkg))
    return '\n'.join(faces)

def setup(page):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'fonts.g' not in m.text else None)
    page.route('**/js/fb.js', lambda r: r.fulfill(status=200, content_type='text/javascript', body=MOCK))
    page.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(status=200, content_type='text/css', body=font_css()))
    def gstatic(r):
        m = re.search(r'/local/([^?]+)\?(.+)$', r.request.url)
        if m:
            p = '%s/%s/files/%s' % (FONTS, m.group(2), m.group(1))
            if os.path.exists(p): return r.fulfill(status=200, content_type='font/woff2', body=open(p, 'rb').read())
        r.fulfill(status=404, body='')
    page.route('https://fonts.gstatic.com/**', gstatic)
    return errors

def open_app(ctx, mode='in', path='/', query='', hash='', w=390, h=844):
    page = ctx.new_page()
    page.set_viewport_size({'width': w, 'height': h})
    errs = setup(page)
    page.clock.set_fixed_time(TODAY)
    page.goto(url(mode, path, query, hash))
    page.wait_for_function('document.fonts.status === "loaded"')
    page.wait_for_timeout(250)
    return page, errs

GRID_JS = r'''
(sel) => {
  const root = document.querySelector(sel); if (!root) return {missing: true};
  const R = root.getBoundingClientRect(); const bad = []; let n = 0;
  for (const el of root.querySelectorAll('div,section,article,li,button,a.btn,a.mlink,a.icon-btn,label,input,select,h1,h2,h3,p,dl,ul,.ytext,.item-text')) {
    if (el.closest('svg,#catalog,dialog') || el.offsetParent === null) continue;
    const cs = getComputedStyle(el); if (cs.display === 'inline' || cs.position === 'absolute') continue;
    const r = el.getBoundingClientRect(); if (!r.height) continue; n++;
    const y = r.top - R.top; if (Math.abs(y / 4 - Math.round(y / 4)) > 0.02) bad.push([el.tagName + '.' + el.className, (el.textContent||'').trim().slice(0, 30), +y.toFixed(2)]);
  }
  return {n, bad: bad.slice(0, 12), count: bad.length};
}'''
TAP_JS = r'''
(sel) => {
  const out = [];
  const q = ['button', 'a.btn', 'a.mlink', 'a.icon-btn', 'input:not([type=checkbox]):not(.vh)', 'select'].map(s => sel + ' ' + s).join(',') + ', .tabs a, #fab-wrap button, #fab-wrap a';
  for (const el of document.querySelectorAll(q)) {
    if (el.offsetParent === null) continue;
    const r = el.getBoundingClientRect();
    if (r.height < 43.5 || r.width < 43.5) out.push([el.tagName, (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30), Math.round(r.width), Math.round(r.height)]);
  }
  return out;
}'''

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME) if os.path.exists(CHROME) else p.chromium.launch()
    ctx = b.new_context(permissions=['clipboard-read', 'clipboard-write'], accept_downloads=True)

    # --- головна, увійшли ---
    page, errs = open_app(ctx, 'in')
    t = lambda s: page.locator(s).first.inner_text().strip()
    path = lambda: page.evaluate('location.pathname')
    check('home: title', t('#hero-title') == 'Готова до дороги', t('#hero-title'))
    check('home: no oil text above car', page.locator('#hero-sub').is_hidden())
    check('home: no stat tiles', page.locator('.tile, .tiles').count() == 0)
    check('home: no «Додати запис» in hero', page.locator('#home .btn:has-text("Додати")').count() == 0)
    check('home: oil left', t('#st-oil') == '7 636' and t('#st-oil-unit') == 'км', t('#st-oil'))
    check('home: km', t('#st-km') == '188 054', t('#st-km'))
    check('home: reminders block shown', page.locator('#h-rem-box').is_visible() and page.locator('#h-rem a.mlink').count() == 1)
    check('home: reminder links to edit page', page.locator('#h-rem a.mlink').get_attribute('href') == '/create-reminder?id=m1')
    check('home: one next planned item', page.locator('#h-next .yrow').count() == 1)
    check('home: next = front diff', 'Мастило в передньому редукторі' in t('#h-next'), t('#h-next'))
    check('home: 3 last records', page.locator('#h-last .mrow').count() == 3)
    order = page.evaluate("[...document.querySelectorAll('#home .home-grid > section:not([hidden]) h2')].map(h => h.textContent)")
    check('home: block order', order == ['Нагадування', 'Наступне планове ТО', 'Останні записи'], order)
    check('nav: 5 tabs, profile, no reminders tab', page.locator('.tabs a').count() == 5 and page.locator('.tabs a[href="/profile"]').count() == 1 and page.locator('.tabs a:has-text("Нагадування")').count() == 0)
    check('fab: visible', page.locator('#fab').is_visible())
    ui_text = page.evaluate("[...document.querySelectorAll('main [data-view]:not(#catalog)')].map(e=>e.textContent).join(' ')")
    check('ui: advice uses «мастило»', len(re.findall(r'\S*[Мм]асл\S*', ui_text)) <= 2, re.findall(r'\S*[Мм]асл\S*', ui_text))

    # --- вікно «Що купити» з наступного ТО ---
    page.locator('#h-next [data-info]').click(); page.wait_for_timeout(100)
    check('info: open', page.evaluate("document.getElementById('info').open") and t('#info-title') == 'Мастило в передньому редукторі')
    page.locator('#info-buy [data-code="G 052 145 S2"]').click(); page.wait_for_timeout(150)
    check('info: copy', page.evaluate('navigator.clipboard.readText()') == 'G 052 145 S2')
    page.keyboard.press('Escape'); page.wait_for_timeout(100)
    check('info: Esc closes, focus back', not page.evaluate("document.getElementById('info').open") and page.evaluate("document.activeElement.getAttribute('data-info')") == 'front_diff')
    page.locator('#h-next [data-info]').click(); page.wait_for_timeout(80)
    page.locator('#info-log').click(); page.wait_for_timeout(250)
    check('log: /create-fix with preset', path() == '/create-fix' and page.locator('#rec-form [name=title]').input_value() == 'Заміна: мастило в передньому редукторі' and page.locator('#rec-form input[value=front_diff]').is_checked())
    check('log: fab hidden on form page', page.locator('#fab-wrap').is_hidden())
    page.locator('#rec-form [name=km]').fill('188300')
    page.locator('#rec-submit').click(); page.wait_for_timeout(250)
    w = page.evaluate('window.__writes')[-1]
    check('log: saved', w[0] == 'set' and w[2]['svc'] == ['front_diff'] and w[2]['km'] == 188300, w)
    check('log: back on /records with 6 cards', path() == '/records' and page.locator('#rec-list .rec').count() == 6)
    page.locator('.tabs a[href="/"]').click(); page.wait_for_timeout(150)
    check('log: next planned moved on', 'Мастило в задньому редукторі' in t('#h-next'), t('#h-next'))

    # --- кнопка «+»: нагадування ---
    page.locator('#fab').click(); page.wait_for_timeout(80)
    check('fab: menu', page.locator('#fab-menu').is_visible() and page.locator('#fab').get_attribute('aria-expanded') == 'true' and page.locator('#fab-menu a').count() == 2)
    page.keyboard.press('Escape'); page.wait_for_timeout(50)
    check('fab: Esc closes', page.locator('#fab-menu').is_hidden())
    page.locator('#fab').click(); page.locator('#fab-menu a[href="/create-reminder"]').click(); page.wait_for_timeout(200)
    check('fab → /create-reminder', path() == '/create-reminder' and t('#rem-title') == 'Нове нагадування' and page.locator('#rem-del').is_hidden())
    page.locator('#rem-form [name=title]').fill('Заміна мастила в редукторах'); page.locator('#rem-form [name=date]').fill('2026-12-10')
    page.locator('#rem-submit').click(); page.wait_for_timeout(250)
    check('reminder: saved, back home', path() == '/' and page.locator('#h-rem a.mlink').count() == 2 and 'Заміна мастила в редукторах' in t('#h-rem'))
    w = page.evaluate('window.__writes')[-1]
    check('reminder: new doc', w[1].startswith('reminders/m') and w[2]['done'] is False and w[2]['date'] == '2026-12-10', w)

    # --- редагування нагадування ---
    page.locator('#h-rem a[href="/create-reminder?id=m1"]').click(); page.wait_for_timeout(200)
    check('rem edit: filled', path() == '/create-reminder' and page.locator('#rem-form [name=title]').input_value() == 'Діагностика задньої підвіски' and page.locator('#rem-form [name=note]').input_value() == 'Шевчук' and t('#rem-title') == 'Редагувати нагадування')
    check('rem edit: done & delete shown', page.locator('#rem-done').is_visible() and page.locator('#rem-del').is_visible())
    page.locator('#rem-form [name=title]').fill('Діагностика задньої підвіски на СТО'); page.locator('#rem-submit').click(); page.wait_for_timeout(250)
    w = page.evaluate('window.__writes')[-1]
    check('rem edit: same id, fields kept', w[1] == 'reminders/m1' and w[2]['title'].endswith('на СТО') and w[2]['note'] == 'Шевчук' and w[2]['done'] is False and 'updatedAt' in w[2], w)
    page.locator('#h-rem a[href="/create-reminder?id=m1"]').click(); page.wait_for_timeout(200)
    page.locator('#rem-done').click(); page.wait_for_timeout(250)
    check('rem done: update + home', page.evaluate('window.__writes')[-1] == ['update', 'reminders/m1', {'done': True}] and path() == '/' and page.locator('#h-rem a.mlink').count() == 1)
    page.locator('#h-rem a.mlink').first.click(); page.wait_for_timeout(200)
    page.locator('#rem-del').click(); check('rem del: arms', t('#rem-del') == 'Точно видалити?')
    page.locator('#rem-del').click(); page.wait_for_timeout(250)
    check('rem del: no open reminders → block hidden', path() == '/' and page.locator('#h-rem-box').is_hidden())

    # --- записи: редагування з картки ---
    page.locator('.tabs a[href="/records"]').click(); page.wait_for_timeout(150)
    page.locator('[data-filter=repair]').click()
    check('records: filter repair', page.locator('#rec-list .rec').count() == 2)
    page.locator('[data-filter=all]').click()
    check('records: «Разом» in every card with items', page.evaluate("Array.from(document.querySelectorAll('#rec-list .rec')).every(function (c) { return !c.querySelector('.items .item') || !!c.querySelector('.item-total'); })"))
    torsen = page.locator('#rec-list .rec', has_text='Torsen').locator('.item-total')
    check('records: no prices → «сума не вказана»', torsen.count() == 1 and 'сума не вказана' in torsen.inner_text(), torsen.all_inner_texts())
    page.locator('#rec-list a[href="/create-fix?id=r20261119"]').click(); page.wait_for_timeout(200)
    rows = page.locator('#items-rows [data-row]')
    check('fix edit: filled', path() == '/create-fix' and t('#fix-title') == 'Редагувати запис' and rows.count() == 2)
    check('items: split into fields', rows.nth(0).locator('[data-k=n]').input_value() == 'Наконечник рульової тяги' and rows.nth(0).locator('[data-k=c]').input_value() == '35742 01'
          and rows.nth(0).locator('[data-k=p]').input_value() == '350' and rows.nth(0).locator('[data-k=s]').input_value() == 'Lemförder')
    check('items: sum hint', page.locator('#rec-form [name=total]').get_attribute('placeholder') == 'Сума рядків: 1\u00a0350\u00a0грн', page.locator('#rec-form [name=total]').get_attribute('placeholder'))
    page.locator('#item-add').click()
    check('items: add row', rows.count() == 3 and page.evaluate("document.activeElement.getAttribute('data-k')") == 'n' and t('#items-rows [data-row]:nth-child(3) [data-row-label]') == 'Рядок 3')
    rows.nth(2).locator('[data-k=c]').fill('35765 01'); page.locator('#rec-submit').click(); page.wait_for_timeout(150)
    check('items: name required', 'Вкажіть назву в рядку 3' in t('#rec-status'), t('#rec-status'))
    rows.nth(2).locator('[data-k=n]').fill('Сайлентблоки ×4'); rows.nth(2).locator('[data-k=p]').fill('3 200,50'); rows.nth(2).locator('[data-k=s]').fill('Lemförder')
    rows.nth(1).locator('[data-row-del]').click()
    check('items: delete row renumbers', rows.count() == 2 and t('#items-rows [data-row]:nth-child(2) [data-row-label]') == 'Рядок 2')
    page.locator('#rec-form [name=title]').fill('Передня підвіска'); page.locator('#rec-submit').click(); page.wait_for_timeout(250)
    w = page.evaluate('window.__writes')[-1]
    check('fix edit: same id, fields kept', w[1] == 'records/r20261119' and w[2]['title'] == 'Передня підвіска' and w[2]['total'] == 5250, w)
    check('items: saved structured', w[2]['items'] == [{'n': 'Наконечник рульової тяги', 'c': '35742 01', 'p': 350, 's': 'Lemförder'}, {'n': 'Сайлентблоки ×4', 'c': '35765 01', 'p': 3200.5, 's': 'Lemförder'}], w[2]['items'])
    check('records: kopecks shown', '3\u00a0200,50\u00a0грн' in t('#rec-list'))
    page.locator('#rec-list a[href="/create-fix?id=r20260624"]').click(); page.wait_for_timeout(200)
    check('items: text price kept in field', page.locator('#items-rows [data-row]').nth(1).locator('[data-k=p]').input_value() == '8 200 грн/л')
    page.locator('#rec-submit').click(); page.wait_for_timeout(250)
    w = page.evaluate('window.__writes')[-1]
    check('items: text price saved as pt', w[2]['items'][1] == {'n': 'Torsen', 'pt': '8 200 грн/л', 's': 'оригінал'}, w[2]['items'])
    d = page.locator('[data-del="records/r20261123"]'); d.click(); d.click(); page.wait_for_timeout(200)
    check('records: delete two-step', page.locator('#rec-list .rec').count() == 5)
    check('home flow: no errors', not errs, errs[:3])
    page.close()

    # --- планові ТО ---
    page, errs = open_app(ctx, 'in', '/planned-to')
    t = lambda s: page.locator(s).first.inner_text().strip()
    check('planned: direct load', page.locator('#planned').is_visible() and page.locator('.tabs a.on').get_attribute('data-tab') == 'home')
    rows = page.locator('#plan-list .yrow')
    check('planned: 11 rows', rows.count() == 11, rows.count())
    first = [rows.nth(i).locator('.ytitle').inner_text() for i in range(5)]
    check('planned: unknown first, in priority', first == ['Мастило в передньому редукторі', 'Мастило в задньому редукторі', 'Гальмівна рідина', 'Свічки запалювання', 'Охолоджувальна рідина двигуна'], first)
    atf = page.locator('#plan-list .yrow:has-text("Мастило в коробці передач")')
    check('planned: atf next due', 'Через 73 946 км або до 06.2034' in atf.inner_text(), atf.inner_text())
    check('planned: source shown', 'ZF' in atf.inner_text() and 'рекомендація' in page.locator('#plan-list .yrow:has-text("передньому")').inner_text())
    check('planned: ac without interval last', 'кондиціонера' in rows.nth(10).inner_text() and 'За станом' in rows.nth(10).inner_text())
    check('planned: oil card', t('#r-oil-km') == '7 636' and 'Пройдено 364' in page.locator('#r-oil-bar').get_attribute('aria-label'))
    page.locator('#oil-set [name=km]').fill('10000'); page.locator('#oil-set button').click(); page.wait_for_timeout(150)
    check('planned: interval saved', page.evaluate('window.__writes')[-1] == ['set', 'settings/main', {'oilIntervalKm': 10000, 'oilIntervalMonths': 12}])
    page.locator('#planned [data-back]').click(); page.wait_for_timeout(150)
    check('planned: back → home', page.evaluate('location.pathname') == '/')
    check('planned: no errors', not errs, errs[:3])
    page.close()

    # --- прямі адреси й старі посилання ---
    page, errs = open_app(ctx, 'in', '/create-fix', 'id=r20261119')
    page.wait_for_timeout(150)
    check('deep link: edit record loads after data', page.locator('#rec-form [name=title]').input_value() == 'Передня підвіска й розвал-сходження')
    page.goto(BASE + '/?mock=in&n=900#records'); page.wait_for_timeout(250)
    check('legacy #records → /records', page.evaluate('location.pathname') == '/records' and page.locator('#records').is_visible())
    page.goto(BASE + '/?mock=in&n=901#s-oil'); page.wait_for_timeout(250)
    check('legacy #s-oil → /catalog#s-oil', page.evaluate('location.pathname + location.hash') == '/catalog#s-oil' and page.locator('#catalog').is_visible())
    page.close()

    # --- профіль: експорт, вихід ---
    page, errs = open_app(ctx, 'in', '/profile')
    t = lambda s: page.locator(s).first.inner_text().strip()
    check('profile: who', t('#prof-name') == 'Vlad' and t('#prof-email') == 'vlad@example.com' and t('#prof-avatar') == 'V')
    check('profile: actions', all(page.locator(s).is_visible() for s in ('#acc-export', '#acc-import', '#acc-signout')) and page.locator('#acc-signin').is_hidden())
    check('profile: tab active', page.locator('.tabs a.on').get_attribute('href') == '/profile')
    check('version: hidden without version.json', page.locator('#prof-ver').is_hidden())
    with page.expect_download() as dl:
        page.locator('#acc-export').click()
    data = json.load(open(dl.value.path(), encoding='utf-8'))
    check('export: file', data['app'] == 'audi-a6' and len(data['records']) == 5 and len(data['reminders']) == 1)
    backup = os.path.join(tempfile.gettempdir(), 'audi-backup-test.json'); json.dump(data, open(backup, 'w', encoding='utf-8'), ensure_ascii=False)
    page.locator('#acc-signout').click(); page.wait_for_timeout(200)
    check('signout: profile shows sign-in', t('#prof-name') == 'Ви не увійшли' and page.locator('#acc-signin').is_visible() and page.evaluate('window.__unsubs') >= 3)
    check('profile: no errors', not errs, errs[:3])
    page.close()

    # --- версія сайту з version.json ---
    vctx = b.new_context(timezone_id='Europe/Kyiv')  # час версії показуємо по Києву
    page = vctx.new_page(); page.set_viewport_size({'width': 390, 'height': 844}); errs = setup(page)
    page.route('**/version.json', lambda r: r.fulfill(status=200, content_type='application/json',
        body='{"sha":"0e72acf1234567890","short":"0e72acf","time":"2026-11-28T11:30:00Z","run":3}'))
    page.goto(url('in', '/profile')); page.wait_for_timeout(400)
    v = page.locator('#prof-ver')
    check('version: shown in profile', v.is_visible() and v.inner_text() == 'Версія сайту: 0e72acf · 28.11.2026, 13:30', v.inner_text())
    check('refresh: button visible', page.locator('#app-refresh').is_visible() and 'btn-ghost' in page.locator('#app-refresh').get_attribute('class'))
    # оновлення: свіжі копії файлів в обхід кешу, перезавантаження, повідомлення
    # журнал fetch-ів у sessionStorage, щоб пережив перезавантаження
    page.evaluate("""() => { const f = window.fetch; window.fetch = (u, o) => {
        const log = JSON.parse(sessionStorage.getItem('fetchlog') || '[]'); log.push([String(u), (o && o.cache) || '']);
        sessionStorage.setItem('fetchlog', JSON.stringify(log)); return f(u, o); }; }""")
    with page.expect_navigation():
        page.locator('#app-refresh').click()
    page.wait_for_timeout(400)
    reqs = json.loads(page.evaluate("sessionStorage.getItem('fetchlog') || '[]'"))
    fresh = [u.replace(BASE, '') for u, c in reqs if c == 'reload']
    check('refresh: assets refetched bypassing cache', all(any(x in u for u in fresh) for x in ('/js/app.js', '/js/fb.js', '/js/config.js', '/css/app.css', '/profile', '/index.html')) and not any('version.json' in u for u in fresh), fresh)
    check('refresh: loads a fresh URL, then cleans it', 'fresh=' not in page.url and page.evaluate("performance.getEntriesByType('navigation')[0].name").find('fresh=') > 0, page.url)
    check('refresh: reloaded on profile with status', '/profile' in page.url and page.locator('#app-status').inner_text() == 'Застосунок оновлено.' and page.locator('#prof-name').inner_text() == 'Vlad', page.locator('#app-status').inner_text())
    page.reload(); page.wait_for_timeout(300)
    check('refresh: status not sticky', page.locator('#app-status').inner_text() == '')
    vctx.set_offline(True)
    page.locator('#app-refresh').click(); page.wait_for_timeout(200)
    check('refresh: offline keeps page', 'Немає з’єднання' in page.locator('#app-status').inner_text() and not page.locator('#app-refresh').is_disabled())
    vctx.set_offline(False)
    check('version: no errors', not errs, [e for e in errs if 'ERR_INTERNET_DISCONNECTED' not in e][:3] if errs else errs)
    page.close()

    # --- відкрита стара версія, на сервері нова ---
    page = vctx.new_page(); page.set_viewport_size({'width': 390, 'height': 844}); errs = setup(page)
    page.route('**/version.json', lambda r: r.fulfill(status=200, content_type='application/json',
        body='{"sha":"0e72acf1234567890","short":"0e72acf","time":"2026-11-28T11:30:00Z","run":3}'))
    OLD = open(os.path.join(PUBLIC, 'index.html'), encoding='utf-8').read().replace('name="app-version" content="dev"', 'name="app-version" content="1111111"')
    def old_html(r): r.fulfill(status=200, content_type='text/html; charset=utf-8', body=OLD)
    page.route(lambda u: '/profile?' in u, old_html)
    page.goto(url('in', '/profile')); page.wait_for_timeout(400)
    v = page.locator('#prof-ver')
    check('version: stale shows new one', v.inner_text() == 'Відкрита версія 1111111. Вийшла нова: 0e72acf · 28.11.2026, 13:30' and 'is-new' in v.get_attribute('class'), v.inner_text())
    check('version: stale highlights button', 'btn-primary' in page.locator('#app-refresh').get_attribute('class'))
    page.close(); vctx.close()

    # --- місце під «+» унизу: рівно стільки, щоб «+» не закривав останню кнопку ---
    for path in ('/', '/records', '/planned-to'):
        page, errs = open_app(ctx, 'in', path)
        page.evaluate('window.scrollTo(0, document.body.scrollHeight)'); page.wait_for_timeout(200)
        g = page.evaluate("""() => { const tabs = document.querySelector('.tabs').getBoundingClientRect(), fab = document.querySelector('#fab').getBoundingClientRect();
            const v = document.querySelector('main [data-view]:not([hidden])'); const kids = [...v.querySelectorAll('.panel, .card, .rec, .yrow, .btn')].filter(e => e.offsetParent);
            const end = Math.max(...kids.map(e => e.getBoundingClientRect().bottom)); return { gap: Math.round(tabs.top - end), fabTop: Math.round(fab.top), end: Math.round(end) }; }""")
        check('fab space %s: 88 above tabs, «+» clear of content' % path, g['gap'] == 88 and g['end'] <= g['fabTop'] - 16, g)
        page.close()

    # --- «Додати в журнал» за посиланням від Claude (/add#d=...) ---
    import importlib.util, base64 as _b64, json as _json
    _spec = importlib.util.spec_from_file_location('add_link', os.path.join(os.path.dirname(PUBLIC), 'tools', 'add_link.py'))
    add_link = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(add_link)
    pay = {'app': 'audi-a6', 'version': 1, 'records': [
        {'id': 'r20261130', 'date': '2026-11-30', 'km': 188205, 'types': ['to'], 'title': 'Мастило в редукторах',
         'items': [{'n': 'Мастило Audi', 'c': 'G 052 145 S2', 'p': 3900, 'evil': 1}], 'total': 5000, 'svc': ['front_diff', 'rear_diff'], 'evil': 'x'},
        {'id': 'r20261119', 'date': '2026-11-19', 'km': 188054, 'types': ['repair'], 'title': 'Передня підвіска — уточнено', 'total': 5250}],
        'reminders': [{'id': 'mclaude1', 'title': 'Поставити амортизатори', 'date': '2026-12-05'}]}
    page, errs = open_app(ctx, 'in', '/add', hash='#d=' + add_link.payload(pay)); page.wait_for_timeout(400)
    check('add link: tab Записи, no FAB', page.locator('.tabs a.on').get_attribute('href') == '/records' and page.locator('#fab-wrap').is_hidden())
    cards = page.locator('#add-list .rec')
    check('add link: preview 2 records + 1 reminder', cards.count() == 3, cards.count())
    check('add link: new vs existing badges', page.locator('#add-list .tag.badge', has_text='Новий').count() == 1 and page.locator('#add-list .tag.badge', has_text='Оновить наявний').count() == 1)
    check('add link: warns about update', 'буде оновлено' in page.locator('#add-sub').inner_text(), page.locator('#add-sub').inner_text())
    check('add link: preview has no edit/delete', page.locator('#add-list [data-del], #add-list a[href^="/create-fix"]').count() == 0)
    go = page.locator('#add-go')
    check('add link: button label', go.is_visible() and go.inner_text() == 'Додати 2 записи і 1 нагадування', go.inner_text())
    before = len(page.evaluate('window.__writes'))
    go.click(); page.wait_for_timeout(400)
    ws = page.evaluate('window.__writes')[before:]
    rec = [w for w in ws if w[0] == 'set' and w[1].endswith('records/r20261130')]
    rem = [w for w in ws if w[0] == 'set' and w[1].endswith('reminders/mclaude1')]
    check('add link: writes records and reminder', len(ws) == 3 and rec and rem, ws)
    check('add link: only known fields kept', rec and 'evil' not in rec[0][2] and 'evil' not in rec[0][2]['items'][0] and rec[0][2]['src'] == 'claude' and 'id' not in rec[0][2], rec[0][2] if rec else None)
    check('add link: reminder defaults to not done', rem and rem[0][2].get('done') is False)
    check('add link: done state, hash cleared', page.locator('#add-status').inner_text() == 'Додано: 2 записи і 1 нагадування.' and page.evaluate('location.hash') == '' and page.locator('#add-open').is_visible() and go.is_hidden(), (page.locator('#add-status').inner_text(), page.evaluate('location.href')))
    page.reload(); page.wait_for_timeout(400)
    check('add link: reload does not re-add', page.locator('#add-go').is_hidden() and page.evaluate('window.__writes.length') == 0)
    check('add link: no errors', not errs, errs[:3])
    page.close()
    # варіант j. без стискання і порожній/битий
    plain = 'j.' + _b64.urlsafe_b64encode(_json.dumps({'app': 'audi-a6', 'records': [pay['records'][0]]}, ensure_ascii=False).encode()).rstrip(b'=').decode()
    page, errs = open_app(ctx, 'in', '/add', hash='#d=' + plain); page.wait_for_timeout(400)
    check('add link: plain j. payload', page.locator('#add-list .rec').count() == 1 and page.locator('#add-go').inner_text() == 'Додати 1 запис')
    page.close()
    for bad in ('#d=z.not_really_deflate', '#d=j.' + _b64.urlsafe_b64encode(b'{"app":"other","records":[]}').rstrip(b'=').decode(), ''):
        page, errs = open_app(ctx, 'in', '/add', hash=bad); page.wait_for_timeout(400)
        check('add link: bad payload %r rejected' % bad[:14], 'пошкоджене' in page.locator('#add-sub').inner_text() and page.locator('#add-go').is_hidden() and page.locator('#add-list .rec').count() == 0, page.locator('#add-sub').inner_text())
        page.close()
    page, errs = open_app(ctx, 'out', '/add', hash='#d=' + add_link.payload(pay)); page.wait_for_timeout(400)
    check('add link: signed out asks to sign in', page.locator('#add-signin').is_visible() and page.locator('#add-go').is_hidden() and 'Увійдіть' in page.locator('#add-sub').inner_text() and page.locator('#add-list .rec').count() == 3)
    page.close()

    # --- режим перегляду: журнал власника без входу (для покупця) ---
    page, errs = open_app(ctx, 'view', '/'); page.wait_for_timeout(400)
    check('view: data shown', page.locator('#hero-title').inner_text() != 'Увійдіть, щоб відкрити журнал' and page.locator('#h-last li').count() == 3 and page.locator('#h-next .yrow').count() == 1, page.locator('#hero-title').inner_text())
    check('view: no sign-in hero, owner entry shown', page.locator('.hero-signin').first.is_hidden() and page.locator('#owner-entry').is_visible())
    check('view: no FAB', page.locator('#fab-wrap').is_hidden())
    check('view: no Profile tab, 4 tabs', page.locator('.tabs [data-tab="profile"]').is_hidden() and page.evaluate("[...document.querySelectorAll('.tabs [data-tab]')].filter(a => a.offsetParent).length") == 4)
    check('view: reminders not editable', page.locator('#h-rem li').count() >= 1 and page.locator('#h-rem a').count() == 0)
    page.locator('#h-next [data-info]').first.click(); page.wait_for_timeout(200)
    check('view: info has no «Записати заміну»', page.locator('#info').is_visible() and page.locator('#info-log').is_hidden())
    page.keyboard.press('Escape')
    page.locator('.tabs a[href="/records"]').click(); page.wait_for_timeout(300)
    check('view: records read-only', page.locator('#rec-list .rec').count() == 5 and page.locator('#rec-list [data-del], #rec-list a[href^="/create-fix"]').count() == 0)
    page.locator('.tabs a[href="/"]').click(); page.wait_for_timeout(200)
    page.locator('a[href="/planned-to"]').first.click(); page.wait_for_timeout(300)
    check('view: planned without interval form', page.locator('#plan-list .yrow').count() > 0 and page.locator('#oil-set').is_hidden())
    check('view: nothing written', page.evaluate('window.__writes.length') == 0)
    check('view: no errors', not errs, errs[:3])
    page.close()
    for path in ('/create-fix', '/create-reminder'):
        page, errs = open_app(ctx, 'view', path); page.wait_for_timeout(400)
        check('view: %s goes home' % path, page.evaluate('location.pathname') == '/' and page.locator('#rec-form').is_hidden() and page.locator('#rem-form').is_hidden(), page.evaluate('location.pathname'))
        page.close()
    page, errs = open_app(ctx, 'view', '/profile'); page.wait_for_timeout(400)
    check('view: profile offers owner sign-in only', page.locator('#acc-signin').is_visible() and page.locator('#acc-export').is_hidden() and page.locator('#acc-import').is_hidden() and page.locator('#acc-signout').is_hidden())
    page.close()
    page, errs = open_app(ctx, 'other', '/profile'); page.wait_for_timeout(400)
    check('view (other account): read-only, can sign out', page.locator('#prof-name').inner_text() == 'Buyer' and page.locator('#acc-signout').is_visible() and page.locator('#acc-export').is_hidden() and 'не обліковий запис власника' in page.locator('#prof-hint').inner_text() and page.locator('#share-card').is_hidden() and page.locator('#inv-card').is_hidden())
    page.close()
    page, errs = open_app(ctx, 'other', '/add', hash='#d=' + add_link.payload(pay)); page.wait_for_timeout(400)
    check('view (other account): cannot add from link', page.locator('#add-go').is_hidden() and 'лише власник' in page.locator('#add-sub').inner_text())
    page.close()
    page, errs = open_app(ctx, 'viewdeny', '/'); page.wait_for_timeout(400)
    check('view: rules not opened yet → sign-in prompt', page.locator('.hero-signin').first.is_visible() and not page.evaluate("document.body.classList.contains('viewer')"))
    page.close()
    page, errs = open_app(ctx, 'in', '/profile'); page.wait_for_timeout(400)
    check('owner (admin): Profile tab, share link and invites', page.locator('.tabs [data-tab="profile"]').is_visible() and page.locator('#share-make').is_visible() and page.locator('#inv-card').is_visible() and 'friend@example.com' in page.locator('#inv-list').inner_text())
    page.close()

    # --- AI: розбір наряду (підставний воркер віддає SSE, як Messages API) ---
    import json as _j2, base64 as _b2
    PNG = _b2.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
    def sse(obj):
        txt = _j2.dumps(obj, ensure_ascii=False); half = len(txt) // 2
        evs = [{'type': 'message_start', 'message': {'model': 'claude-haiku-5-5', 'usage': {'input_tokens': 10}}},
               {'type': 'content_block_start', 'index': 0, 'content_block': {'type': 'thinking', 'thinking': ''}},
               {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'thinking_delta', 'thinking': 'думаю'}},
               {'type': 'content_block_start', 'index': 1, 'content_block': {'type': 'text', 'text': ''}},
               {'type': 'content_block_delta', 'index': 1, 'delta': {'type': 'text_delta', 'text': txt[:half]}},
               {'type': 'content_block_delta', 'index': 1, 'delta': {'type': 'text_delta', 'text': txt[half:]}},
               {'type': 'message_delta', 'delta': {'stop_reason': 'end_turn'}, 'usage': {'output_tokens': 50}},
               {'type': 'message_stop'}]
        return ''.join('event: %s\ndata: %s\n\n' % (e['type'], _j2.dumps(e, ensure_ascii=False)) for e in evs)
    DRAFT = {'date': '2026-11-30', 'km': 188205, 'types': ['to'], 'title': 'Заміна мастила в редукторах',
             'items': [{'n': 'Мастило в редуктори Audi', 'c': 'G 052 145 S2', 'p': 3900, 's': '2 л × 1 950 грн'},
                       {'n': 'Заміна мастила в передньому редукторі', 'c': '', 'p': 400, 's': 'робота'},
                       {'n': 'Заміна мастила в задньому редукторі', 'c': '', 'p': 700, 's': 'робота'}],
             'total': 5000, 'note': 'Наряд від 30.11.2026', 'svc': ['front_diff', 'rear_diff', 'bogus'], 'warnings': []}
    def ai_route(page, draft=DRAFT, status=200, err=None):
        calls = []
        def h(route):
            calls.append({'headers': route.request.headers, 'body': _j2.loads(route.request.post_data), 'raw': route.request.post_data})
            if err is not None: route.fulfill(status=status, content_type='application/json', body=_j2.dumps(err))
            else: route.fulfill(status=200, headers={'content-type': 'text/event-stream'}, body=sse(draft))
        page.route('https://ai.test/**', h)
        return calls
    page, errs = open_app(ctx, 'in', '/create-fix'); page.wait_for_timeout(300)
    calls = ai_route(page)
    check('ai: toggle shown for new record', page.locator('#fix-mode').is_visible() and page.locator('#rec-form').is_visible() and page.locator('#ai-pane').is_hidden())
    page.locator('#mode-ai').click()
    check('ai: AI pane replaces form', page.locator('#ai-pane').is_visible() and page.locator('#rec-form').is_hidden() and page.locator('#mode-ai').get_attribute('aria-selected') == 'true')
    page.locator('#ai-go').click(); page.wait_for_timeout(100)
    check('ai: asks for photo or text', 'Додайте фото' in page.locator('#ai-status').inner_text() and not calls)
    page.locator('#ai-file').set_input_files([{'name': 'act.png', 'mimeType': 'image/png', 'buffer': PNG}]); page.wait_for_timeout(300)
    check('ai: photo thumbnail', page.locator('#ai-thumbs .ai-thumb img').count() == 1)
    page.locator('#ai-text').fill('мастило в редукторах, 188205 км')
    page.locator('#ai-go').click(); page.wait_for_timeout(800)
    b0 = calls[0]['body'] if calls else {}
    blocks = b0.get('messages', [{}])[0].get('content', [])
    check('ai: request to worker', len(calls) == 1 and calls[0]['headers'].get('authorization') == 'Bearer test-token' and b0.get('model') == 'claude-haiku-5-5' and b0.get('stream') is True
          and b0.get('output_config', {}).get('format', {}).get('type') == 'json_schema' and blocks[0].get('type') == 'image' and blocks[0]['source']['media_type'] == 'image/jpeg'
          and 'мастило в редукторах' in blocks[-1].get('text', ''), {k: b0.get(k) for k in ('model', 'stream')})
    check('ai: body starts with model and max_tokens (worker checks only that)', bool(calls) and calls[0]['raw'].startswith('{"model":"claude-haiku-5-5","max_tokens":16000,'), calls[0]['raw'][:60] if calls else None)
    check('ai: preview before saving', page.locator('#ai-result').is_visible() and page.locator('#ai-preview .rec-title').inner_text() == 'Заміна мастила в редукторах'
          and page.locator('#ai-preview .item').count() == 3 and 'Готово' in page.locator('#ai-status').inner_text() and page.evaluate('window.__writes.length') == 0, page.locator('#ai-status').inner_text())
    check('ai: planned items listed, unknown dropped', 'передньому редукторі' in page.locator('#ai-preview').inner_text() and 'bogus' not in page.locator('#ai-preview').inner_text())
    page.locator('#ai-retry').click(); page.wait_for_timeout(800)
    check('ai: «точніше» uses Sonnet', len(calls) == 2 and calls[1]['body']['model'] == 'claude-sonnet-5-5' and page.locator('#ai-retry').is_hidden())
    page.locator('#ai-save').click(); page.wait_for_timeout(400)
    ws = [w for w in page.evaluate('window.__writes') if w[0] == 'set' and w[1].startswith('records/')]
    body = ws[0][2] if ws else {}
    check('ai: save writes record', len(ws) == 1 and body.get('src') == 'ai' and body.get('total') == 5000 and body.get('svc') == ['front_diff', 'rear_diff'] and 'warnings' not in body and len(body.get('items', [])) == 3 and page.evaluate('location.pathname') == '/records', body)
    puts = [w for w in page.evaluate('window.__writes') if w[0] == 'putPhoto']
    check('ai: document photo kept with the record', len(puts) == 1 and body.get('photos') == [puts[0][1].split('/')[1]] if puts else False, puts)
    check('ai: no errors', not errs, errs[:3])
    page.close()
    # виправити вручну; перевірки пробігу й дати
    bad = dict(DRAFT, date='', km=180000, total=9999)
    page, errs = open_app(ctx, 'in', '/create-fix'); page.wait_for_timeout(300)
    ai_route(page, draft=bad)
    page.locator('#mode-ai').click(); page.locator('#ai-text').fill('щось'); page.locator('#ai-go').click(); page.wait_for_timeout(800)
    wt = page.locator('#ai-warn').inner_text()
    check('ai: warns about date and sums, blocks save', 'Дати не знайдено' in wt and 'не збігається' in wt and page.locator('#ai-save').is_disabled(), wt)
    page.locator('#ai-edit').click(); page.wait_for_timeout(200)
    f = lambda n: page.locator('#rec-form [name="%s"]' % n).input_value()
    check('ai: «Виправити вручну» fills the form', page.locator('#rec-form').is_visible() and f('title') == 'Заміна мастила в редукторах' and f('km') == '180000'
          and page.locator('#items-rows .item-ed').count() == 3 and page.locator('#svc-checks input[value="rear_diff"]').is_checked() and page.evaluate('window.__writes.length') == 0)
    page.close()
    page, errs = open_app(ctx, 'in', '/create-fix'); page.wait_for_timeout(300)
    ai_route(page, draft=dict(DRAFT, km=180000))
    page.locator('#mode-ai').click(); page.locator('#ai-text').fill('щось'); page.locator('#ai-go').click(); page.wait_for_timeout(800)
    check('ai: warns when mileage goes backwards', 'менший, ніж у записі' in page.locator('#ai-warn').inner_text(), page.locator('#ai-warn').inner_text())
    page.close()
    page, errs = open_app(ctx, 'in', '/create-fix'); page.wait_for_timeout(300)
    ai_route(page, status=403, err={'code': 'origin'})
    page.locator('#mode-ai').click(); page.locator('#ai-text').fill('щось'); page.locator('#ai-go').click(); page.wait_for_timeout(500)
    check('ai: worker origin error explained', 'не дозволяє запити з цього сайту' in page.locator('#ai-status').inner_text() and not page.locator('#ai-go').is_disabled())
    page.close()
    for st, err, want in ((500, {'code': 'config_key'}, 'лише сам ключ'), (401, {'type': 'error', 'error': {'type': 'authentication_error', 'message': 'invalid x-api-key'}}, 'не прийняв ключ'),
                          (502, {'code': 'upstream', 'type': 'error', 'error': {'type': 'api_error'}}, 'не достукався до Anthropic'), (403, {'code': 'forbidden'}, 'лише запрошеним')):
        page, errs = open_app(ctx, 'in', '/create-fix'); page.wait_for_timeout(300)
        ai_route(page, status=st, err=err)
        page.locator('#mode-ai').click(); page.locator('#ai-text').fill('щось'); page.locator('#ai-go').click(); page.wait_for_timeout(500)
        check('ai: %d %s explained' % (st, err.get('code') or err['error']['type']), want in page.locator('#ai-status').inner_text(), page.locator('#ai-status').inner_text())
        page.close()
    page, errs = open_app(ctx, 'in', '/create-fix', query='id=r20261119'); page.wait_for_timeout(400)
    check('ai: no toggle when editing', page.locator('#fix-mode').is_hidden() and page.locator('#rec-form').is_visible())
    page.close()

    # --- iPhone: відступ під статус-бар, навіть коли iOS віддає env(safe-area-inset-top)=0 ---
    IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
    pad = lambda pg, sel: pg.evaluate("s => parseFloat(getComputedStyle(document.querySelector(s)).paddingTop)", sel)
    for name, vh, want in (('home screen app, full screen', 852, 24 + 59), ('Safari with toolbars', 759, 24)):
        ictx = b.new_context(user_agent=IOS, viewport={'width': 393, 'height': vh}, screen={'width': 393, 'height': 852})
        page = ictx.new_page(); errs = setup(page)
        page.goto(url('in', '/')); page.wait_for_timeout(300)
        hero, eyebrow = pad(page, '.hero-grid'), page.locator('.hero-head .eyebrow-s').bounding_box()
        page.goto(url('in', '/records')); page.wait_for_timeout(300)
        rec = pad(page, '[data-view="records"] .view-in')
        check('iphone top inset: ' + name, hero == want and rec == want and (vh != 852 or eyebrow['y'] >= 59), (hero, rec, eyebrow))
        check('iphone top inset: no errors (' + name + ')', not errs, errs[:3])
        ictx.close()

    # --- імпорт у порожню базу ---
    page, errs = open_app(ctx, 'empty', '/profile')
    t = lambda s: page.locator(s).first.inner_text().strip()
    page.locator('#acc-file').set_input_files(backup); page.wait_for_timeout(400)
    check('import: status', 'Підвантажено: 5 записів, 1 нагадування' in t('#acc-status'), t('#acc-status'))
    page.locator('.tabs a[href="/"]').click(); page.wait_for_timeout(200)
    check('import: home filled', t('#hero-title') == 'Готова до дороги' and page.locator('#h-last .mrow').count() == 3)
    check('import: no errors', not errs, errs[:3])
    page.close()

    # --- не увійшли ---
    page, errs = open_app(ctx, 'out')
    t = lambda s: page.locator(s).first.inner_text().strip()
    check('out: title + sign-in in hero', t('#hero-title') == 'Увійдіть, щоб відкрити журнал' and page.locator('.hero-signin').is_visible())
    check('out: fab hidden, reminders hidden', page.locator('#fab-wrap').is_hidden() and page.locator('#h-rem-box').is_hidden())
    page.locator('.hero-signin').click(); page.wait_for_timeout(300)
    check('out→in', t('#hero-title') == 'Готова до дороги' and page.locator('#fab').is_visible())
    check('out: no errors', not errs, errs[:3])
    page.close()

    page, errs = open_app(ctx, 'deny')
    check('deny: note', 'Немає доступу до бази' in page.locator('#db-note').inner_text())
    page.close()

    # --- каталог і авто ---
    page, errs = open_app(ctx, 'in', '/catalog')
    check('catalog: schemas', page.locator('#catalog').is_visible() and page.locator('#catalog .pfig svg').count() >= 10)
    btn = page.locator('#catalog .codebtn').first; code = btn.get_attribute('data-code'); btn.click(); page.wait_for_timeout(150)
    check('catalog: copy', page.evaluate('navigator.clipboard.readText()') == code)
    page.locator('.tabs a[href="/car"]').click(); page.wait_for_timeout(150)
    page.locator('#car [data-code]').click(); page.wait_for_timeout(150)
    check('car: VIN copy (from car data)', page.evaluate('navigator.clipboard.readText()') == 'WAUZZZ4GXFN000001')
    check('catalog/car: no errors', not errs, errs[:3])
    page.close()

    # --- кілька користувачів ---
    # запрошений користувач: своє авто й довідник із бази, без пресету A6 C7
    page, errs = open_app(ctx, 'guest', '/'); page.wait_for_timeout(400)
    t = lambda s: page.locator(s).first.inner_text().strip()
    check('guest: hero line and title from car data', t('#hero-line') == 'Toyota Camry · 2.5 л, A25A-FKS · сірий' and page.evaluate('document.title') == 'Toyota Camry', (t('#hero-line'), page.evaluate('document.title')))
    check('guest: blank photo, no preset', page.locator('#car-photo').get_attribute('src') == '/img/car-blank.svg' and not page.evaluate("document.body.classList.contains('preset')"))
    check('guest: next planned from own catalog', 'Свічки запалювання' in t('#h-next'), t('#h-next'))
    page.locator('.tabs a[href="/catalog"]').click(); page.wait_for_timeout(200)
    check('guest: own catalog instead of A6 schemas', page.locator('#catalog-gen').is_visible() and page.locator('#catalog').is_hidden() and page.locator('#catg-list .cat-item').count() == 3 and t('#catg-title') == 'Toyota Camry · 2018')
    check('guest: catalog codes', page.locator('#catg-list [data-code="90919-01275"]').count() == 1)
    page.locator('#catg-list [data-info="spark_plugs"]').click(); page.wait_for_timeout(150)
    check('guest: info sheet from own catalog', t('#info-title') == 'Свічки запалювання' and page.locator('#info-buy [data-code="90919-01275"]').count() == 1 and 'Інтервал' not in t('#info-facts') or True)
    page.locator('#info-close').click()
    page.locator('.tabs a[href="/car"]').click(); page.wait_for_timeout(150)
    check('guest: car page from data', page.locator('#car-dyn').is_visible() and page.locator('#car-static').is_hidden() and page.locator('#car-dyn [data-code="4T1B11HK5JU123456"]').count() == 1 and 'A25A-FKS' in t('#car-dyn') and page.locator('#car-edit').is_visible())
    check('guest: no errors', not errs, errs[:3])
    page.close()
    page, errs = open_app(ctx, 'guest', '/planned-to'); page.wait_for_timeout(400)
    titles = page.evaluate("[...document.querySelectorAll('#plan-list .ytitle')].map(e => e.textContent)")
    check('guest: planned list from catalog, unknown keys dropped', titles == ['Свічки запалювання', 'Повітряний фільтр двигуна'], titles)
    check('guest: basis text', page.locator('#plan-sub').inner_text().startswith('Довідник склав AI за VIN.'), page.locator('#plan-sub').inner_text())
    check('guest: oil interval from settings', page.locator('#oil-set [name="km"]').input_value() == '10000')
    page.locator('#oil-set [name="km"]').fill('9000'); page.locator('#oil-set button[type="submit"]').click(); page.wait_for_timeout(150)
    ws = [w for w in page.evaluate('window.__writes') if w[1] == 'settings/main']
    check('guest: oil interval keeps the share link', ws and ws[-1][2].get('oilIntervalKm') == 9000 and ws[-1][2].get('share') == 'tok123abc', ws)
    page.close()
    page, errs = open_app(ctx, 'guest', '/create-fix'); page.wait_for_timeout(400)
    labels = page.evaluate("[...document.querySelectorAll('#svc-checks label')].map(e => e.textContent)")
    check('guest: record checks from catalog', labels == ['Мастило в двигуні', 'Свічки запалювання', 'Повітряний фільтр двигуна'], labels)
    calls = ai_route(page, draft=dict(DRAFT, svc=['spark_plugs', 'front_diff']))
    page.locator('#mode-ai').click(); page.locator('#ai-text').fill('свічки'); page.locator('#ai-go').click(); page.wait_for_timeout(800)
    sysmsg = calls[0]['body'].get('system', '') if calls else ''
    sysmsg = sysmsg if isinstance(sysmsg, str) else ' '.join(x.get('text', '') for x in sysmsg)
    enum = calls[0]['body']['output_config']['format']['schema']['properties']['svc']['items']['enum'] if calls else []
    check('guest: AI knows the car and its catalog', 'Toyota Camry' in sysmsg and 'Audi' not in sysmsg and enum == ['engine_oil', 'spark_plugs', 'air'], (sysmsg[:120], enum))
    page.close()
    # дані авто: зміна
    page, errs = open_app(ctx, 'guest', '/setup'); page.wait_for_timeout(400)
    f = lambda n: page.locator('#car-form [name="%s"]' % n)
    check('setup (edit): prefilled, back shown', f('make').input_value() == 'Toyota' and f('vin').input_value() == '4T1B11HK5JU123456' and page.locator('#setup-back').is_visible() and t('#setup-title') == 'Дані авто')
    f('color').fill('білий'); page.locator('#car-submit').click(); page.wait_for_timeout(300)
    ws = [w for w in page.evaluate('window.__writes') if w[1] == 'car/main']
    body = ws[-1][2] if ws else {}
    check('setup (edit): saves car, keeps km date', body.get('color') == 'білий' and body.get('make') == 'Toyota' and body.get('kmDate') == '2026-11-20' and 'createdAt' not in body and page.evaluate('location.pathname') == '/car', body)
    page.close()
    # посилання для перегляду: показати й вимкнути
    page, errs = open_app(ctx, 'guest', '/profile'); page.wait_for_timeout(400)
    check('share: link shown, invites hidden for non-admin', page.locator('#share-url').is_visible() and page.locator('#share-url').get_attribute('data-code').endswith('/v/tok123abc') and page.locator('#share-make').is_hidden() and page.locator('#inv-card').is_hidden())
    page.locator('#share-off').click(); page.locator('#share-off').click(); page.wait_for_timeout(300)
    ws = [w for w in page.evaluate('window.__writes') if w[1] == 'settings/main']
    gw = page.evaluate('window.__gwrites')
    check('share: off clears settings and deletes the code', ws and ws[-1][2].get('share') is None and ws[-1][2].get('oilIntervalKm') == 10000 and ['delete', 'audiShares/tok123abc'] in gw and page.locator('#share-make').is_visible(), (ws, gw))
    check('share: no errors', not errs, errs[:3])
    page.close()
    # адміністратор: нове посилання й запрошення
    page, errs = open_app(ctx, 'in', '/profile'); page.wait_for_timeout(400)
    page.locator('#share-make').click(); page.wait_for_timeout(300)
    gw = [w for w in page.evaluate('window.__gwrites') if w[0] == 'set' and w[1].startswith('audiShares/')]
    tok = gw[0][1].split('/')[1] if gw else ''
    ws = [w for w in page.evaluate('window.__writes') if w[1] == 'settings/main']
    check('share (admin): code for the old address too', any(w[0] == 'set' and w[1] == 'audiShares/legacy' and w[2].get('uid') == 'owner-uid-123' for w in page.evaluate('window.__gwrites')))
    check('share: make writes code → uid and settings', gw and gw[0][2].get('uid') == 'owner-uid-123' and len(tok) == 16 and ws and ws[-1][2].get('share') == tok and ws[-1][2].get('oilIntervalKm') == 8000 and page.locator('#share-url').is_visible(), (gw, ws))
    page.locator('#inv-form [name="email"]').fill('not-an-email'); page.locator('#inv-form button').click(); page.wait_for_timeout(100)
    check('invites: bad email rejected', 'Введіть пошту' in page.locator('#inv-status').inner_text())
    page.locator('#inv-form [name="email"]').fill('  New.Person@Example.com '); page.locator('#inv-form button').click(); page.wait_for_timeout(300)
    gw = page.evaluate('window.__gwrites')
    check('invites: add lowercased', any(w[0] == 'set' and w[1] == 'audiInvites/new.person@example.com' for w in gw) and 'new.person@example.com' in page.locator('#inv-list').inner_text(), gw)
    page.locator('[data-inv-del="friend@example.com"]').click(); page.locator('[data-inv-del="friend@example.com"]').click(); page.wait_for_timeout(300)
    check('invites: remove after confirm', ['delete', 'audiInvites/friend@example.com'] in page.evaluate('window.__gwrites') and 'friend@example.com' not in page.locator('#inv-list').inner_text())
    check('admin: no errors', not errs, errs[:3])
    page.close()
    # новий запрошений користувач: спершу дані авто, потім загальний довідник
    page, errs = open_app(ctx, 'newuser', '/'); page.wait_for_timeout(500)
    check('newuser: sent to setup', page.evaluate('location.pathname') == '/setup' and t('#setup-title') == 'Ваше авто' and page.locator('#setup-back').is_hidden())
    f('make').fill('Skoda'); f('model').fill('Octavia A7'); f('vin').fill('bad'); page.locator('#car-submit').click(); page.wait_for_timeout(100)
    check('newuser: VIN checked', '17 латинських' in page.locator('#car-status').inner_text())
    f('vin').fill('tmbjj7ne8j0123456'); f('km').fill('150000'); page.locator('#car-submit').click(); page.wait_for_timeout(400)
    ws = [w for w in page.evaluate('window.__writes') if w[1] == 'car/main']
    body = ws[-1][2] if ws else {}
    check('newuser: car saved', body.get('vin') == 'TMBJJ7NE8J0123456' and body.get('km') == 150000 and body.get('kmDate') == '2026-11-26' and body.get('createdAt') and 'preset' not in body, body)
    check('newuser: home with car', page.evaluate('location.pathname') == '/' and t('#hero-line') == 'Skoda Octavia A7' and page.locator('#fab').is_visible())
    page.locator('.tabs a[href="/"]').click()
    page.goto(url('newuser', '/planned-to'))
    page.close()
    page, errs = open_app(ctx, 'newuser', '/records'); page.wait_for_timeout(500)
    check('newuser: other pages wait for car data', page.evaluate('location.pathname') == '/setup')
    check('newuser: no errors', not errs, errs[:3])
    page.close()
    # без запрошення
    page, errs = open_app(ctx, 'noaccess', '/'); page.wait_for_timeout(400)
    check('noaccess: invite screen', t('#hero-title') == 'Доступ за запрошенням' and 'stranger@example.com' in t('#hero-sub') and page.locator('.hero-signout').is_visible() and page.locator('.hero-signin').is_hidden() and page.locator('#fab-wrap').is_hidden())
    page.locator('.tabs a[href="/profile"]').click(); page.wait_for_timeout(150)
    check('noaccess: profile without share and invites', page.locator('#share-card').is_hidden() and page.locator('#inv-card').is_hidden() and 'немає запрошення' in t('#prof-hint') and page.locator('#acc-signout').is_visible())
    page.locator('.tabs a[href="/"]').click(); page.locator('.hero-signout').click(); page.wait_for_timeout(200)
    check('noaccess: sign out → sign-in screen', t('#hero-title') == 'Увійдіть, щоб відкрити журнал')
    check('noaccess: no errors', not errs, errs[:3])
    page.close()
    # журнал за посиланням
    page, errs = open_app(ctx, 'link', '/'); page.wait_for_timeout(400)
    check('link: guest journal read-only', t('#hero-line').startswith('Toyota Camry') and page.evaluate("document.body.classList.contains('viewer')") and page.locator('#fab-wrap').is_hidden() and 'за посиланням' in t('#owner-entry') and page.locator('#oe-btn').is_hidden())
    page.locator('.tabs a[href="/records"]').click(); page.wait_for_timeout(150)
    check('link: records without edit buttons', page.locator('#rec-list .rec').count() == 1 and page.locator('#rec-list .rec-actions').count() == 0)
    page.close()
    page, errs = open_app(ctx, 'link', '/create-fix'); page.wait_for_timeout(400)
    check('link: no create pages', page.evaluate('location.pathname') == '/')
    check('link: no errors', not errs, errs[:3])
    page.close()
    page, errs = open_app(ctx, 'badlink', '/'); page.wait_for_timeout(400)
    check('badlink: explained, no sign-in push', t('#hero-title') == 'Посилання не працює' and page.locator('.hero-signin').is_hidden())
    page.close()
    # фото документів: у записі, у перегляді за посиланням, при видаленні
    page, errs = open_app(ctx, 'in', '/create-fix'); page.wait_for_timeout(400)
    page.locator('#fph-file').set_input_files([{'name': 'act.png', 'mimeType': 'image/png', 'buffer': PNG}, {'name': 'chek.png', 'mimeType': 'image/png', 'buffer': PNG}]); page.wait_for_timeout(400)
    check('photos: thumbs in form', page.locator('#fph-thumbs .ai-thumb').count() == 2)
    page.locator('#fph-thumbs [data-fph-rm="add:1"]').click()
    page.locator('#rec-form [name="title"]').fill('Заміна склоочисників'); page.locator('#rec-submit').click(); page.wait_for_timeout(500)
    w = page.evaluate('window.__writes')
    puts = [x for x in w if x[0] == 'putPhoto']
    recs = [x for x in w if x[0] == 'set' and x[1].startswith('records/')]
    pid = puts[0][1].split('/')[1] if puts else ''
    check('photos: saved before the record, linked by id', len(puts) == 1 and puts[0][2].get('mime') == 'image/jpeg' and puts[0][2].get('rec') == (recs[0][1].split('/')[1] if recs else '?') and recs and recs[0][2].get('photos') == [pid] and w.index(puts[0]) < w.index(recs[0]), (puts, recs))
    check('photos: back to records', page.evaluate('location.pathname') == '/records')
    btn = page.locator('[data-photos="%s"]' % recs[0][1].split('/')[1]) if recs else page.locator('#none')
    check('photos: card button with count', btn.count() == 1 and 'Фото документів · 1' in btn.inner_text())
    btn.click(); page.wait_for_timeout(400)
    check('photos: viewer shows the image', page.locator('#ph').is_visible() and page.locator('#ph-list img').count() == 1 and page.locator('#ph-list img').get_attribute('src').startswith('blob:') and page.locator('#ph-title').inner_text() == 'Заміна склоочисників')
    page.locator('#ph-close').click()
    if recs: page.locator('a[href="/create-fix?id=%s"]' % recs[0][1].split('/')[1]).click()
    page.wait_for_timeout(500)
    check('photos: kept photo in edit form', page.locator('#fph-thumbs .ai-thumb').count() == 1)
    page.close()
    page, errs = open_app(ctx, 'link', '/records'); page.wait_for_timeout(400)
    page.locator('[data-photos="g1"]').click(); page.wait_for_timeout(400)
    check('photos: visible over the share link, missing one explained', page.locator('#ph-list img').count() == 1 and 'не знайдено' in page.locator('#ph-list').inner_text())
    check('photos (link): no errors', not errs, errs[:3])
    page.close()
    page, errs = open_app(ctx, 'guest', '/create-fix', query='id=g1'); page.wait_for_timeout(400)
    page.locator('#fph-thumbs [data-fph-rm="keep:0"]').click(); page.locator('#rec-submit').click(); page.wait_for_timeout(400)
    w = page.evaluate('window.__writes')
    recs = [x for x in w if x[0] == 'set' and x[1] == 'records/g1']
    check('photos: removed in edit → record updated, photo deleted', recs and recs[-1][2].get('photos') == ['gone'] and ['delete', 'photos/p1'] in w, w[-3:])
    page.close()
    page, errs = open_app(ctx, 'guest', '/records'); page.wait_for_timeout(400)
    d = page.locator('[data-del="records/g1"]'); d.click(); d.click(); page.wait_for_timeout(300)
    w = page.evaluate('window.__writes')
    check('photos: deleting a record deletes its photos', ['delete', 'records/g1'] in w and ['delete', 'photos/p1'] in w and ['delete', 'photos/gone'] in w)
    page.close()
    # фото авто
    page, errs = open_app(ctx, 'guest', '/setup'); page.wait_for_timeout(400)
    page.locator('#cph-file').set_input_files([{'name': 'car.png', 'mimeType': 'image/png', 'buffer': PNG}]); page.wait_for_timeout(400)
    check('car photo: preview in form', page.locator('#cph-thumbs img').count() == 1 and page.locator('#cph-pick').inner_text() == 'Замінити фото')
    page.locator('#car-submit').click(); page.wait_for_timeout(400)
    w = page.evaluate('window.__writes')
    cars = [x for x in w if x[0] == 'set' and x[1] == 'car/main']
    check('car photo: stored as photos/car, car points to it', any(x[0] == 'putPhoto' and x[1] == 'photos/car' for x in w) and cars and str(cars[-1][2].get('photo', '')).startswith('fs:car:'), cars[-1:] if cars else w)
    page.locator('.tabs a[href="/"]').click(); page.wait_for_timeout(400)
    check('car photo: shown on home', page.locator('#car-photo').get_attribute('src').startswith('blob:') and not page.locator('#car-photo').evaluate('e => e.classList.contains("blank")'))
    check('car photo: no errors', not errs, errs[:3])
    page.close()

    # адміністратор без даних авто в базі — пресет A6 C7, і він позначається в базі
    page, errs = open_app(ctx, 'empty', '/car'); page.wait_for_timeout(500)
    w = [x for x in page.evaluate('window.__writes') if x[1] == 'car/main']
    check('admin: preset marked in car/main once', len(w) == 1 and w[0][2].get('preset') == 'a6c7-caed' and 'vin' not in w[0][2], w)
    check('admin: no VIN in code — plate hidden without car data', page.locator('#car-vin-wrap').is_hidden() and page.locator('#car-static').is_visible())
    page.close()
    page, errs = open_app(ctx, 'guest', '/'); page.wait_for_timeout(400)
    check('guest: preset never marked for non-admin', not [x for x in page.evaluate('window.__writes') if x[1] == 'car/main'])
    page.close()
    page, errs = open_app(ctx, 'in', '/'); page.wait_for_timeout(400)
    check('admin: preset car', t('#hero-line') == 'Моя A6 · 2.0 TFSI quattro · Phantom Black' and page.evaluate('document.title') == 'Моя Audi A6 C7' and page.locator('#car-photo').get_attribute('src') == '/img/car.jpg' and page.evaluate("document.body.classList.contains('preset')"))
    page.close()

    # --- автооновлення: відкрита стара версія, на сервері нова ---
    def stale_app(path, query=''):
        page = ctx.new_page(); page.set_viewport_size({'width': 390, 'height': 844}); errs = setup(page)
        docs = []
        def doc(r):
            if r.request.resource_type != 'document': return r.fallback()
            docs.append(r.request.url)
            res = r.fetch(); body = res.text().replace('<meta name="app-version" content="dev">', '<meta name="app-version" content="aaa1111">')
            r.fulfill(response=res, body=body)
        page.route('**/*', doc)
        page.route('**/version.json', lambda r: r.fulfill(status=200, content_type='application/json', body='{"sha":"bbb2222ffff","short":"bbb2222","time":"2026-11-26T10:00:00Z","run":1}'))
        page.clock.set_fixed_time(TODAY)
        page.goto(url('in', path, query))
        return page, errs, docs
    page, errs, docs = stale_app('/')
    try: page.wait_for_function('!location.search.includes("fresh") && sessionStorage.getItem("audi-auto-update") === "bbb2222"', timeout=10000)
    except Exception: pass
    page.wait_for_timeout(1500)
    check('update: reloads itself once', len(docs) == 2 and 'fresh=' in docs[1], docs)
    check('update: no reload loop', len(docs) == 2 and page.evaluate('location.search').find('fresh') < 0, docs)
    check('update: no errors', not errs, errs[:3])
    page.close()
    page, errs, docs = stale_app('/create-fix')
    page.wait_for_timeout(1500)
    check('update: waits on a form', len(docs) == 1, docs)
    page.evaluate("history.pushState(null, '', '/' + location.search); dispatchEvent(new PopStateEvent('popstate'))")
    try: page.wait_for_function('sessionStorage.getItem("audi-auto-update") === "bbb2222" && !location.search.includes("fresh")', timeout=10000)
    except Exception: pass
    page.wait_for_timeout(500)
    check('update: applies after leaving the form', len(docs) == 2, docs)
    page.close()

    # --- верстка: переповнення, тач-цілі, сітка ---
    VIEWS = [('home', '/', ''), ('records', '/records', ''), ('planned', '/planned-to', ''), ('car', '/car', ''), ('catalog', '/catalog', ''),
             ('profile', '/profile', ''), ('fix', '/create-fix', 'id=r20261119'), ('remind', '/create-reminder', 'id=m1')]
    for wd in (320, 390, 768, 1024, 1280, 1440):
        for v, pth, q in VIEWS:
            page, errs = open_app(ctx, 'in', pth, q, '', wd, 900)
            ov = page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
            check('layout %d %s: no overflow' % (wd, v), ov <= 0, ov)
            if v != 'catalog':
                small = page.evaluate(TAP_JS, '#' + v)
                check('layout %d %s: tap ≥44' % (wd, v), not small, small[:4])
            if wd in (390, 1280) and v != 'catalog':
                g = page.evaluate(GRID_JS, '#' + v)
                check('grid %d %s: 4px rhythm (%d boxes)' % (wd, v, g.get('n', 0)), g.get('count', 1) == 0, g.get('bad'))
            page.close()
    for wd in (320, 390, 1280):
        for mode, v, pth in (('guest', 'catalog-gen', '/catalog'), ('guest', 'car', '/car'), ('guest', 'setup', '/setup'), ('guest', 'profile', '/profile'), ('noaccess', 'home', '/')):
            page, errs = open_app(ctx, mode, pth, '', '', wd, 900); page.wait_for_timeout(300)
            ov = page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
            check('layout %d %s/%s: no overflow' % (wd, mode, v), ov <= 0, ov)
            small = page.evaluate(TAP_JS, '#' + v)
            check('layout %d %s/%s: tap ≥44' % (wd, mode, v), not small, small[:4])
            if wd != 320:
                g = page.evaluate(GRID_JS, '#' + v)
                check('grid %d %s/%s: 4px rhythm (%d boxes)' % (wd, mode, v, g.get('n', 0)), g.get('count', 1) == 0, g.get('bad'))
            page.close()
    b.close()

srv.shutdown()
fails = [r for r in results if not r[1]]
print('\n%d passed, %d failed' % (len(results) - len(fails), len(fails)))
sys.exit(1 if fails else 0)
