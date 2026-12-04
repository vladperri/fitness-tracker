"""Посилання з виправленнями записів їжі для трекера Влада.

Claude у чаті перевіряє лог розпізнавання (Профіль → «Лог запису їжі»), складає JSON
з виправленнями й робить із нього посилання. Влад відкриває його на телефоні, трекер
показує, що зміниться, і пише лише після «Застосувати». Частина після # на сервер не йде.

  python3 tools/fdfix.py fix.json      → посилання в stdout
  python3 tools/fdfix.py --decode URL  → JSON назад (перевірити посилання)

Формат JSON (усі частини необов'язкові):
  {"note": "Що виправлено одним реченням",
   "days": {"2026-12-04": [
      {"at": "17:24", "n": "Борщ український", "set": {"g": 250, "kcal": 60, "p": 3, "f": 2.5, "c": 7}},
      {"at": "17:24", "n": "Гречка", "del": true},
      {"add": {"n": "Сметана 15%", "g": 20, "kcal": 160, "p": 2.6, "f": 15, "c": 3.6, "at": "17:24"}}]},
   "foods": [
      {"n": "Борщ український", "set": {"kcal": 60, "p": 3, "f": 2.5, "c": 7}},
      {"n": "Батончик Corny протеїновий", "del": true},
      {"add": {"n": "Сметана 15%", "a": ["сметана"], "kcal": 160, "p": 2.6, "f": 15, "c": 3.6}}]}
  kcal/p/f/c — на 100 г; g — грами (або мл, якщо "u": "мл"). Запис знаходиться за днем,
  назвою (n) і часом (at). foods — продукти, яких застосунок навчився сам (state.foods).
  Уроки для Haiku сюди не йдуть — вони в довіднику: foods.enc → "lessons".
"""
import base64, json, sys, zlib

URL = "https://vladperri.github.io/fitness-tracker/vlad/#fdfix="

def enc(obj):
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode()
    c = zlib.compressobj(9, zlib.DEFLATED, -15)
    return base64.urlsafe_b64encode(c.compress(raw) + c.flush()).decode().rstrip("=")

def dec(s):
    s = s.split("#fdfix=")[-1]
    return json.loads(zlib.decompress(base64.urlsafe_b64decode(s + "=" * (-len(s) % 4)), -15))

if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--decode":
        print(json.dumps(dec(sys.argv[2]), ensure_ascii=False, indent=1))
    elif len(sys.argv) == 2:
        print(URL + enc(json.load(open(sys.argv[1], encoding="utf-8"))))
    else:
        sys.exit(__doc__)
