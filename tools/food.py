#!/usr/bin/env python3
"""Щоденник їжі для трекера Влада: vlad/food.enc.

Репо публічне, тому щоденник лежить зашифрованим (AES-GCM). Ключ —
SHA-256 від «vlad-food:» + Firebase UID власника. UID сюди не пишемо:
він є лише в документі проєкту «Інфраструктура». Передавай його через
змінну оточення FOOD_UID.

  FOOD_UID=… python3 tools/food.py dec            → JSON у stdout
  FOOD_UID=… python3 tools/food.py enc food.json  → перезаписує vlad/food.enc

Формат JSON:
  {"v":1, "days": {"2026-12-02": {"upd":"15:00", "items":[
      {"at":"09:30", "t":"Сніданок", "n":"Лазанья 300 г + печиво", "kcal":793, "p":40.6, "f":45.7, "c":51.1}
  ]}}}
"""
import base64, hashlib, json, os, sys
from pathlib import Path
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ENC = Path(__file__).resolve().parent.parent / "vlad" / "food.enc"


def key():
    uid = os.environ.get("FOOD_UID", "").strip()
    if not uid:
        sys.exit("FOOD_UID не задано")
    return hashlib.sha256(("vlad-food:" + uid).encode()).digest()


def dec():
    raw = base64.b64decode(ENC.read_text())
    return json.loads(AESGCM(key()).decrypt(raw[:12], raw[12:], None))


def enc(data):
    iv = os.urandom(12)
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    ENC.write_text(base64.b64encode(iv + AESGCM(key()).encrypt(iv, body, None)).decode() + "\n")


if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "dec":
        print(json.dumps(dec(), ensure_ascii=False, indent=1))
    elif len(sys.argv) >= 3 and sys.argv[1] == "enc":
        enc(json.loads(Path(sys.argv[2]).read_text()))
    else:
        sys.exit(__doc__)
