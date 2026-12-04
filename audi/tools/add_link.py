#!/usr/bin/env python3
"""Посилання «Додати в журнал» для застосунку.

Бере файл у форматі резервної копії ({"app": "audi-a6", "records": [...], "reminders": [...]})
і друкує посилання https://vlad-audi-a6.web.app/add#d=z.<base64url(deflate-raw(JSON))>.
Дані йдуть у частині після #, тож на сервер не потрапляють; у базу їх пише сам застосунок
після того, як власник натисне «Додати».

    python3 tools/add_link.py export.json [ще.json ...]
"""
import base64, json, sys, zlib

SITE = 'https://vlad-audi-a6.web.app'


def payload(data):
    raw = json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    c = zlib.compressobj(9, zlib.DEFLATED, -15)  # raw deflate = DecompressionStream('deflate-raw')
    return 'z.' + base64.urlsafe_b64encode(c.compress(raw) + c.flush()).rstrip(b'=').decode('ascii')


def link(data, site=SITE):
    return site + '/add#d=' + payload(data)


if __name__ == '__main__':
    merged = {'app': 'audi-a6', 'version': 1, 'records': [], 'reminders': []}
    for path in sys.argv[1:]:
        d = json.load(open(path, encoding='utf-8'))
        assert d.get('app') == 'audi-a6', path + ': не файл цього застосунку'
        merged['records'] += d.get('records', [])
        merged['reminders'] += d.get('reminders', [])
    print(link(merged))
