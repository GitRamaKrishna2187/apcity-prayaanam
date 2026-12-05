# Shrinks a shapes.json in place (run after build.py / build_city.py; safe to run twice).
#  - lines: each [[lat,lon],...] list becomes an encoded-polyline string (Google algorithm, 4 decimals,
#    the same precision the builders already round to). lib/shapes.ts decodes a line only when a screen uses it.
#  - trips: {tripId: "rid#variant"} becomes {tripId: n}, n = position of that key in "shapes".
# Usage: python3 -I compact.py public/data/*/shapes.json
import json, os, sys

def _enc(v, out):
    v = ~(v << 1) if v < 0 else v << 1
    while v >= 0x20:
        out.append(chr((0x20 | (v & 0x1f)) + 63)); v >>= 5
    out.append(chr(v + 63))

def encode(pts, f=1e4):
    out, plat, plon = [], 0, 0
    for lat, lon in pts:
        a, b = round(lat * f), round(lon * f)
        _enc(a - plat, out); _enc(b - plon, out); plat, plon = a, b
    return ''.join(out)

def decode(s, f=1e4):
    pts, i, lat, lon = [], 0, 0, 0
    while i < len(s):
        vals = []
        for _ in range(2):
            r = sh = 0
            while True:
                b = ord(s[i]) - 63; i += 1
                r |= (b & 0x1f) << sh; sh += 5
                if b < 0x20: break
            vals.append(~(r >> 1) if r & 1 else r >> 1)
        lat += vals[0]; lon += vals[1]
        pts.append([round(lat / f, 4), round(lon / f, 4)])
    return pts

def compact(d):
    for k, v in list(d.get('lines', {}).items()):
        if isinstance(v, list):
            e = encode(v)
            assert decode(e) == [[round(a, 4), round(b, 4)] for a, b in v], k
            d['lines'][k] = e
    keys = {k: i for i, k in enumerate(d['shapes'])}
    d['trips'] = {t: (keys[s] if isinstance(s, str) else s) for t, s in d['trips'].items()}
    return d

def compact_file(path):
    before = os.path.getsize(path)
    d = compact(json.load(open(path, encoding='utf-8')))
    json.dump(d, open(path, 'w', encoding='utf-8'), separators=(',', ':'), ensure_ascii=False)
    print(path, before // 1024, '->', os.path.getsize(path) // 1024, 'KB')

if __name__ == '__main__':
    for p in sys.argv[1:]: compact_file(p)
