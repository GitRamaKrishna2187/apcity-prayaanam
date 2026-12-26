"""Add a 'Stree Shakti & Bus Passes' page to ApCityPrayaanam.pbix (PBIR report format).

Visuals bind to six Supabase views (ssd_*) that must be added to the model in
Power BI Desktop with exactly these query names. Usage:
    python3 add_page.py <in.pbix> <out.pbix>
"""
import json, sys, zipfile, hashlib

SRC, DST = sys.argv[1], sys.argv[2]
PAGE = 'a7c3e9d15b2f4e6a8c01'
SCHEMA_V = 'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/2.12.0/schema.json'
SCHEMA_P = 'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/page/2.1.0/schema.json'
RED, YELLOW, BLUE, GREY = '#B71C1C', '#FFC107', '#1B3A6B', '#5F6B7A'

def vid(tag):  # stable 20-hex visual names
    return hashlib.sha1(tag.encode()).hexdigest()[:20]

def lit(v):
    return {'expr': {'Literal': {'Value': v}}}

def col(entity, prop):
    return {'Column': {'Expression': {'SourceRef': {'Entity': entity}}, 'Property': prop}}

def agg(entity, prop, fn=0):  # 0 = Sum
    return {'Aggregation': {'Expression': col(entity, prop), 'Function': fn}}

def proj_col(entity, prop, name=None, active=None):
    p = {'field': col(entity, prop), 'queryRef': f'{entity}.{prop}', 'nativeQueryRef': prop}
    if name: p['displayName'] = name
    if active is not None: p['active'] = active
    return p

def proj_sum(entity, prop, name):
    return {'field': agg(entity, prop), 'queryRef': f'Sum({entity}.{prop})', 'nativeQueryRef': f'Sum of {prop}', 'displayName': name}

def title(text, color=None):
    props = {'show': lit('true'), 'text': lit("'" + text.replace("'", "''") + "'")}
    if color: props['fontColor'] = {'solid': {'color': lit(f"'{color}'")}}
    return {'title': [{'properties': props}]}

def container(tag, x, y, w, h, z, visual):
    return {'$schema': SCHEMA_V, 'name': vid(tag),
            'position': {'x': x, 'y': y, 'z': z, 'height': h, 'width': w, 'tabOrder': z},
            'visual': visual}

visuals = []
z = [1000]
def add(tag, x, y, w, h, visual):
    visuals.append(container(tag, x, y, w, h, z[0], visual)); z[0] += 1000

def textbox(tag, x, y, w, h, runs):
    add(tag, x, y, w, h, {'visualType': 'textbox', 'objects': {'general': [{'properties': {'paragraphs': [
        {'textRuns': [{'value': t, 'textStyle': st} for t, st in para]} for para in runs]}}]},
        'drillFilterOtherVisuals': True})

def card(tag, x, y, w, h, entity, prop, label, basis):
    add(tag, x, y, w, h, {
        'visualType': 'cardVisual',
        'query': {'queryState': {'Data': {'projections': [proj_sum(entity, prop, label)]}}},
        'visualContainerObjects': title(basis, RED if basis.startswith('ASSUMED') else GREY),
        'drillFilterOtherVisuals': True})

def bar(tag, x, y, w, h, kind, entity, cat, val, label, chart_title, color, sort_desc=True):
    sort = ({'field': agg(entity, val), 'direction': 'Descending'} if sort_desc
            else {'field': col(entity, cat), 'direction': 'Ascending'})
    add(tag, x, y, w, h, {
        'visualType': kind,
        'query': {'queryState': {
            'Category': {'projections': [proj_col(entity, cat, active=True)]},
            'Y': {'projections': [proj_sum(entity, val, label)]}},
            'sortDefinition': {'sort': [sort], 'isDefaultSort': False}},
        'objects': {'labels': [{'properties': {'show': lit('true')}}],
                    'dataPoint': [{'properties': {'fill': {'solid': {'color': lit(f"'{color}'")}}}}]},
        'visualContainerObjects': title(chart_title),
        'drillFilterOtherVisuals': True})

# ── layout (1920 x 1080) ─────────────────────────────────────────────────────
textbox('title', 40, 12, 1840, 56, [[('Stree Shakti & Bus Passes · Visakhapatnam City', {'fontSize': '30pt', 'fontWeight': 'bold', 'color': RED})]])
textbox('legend', 40, 66, 1840, 34, [[
    ('REAL', {'fontWeight': 'bold', 'color': GREY, 'fontSize': '11pt'}),
    (' = APSRTC RTI replies (DPTO Visakhapatnam, 21.10.2026) or app records.   ', {'fontSize': '11pt', 'color': GREY}),
    ('ASSUMED', {'fontWeight': 'bold', 'color': RED, 'fontSize': '11pt'}),
    (' = planning case where the RTI has no figure: routes 100% full, 81% women; women aged 18-25 50%, 26-50 40%, over 50 10%.', {'fontSize': '11pt', 'color': GREY})]])

cw, ch, cy, gap = 290, 130, 110, 16
cards = [
    ('c_cards', 'stree_shakti_cards', 'Stree Shakti cards issued (app)', 'REAL · app records'),
    ('c_women', 'women_riders_per_day', 'Women riders per day', 'REAL · RTI depot table'),
    ('c_share', 'women_share_pct', 'Women share of riders (%)', 'REAL · RTI depot table'),
    ('c_passes', 'bus_passes_2025_26', 'Bus passes sold 2025-26', 'REAL · RTI pass sales'),
    ('c_r500', 'route_500_passengers_per_day', 'Route 500 passengers per day', 'REAL · busiest route on record (RTI)'),
]
for i, (tag, prop, label, basis) in enumerate(cards):
    card(tag, 40 + i * (cw + gap), cy, cw, ch, 'ssd_kpis', prop, label, basis)
textbox('peak', 40 + 5 * (cw + gap), cy, 1880 - (40 + 5 * (cw + gap)), ch, [
    [('ASSUMED · peak hours', {'fontWeight': 'bold', 'color': RED, 'fontSize': '11pt'})],
    [('08:00–10:30', {'fontSize': '20pt', 'fontWeight': 'bold'})],
    [('17:00–20:00', {'fontSize': '20pt', 'fontWeight': 'bold'})]])

ry, rh = 258, 400
bar('age', 40, ry, 520, rh, 'clusteredColumnChart', 'ssd_women_age', 'band', 'women_per_day',
    'Women per day', 'Stree Shakti women by age group · ASSUMED split × REAL women riders', RED, sort_desc=False)
bar('depot', 576, ry, 560, rh, 'clusteredBarChart', 'ssd_depot_women', 'depot', 'women_per_day',
    'Women per day', 'Women riders by depot (Stree Shakti eligible) · REAL, RTI', YELLOW)
bar('routes', 1152, ry, 728, rh, 'clusteredBarChart', 'ssd_route_women', 'route_label', 'women_seat_trips_per_day',
    'Women seat-trips per day', 'Top 10 routes for Stree Shakti women · ASSUMED (trips × seats × 100% × 81%)', RED)

by, bh = 674, 390
bar('passes', 40, by, 800, bh, 'clusteredBarChart', 'ssd_pass_sales', 'pass_type', 'passes',
    'Passes sold', 'Bus passes sold 2025-26 by type (total 4,27,928) · REAL, RTI', BLUE)

notes_cols = [('sort_order', '#'), ('metric', 'Metric'), ('value', 'Value'), ('basis', 'Basis'), ('source', 'Source / note')]
add('notes', 856, by, 1024, bh, {
    'visualType': 'tableEx',
    'query': {'queryState': {'Values': {'projections': [proj_col('ssd_notes', p, n) for p, n in notes_cols]}},
              'sortDefinition': {'sort': [{'field': col('ssd_notes', 'sort_order'), 'direction': 'Ascending'}]}},
    'objects': {'columnWidth': [
        {'properties': {'value': lit(f'{w}D')}, 'selector': {'metadata': f'ssd_notes.{p}'}}
        for p, w in [('sort_order', 30), ('metric', 200), ('value', 170), ('basis', 80), ('source', 500)]],
        'values': [{'properties': {'wordWrap': lit('true')}}]},
    'visualContainerObjects': title('Sources and assumptions · route with most bus-pass travellers: NOT IN RTI (row 7)'),
    'drillFilterOtherVisuals': True})

page = {'$schema': SCHEMA_P, 'name': PAGE, 'displayName': 'Stree Shakti & Passes',
        'displayOption': 'FitToPage', 'height': 1080, 'width': 1920}

# ── write the new pbix ───────────────────────────────────────────────────────
zin = zipfile.ZipFile(SRC)
names = zin.namelist()
with zipfile.ZipFile(DST, 'w', zipfile.ZIP_DEFLATED) as zout:
    for n in names:
        if n == 'SecurityBindings':       # signature over the original report; Desktop rejects edited files that keep it
            continue
        data = zin.read(n)
        if n == 'Report/definition/pages/pages.json':
            pj = json.loads(data)
            if PAGE not in pj['pageOrder']:
                pj['pageOrder'].append(PAGE)
            pj['activePageName'] = PAGE
            data = json.dumps(pj, ensure_ascii=False).encode()
        if n == '[Content_Types].xml':
            data = data.replace(b'<Override PartName="/SecurityBindings" ContentType="" />', b'')
        info = zin.getinfo(n)
        zout.writestr(info, data, compress_type=info.compress_type)
    base = f'Report/definition/pages/{PAGE}'
    zout.writestr(f'{base}/page.json', json.dumps(page, ensure_ascii=False), compress_type=zipfile.ZIP_DEFLATED)
    for v in visuals:
        zout.writestr(f"{base}/visuals/{v['name']}/visual.json", json.dumps(v, ensure_ascii=False, indent=1), compress_type=zipfile.ZIP_DEFLATED)
print(f'{len(visuals)} visuals on page {PAGE} -> {DST}')
