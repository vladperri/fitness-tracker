"""Перевірка застосунку перед push: ширини 375/393/430 + ландшафт,
помилки в консолі, горизонтальне переповнення, поля вводу ≥ 16 px.

  python3 templates/new-app/check.py <папка> [#розділ ...]
  приклад: python3 templates/new-app/check.py vlad home fridge profile

Скріни — у /tmp/check-<папка>-<ширина>-<розділ>.png.
Firebase і шрифти з мережі можуть не відповісти в пісочниці — помилки
мережі (ERR_*) звіт показує окремо й не вважає провалом.
"""
import asyncio, functools, http.server, socketserver, sys, threading
from playwright.async_api import async_playwright

ROOT = __file__.rsplit("/templates/", 1)[0]
SIZES = [(375, 812), (393, 852), (430, 932), (852, 393)]


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


async def main(folder, views):
    srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    bad = 0
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--no-sandbox"])
        for w, h in SIZES:
            for v in views:
                ctx = await b.new_context(viewport={"width": w, "height": h}, is_mobile=True, has_touch=True, timezone_id="Europe/Kiev")
                pg = await ctx.new_page()
                errs, net = [], []
                pg.on("pageerror", lambda e: errs.append(str(e)))
                pg.on("console", lambda m: m.type == "error" and (net if "ERR_" in m.text else errs).append(m.text))
                await pg.goto(f"http://127.0.0.1:{port}/{folder}/index.html#{v}", wait_until="domcontentloaded")
                await pg.wait_for_timeout(1200)
                over = await pg.evaluate("document.documentElement.scrollWidth > innerWidth")
                small = await pg.evaluate("""[...document.querySelectorAll('input,textarea,select')]
                    .filter(e => e.offsetParent && parseFloat(getComputedStyle(e).fontSize) < 16).map(e => e.id || e.name || e.tagName)""")
                await pg.screenshot(path=f"/tmp/check-{folder}-{w}-{v}.png", full_page=True)
                ok = not errs and not over and not small
                bad += not ok
                print(f"{'OK ' if ok else 'ПОМИЛКА'} {w}×{h} #{v}" + (f" · переповнення" if over else "")
                      + (f" · поля < 16px: {small}" if small else "") + (f" · консоль: {errs}" if errs else "")
                      + (f" · мережа: {len(net)}" if net else ""))
                await ctx.close()
        await b.close()
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    asyncio.run(main(sys.argv[1], sys.argv[2:] or ["home"]))
