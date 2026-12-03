#!/usr/bin/env python3
"""Зашифровані дані для трекера Влада: vlad/food.enc (щоденник їжі),
vlad/fridge.enc (покупки з чеків Сільпо для холодильника) і vlad/fix.enc
(виправлені денні підсумки годинника).

Репо публічне, тому щоденник лежить зашифрованим (AES-GCM). Ключ —
SHA-256 від «vlad-food:» + Firebase UID власника. UID сюди не пишемо:
він є лише в документі проєкту «Інфраструктура». Передавай його через
змінну оточення FOOD_UID.

  FOOD_UID=… python3 tools/food.py dec [fridge|fix]         → JSON у stdout
  FOOD_UID=… python3 tools/food.py enc food.json [fridge|fix] → перезаписує vlad/food.enc
                                                                (або vlad/fridge.enc, vlad/fix.enc)

Формат fridge.enc:
  {"v":1, "receipts":[{"id":"<id чека>", "at":"2026-12-02T21:30", "shop":"Кравчука, 23",
      "items":[{"sid":913405, "n":"Сир кисломолочний MiMiMilk 5%", "pack":"185 г", "qty":3,
                "kcal":141, "p":21, "f":5, "c":3}]}]}
  Трекер додає з кожного нового чека те, чого ще нема в холодильнику.

Формат fix.enc (денні підсумки з «Здоров'я» замість завищених записів шорткату):
  {"v":1, "days": {"2026-12-02": {"steps":17500, "km":13.9, "kcal":1304}}}
  Будь-яке поле можна пропустити — тоді лишається значення з Firestore.

Формат food.enc:
  {"v":1, "days": {"2026-12-02": {"upd":"15:00", "items":[
      {"at":"09:30", "t":"Сніданок", "n":"Лазанья 300 г + печиво", "kcal":793, "p":40.6, "f":45.7, "c":51.1}
  ]}}}
"""
import base64, hashlib, json, os, sys
from pathlib import Path
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

VLAD = Path(__file__).resolve().parent.parent / "vlad"


def target(args):
    return VLAD / ((args[0] if args else "food") + ".enc")


def key():
    uid = os.environ.get("FOOD_UID", "").strip()
    if not uid:
        sys.exit("FOOD_UID не задано")
    return hashlib.sha256(("vlad-food:" + uid).encode()).digest()


def dec(enc):
    raw = base64.b64decode(enc.read_text())
    return json.loads(AESGCM(key()).decrypt(raw[:12], raw[12:], None))


def enc(data, out):
    iv = os.urandom(12)
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    out.write_text(base64.b64encode(iv + AESGCM(key()).encrypt(iv, body, None)).decode() + "\n")


if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "dec":
        print(json.dumps(dec(target(sys.argv[2:])), ensure_ascii=False, indent=1))
    elif len(sys.argv) >= 3 and sys.argv[1] == "enc":
        enc(json.loads(Path(sys.argv[2]).read_text()), target(sys.argv[3:]))
    else:
        sys.exit(__doc__)
