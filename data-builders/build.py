# Builds public/data/visakhapatnam/{shapes,timetable}.json from the Vizag Bus Map schedule JSON
# (bus types, AC flag, public route numbers) plus the reclaim.city GTFS (stop times). See README.md.
import json,csv,math,collections,os,sys
HERE=os.path.dirname(os.path.abspath(__file__))
SRC=os.environ.get('VIZAG_JSON',os.path.join(HERE,'vizag-bus-schedule.json'))
GT=os.environ.get('GTFS_DIR',os.path.join(HERE,'gtfs'))
OUT=os.path.join(os.environ.get('OUT_DIR',os.path.join(HERE,'..','public','data')),'visakhapatnam')+'/'
d=json.load(open(SRC))
R=d['routes'];T=d['trips'];TV=d['tripVariants'];TT=d['tripTypes'];S=d['stops'];SH=d['shapes'];AC=d['airConditioning']
old=json.load(open(OUT+'shapes.json'))
# --- times from GTFS for dataset trips
want=set(T)
first={};last={}
for r in csv.DictReader(open(GT+'/stop_times.txt')):
    t=r['trip_id']
    if t not in want: continue
    sq=int(r['stop_sequence'])
    if t not in first or sq<first[t][0]: first[t]=(sq,r['departure_time'])
    if t not in last or sq>last[t][0]: last[t]=(sq,r['arrival_time'])
def mins(s):
    h,m=s.split(':')[:2]; return int(h)*60+int(m)
timed={t for t in want if t in first and t in last}
print('timed trips',len(timed),'of',len(want))
# --- Douglas-Peucker
def dp(pts,tol):
    if len(pts)<3: return pts
    k=math.cos(pts[0][0]*math.pi/180)
    xy=[((p[1])*k*111320,(p[0])*110540) for p in pts]
    keep=[False]*len(pts); keep[0]=keep[-1]=True
    stack=[(0,len(pts)-1)]
    while stack:
        a,b=stack.pop()
        ax,ay=xy[a];bx,by=xy[b];dx,dy=bx-ax,by-ay;L=dx*dx+dy*dy
        mx=-1;mi=-1
        for i in range(a+1,b):
            px,py=xy[i]
            if L==0: dist=math.hypot(px-ax,py-ay)
            else:
                t=max(0,min(1,((px-ax)*dx+(py-ay)*dy)/L)); dist=math.hypot(px-ax-t*dx,py-ay-t*dy)
            if dist>mx: mx=dist;mi=i
        if mx>tol: keep[mi]=True; stack+= [(a,mi),(mi,b)]
    return [p for p,k_ in zip(pts,keep) if k_]
# --- which variants are used
used_var=collections.defaultdict(set)
for t in timed: used_var[T[t]].add(TV[t])
routes_used=set(used_var)
print('routes with timed trips',len(routes_used))
def sname(i): return S[i][0] if i in S else i
lines={};used_stops=set()
shapes={};trips={}
for rid in routes_used:
    for vi in sorted(used_var[rid]):
        v=R[rid]['variants'][vi]
        ids=[i for i in v['stops'] if i in S]
        stops=[[S[i][0],S[i][1],S[i][2]] for i in ids]
        if not stops: continue
        sk=v.get('shape')
        if sk and sk in SH:
            if sk not in lines: lines[sk]=[[round(a,4),round(b,4)] for a,b in dp(SH[sk],30)]
            p=sk
        else:
            p=[[x[1],x[2]] for x in stops]   # no road line: join the stops
        shapes[f'{rid}#{vi}']={'r':rid,'h':stops[-1][0],'p':p,'s':ids}
        used_stops.update(ids)
for t in timed:
    k=f'{T[t]}#{TV[t]}'
    if k in shapes: trips[t]=k
# --- minutes from the first stop to every stop of a variant, taken from one scheduled trip of that variant
rep={}
for t in sorted(trips):
    rep.setdefault(trips[t],t)
repset=set(rep.values()); rtimes=collections.defaultdict(dict); rstart={}
for r in csv.DictReader(open(GT+'/stop_times.txt')):
    t=r['trip_id']
    if t not in repset: continue
    sq=int(r['stop_sequence']); a=r['arrival_time'] or r['departure_time']; dpt=r['departure_time'] or r['arrival_time']
    if not a: continue
    rtimes[t].setdefault(r['stop_id'],mins(a))
    if t not in rstart or sq<rstart[t][0]: rstart[t]=(sq,mins(dpt))
def fill(raw):
    n=len(raw); o=list(raw)
    kn=[i for i,x in enumerate(o) if x is not None]
    if not kn: return [0]*n
    for i in range(n):
        if o[i] is None:
            a=max([k for k in kn if k<i],default=None); b=min([k for k in kn if k>i],default=None)
            if a is None: o[i]=o[b]
            elif b is None: o[i]=o[a]
            else: o[i]=round(o[a]+(o[b]-o[a])*(i-a)/(b-a))
    for i in range(1,n): o[i]=max(o[i],o[i-1])
    return o
for k,sh in shapes.items():
    t=rep[k]; st0=rstart[t][1] if t in rstart else 0
    sh['o']=fill([ (rtimes[t][i]-st0) if i in rtimes[t] else None for i in sh['s']])
    sh['o'][0]=0
# --- route labels
types=sorted(set(TT.values()))
tidx={x:i for i,x in enumerate(types)}
dom={}
for rid in routes_used:
    c=collections.Counter(TT.get(t,'') for t in timed if T[t]==rid and TT.get(t))
    dom[rid]=c.most_common(1)[0][0] if c else ''
gtr={r['route_id']:r for r in csv.DictReader(open(GT+'/routes.txt',encoding='utf-8'))}
routes_lbl=dict(old['routes'])
for rid in routes_used:
    r=R[rid]; nm=r['name'] or (gtr.get(rid,{}).get('route_long_name',''))
    if not nm:
        vi=sorted(used_var[rid])[0]; ids=[i for i in R[rid]['variants'][vi]['stops'] if i in S]
        if len(ids)>1: nm=f"{S[ids[0]][0]} – {S[ids[-1]][0]}"
    nums=sorted({str(v.get('number')) for vi in used_var[rid] for v in [R[rid]['variants'][vi]] if v.get('number')})
    routes_lbl[rid]=[r['code'],nm,dom[rid] or 'Other']+(['/'.join(nums)] if nums else [])
sf={'v':'vizagbusmap-2026-12','attribution':d['metadata']['attribution'],'vz':sorted(routes_used),'routes':routes_lbl,'lines':lines,'stops':{i:[S[i][0],round(S[i][1],5),round(S[i][2],5)] for i in sorted(used_stops)},'shapes':shapes,'trips':trips,'types':types,'ac':[1 if AC.get(x)=='AC' else 0 for x in types]}
json.dump(sf,open(OUT+'shapes.json','w'),separators=(',',':'),ensure_ascii=False)
sys.path.insert(0,HERE); import compact; compact.compact_file(OUT+'shapes.json')
# --- timetable
tt={'v':'vizagbusmap-2026-12','attribution':d['metadata']['attribution'],'types':types,'ac':sf['ac'],'routes':{}}
by=collections.defaultdict(lambda: collections.defaultdict(list))
for t in timed:
    k=trips.get(t)
    if not k: continue
    sh=shapes[k]; f=S[sh['s'][0]][0]; to=S[sh['s'][-1]][0]
    by[T[t]][(f,to)].append([mins(first[t][1]),mins(last[t][1]),t,tidx.get(TT.get(t,''),-1)])
for rid,dirs in by.items():
    names=set()
    for vi in used_var[rid]:
        for i in R[rid]['variants'][vi]['stops']:
            if i in S: names.add(S[i][0])
    lst=[{'f':f,'t':to,'x':sorted(x)} for (f,to),x in sorted(dirs.items(),key=lambda kv:-len(kv[1]))]
    tt['routes'][rid]={'c':routes_lbl[rid][0],'n':routes_lbl[rid][1],'y':routes_lbl[rid][2],'s':'|'.join(sorted(names)),'d':lst}
    if len(routes_lbl[rid])>3: tt['routes'][rid]['p']=routes_lbl[rid][3]
json.dump(tt,open(OUT+'timetable.json','w'),separators=(',',':'),ensure_ascii=False)
for f in ['shapes.json','timetable.json']: print(f,os.path.getsize(OUT+f))
print('shapes',len(shapes),'lines',len(lines),'points',sum(len(x) for x in lines.values()),'trips',len(trips))
