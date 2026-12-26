import json, sys, zipfile, urllib.request, pathlib
from jsonschema import Draft7Validator, Draft202012Validator, validators
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT7, DRAFT202012
CACHE = pathlib.Path('/home/claude/pbix/schemas/cache'); CACHE.mkdir(exist_ok=True)
def fetch(uri):
    u = uri.split('#')[0]
    raw = u.replace('https://developer.microsoft.com/json-schemas/', 'https://raw.githubusercontent.com/microsoft/json-schemas/main/')
    f = CACHE / (raw.split('main/')[1].replace('/', '_'))
    if not f.exists(): f.write_bytes(urllib.request.urlopen(raw).read())
    return json.loads(f.read_text(encoding='utf-8-sig'))
def retrieve(uri):
    s = fetch(uri)
    return Resource.from_contents(s, default_specification=DRAFT7)
reg = Registry(retrieve=retrieve)
def check(doc, label):
    schema = fetch(doc['$schema'])
    V = validators.validator_for(schema, default=Draft7Validator)
    errs = sorted(V(schema, registry=reg).iter_errors(doc), key=lambda e: list(e.path))
    for e in errs[:5]: print('  ERR', label, list(e.path), e.message[:200])
    return len(errs)
z = zipfile.ZipFile(sys.argv[1]); bad = 0; n = 0
for name in z.namelist():
    if not name.endswith('.json') or 'StaticResources' in name: continue
    if len(sys.argv) > 2 and sys.argv[2] not in name: continue
    doc = json.loads(z.read(name).decode('utf-8-sig'))
    if '$schema' not in doc: continue
    n += 1; bad += check(doc, name.split('/')[-3] + '/' + name.split('/')[-2] if 'visuals' in name else name)
print(f'checked {n} files, {bad} errors')
