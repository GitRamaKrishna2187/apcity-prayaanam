# Builds public/data/<city>/{shapes,timetable}.json for every city except Visakhapatnam, and the
# whole state (andhra-pradesh), from the reclaim.city GTFS. See README.md.
import csv,json,math,collections,os,sys
HERE=os.path.dirname(os.path.abspath(__file__))
GT=os.environ.get('GTFS_DIR',os.path.join(HERE,'gtfs'))
OUTD=os.environ.get('OUT_DIR',os.path.join(HERE,'..','public','data'))+'/'
VZ=os.environ.get('VIZAG_JSON',os.path.join(HERE,'vizag-bus-schedule.json'))  # only its AC table is used
# id: name, centre lat/lon, half-extent in degrees; keep in sync with lib/cities.ts
CITIES=json.load(open(os.path.join(HERE,'cities_cfg.json')))
sys.path.insert(0,HERE); import compact  # shrinks shapes.json after each write
want=sys.argv[1:] or [c for c in CITIES if c not in ('visakhapatnam','andhra-pradesh')]
TOL=200 if 'andhra-pradesh' in want else 30
AC=json.load(open(VZ))['airConditioning']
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
        if mx>tol: keep[mi]=True; stack+=[(a,mi),(mi,b)]
    return [p for p,k_ in zip(pts,keep) if k_]
stops={r['stop_id']:(r['stop_name'],float(r['stop_lat']),float(r['stop_lon'])) for r in csv.DictReader(open(GT+'/stops.txt',encoding='utf-8'))}
routes={r['route_id']:r for r in csv.DictReader(open(GT+'/routes.txt',encoding='utf-8'))}
trips={r['trip_id']:r for r in csv.DictReader(open(GT+'/trips.txt',encoding='utf-8'))}
st=collections.defaultdict(list)
for r in csv.DictReader(open(GT+'/stop_times.txt')):
    st[r['trip_id']].append((int(r['stop_sequence']),r['stop_id'],r['arrival_time'],r['departure_time']))
for l in st.values(): l.sort()
rstops=collections.defaultdict(set)
for t,l in st.items(): rstops[trips[t]['route_id']].update(s for _,s,_,_ in l)
def mins(s):
    h,m=s.split(':')[:2]; return int(h)*60+int(m)
need_shapes=None
def load_shapes(ids):
    out=collections.defaultdict(list)
    for r in csv.DictReader(open(GT+'/shapes.txt')):
        if r['shape_id'] in ids: out[r['shape_id']].append((int(r['shape_pt_sequence']),float(r['shape_pt_lat']),float(r['shape_pt_lon'])))
    return {k:[[a,b] for _,a,b in sorted(v)] for k,v in out.items()}
# decide routes per city
sel={}
for cid in want:
    nm,la,lo,h=CITIES[cid]['name'],CITIES[cid]['lat'],CITIES[cid]['lon'],CITIES[cid]['ext']
    sel[cid]=sorted(rid for rid,ss in rstops.items() if any(abs(stops[s][1]-la)<=h and abs(stops[s][2]-lo)<=h*1.15 for s in ss if s in stops))
sh_ids=set()
for cid in want:
    for t,tr in trips.items():
        pass
rset={cid:set(v) for cid,v in sel.items()}
for t,tr in trips.items():
    if any(tr['route_id'] in s for s in rset.values()) and tr.get('shape_id'): sh_ids.add(tr['shape_id'])
print('loading',len(sh_ids),'shapes'); SHP=load_shapes(sh_ids)
types_all=sorted({tr['trip_type'] for tr in trips.values() if tr.get('trip_type')})
for cid in want:
    c=CITIES[cid]; la,lo,h=c['lat'],c['lon'],c['ext']
    pad=0.35  # keep the part of each line within ~35 km of the city box, so the file stays small
    inb=lambda a,b: (la-h-pad)<=a<=(la+h+pad) and (lo-(h+pad)*1.15)<=b<=(lo+(h+pad)*1.15)
    rs=set(sel[cid]); lines={};shapes={};tripmap={};used=set();var_idx={}
    by=collections.defaultdict(lambda: collections.defaultdict(list)); dom=collections.defaultdict(collections.Counter)
    vcount=collections.Counter()
    for t,tr in trips.items():
        rid=tr['route_id']
        if rid not in rs or t not in st: continue
        ids=[s for _,s,_,_ in st[t] if s in stops]
        if len(ids)<2: continue
        key=(rid,tuple(ids))
        if key not in var_idx:
            vi=vcount[rid]; vcount[rid]+=1; var_idx[key]=vi
            keep=[s for s in ids if inb(stops[s][1],stops[s][2])]
            sid=tr.get('shape_id')
            if sid in SHP:
                pts=SHP[sid]; cl=[p for p in pts if inb(p[0],p[1])]
                lk=sid
                if lk not in lines: lines[lk]=[[round(a,4),round(b,4)] for a,b in dp(cl if len(cl)>1 else pts,TOL)]
                p=lk
            else: p=[[stops[s][1],stops[s][2]] for s in keep]
            kk=keep or ids; sl=[x for x in st[t] if (x[2] or x[3])]; start=mins(sl[0][3] or sl[0][2]) if sl else 0; tm={}
            for _,sid,arr,dd in sl: tm.setdefault(sid,mins(arr or dd)-start)
            o=[tm.get(i) for i in kk]; 
            if o: o[0]=0
            for i in range(1,len(o)):
                o[i]=max(o[i] if o[i] is not None else o[i-1], o[i-1])
            shapes[f'{rid}#{vi}']={'r':rid,'h':stops[ids[-1]][0],'p':p,'s':kk,'o':o}
            used.update(keep or ids)
        vi=var_idx[key]; k=f'{rid}#{vi}'; tripmap[t]=k
        ty=tr.get('trip_type') or 'Other'; dom[rid][ty]+=1
        by[rid][(stops[ids[0]][0],stops[ids[-1]][0])].append([mins(st[t][0][3] or st[t][0][2]),mins(st[t][-1][2] or st[t][-1][3]),t,types_all.index(ty) if ty in types_all else -1])
    lbl={}
    for rid in rs:
        r=routes[rid]; lbl[rid]=[r['route_short_name'],r['route_long_name'],(dom[rid].most_common(1)[0][0] if dom[rid] else 'Other')]
    sf={'v':'gtfs-reclaim-2026-11','attribution':'Routes & schedules: reclaim.city (ODbL) · unofficial data','city':cid,'vz':sorted(rid for rid in rs if rid in by),
        'routes':lbl,'lines':lines,'stops':{i:[stops[i][0],round(stops[i][1],5),round(stops[i][2],5)] for i in sorted(used)},'shapes':shapes,'trips':tripmap,
        'types':types_all,'ac':[1 if AC.get(x)=='AC' else 0 for x in types_all]}
    tt={'v':sf['v'],'attribution':sf['attribution'],'types':types_all,'ac':sf['ac'],'routes':{}}
    for rid,dirs in by.items():
        names=set()
        for k,s in shapes.items():
            if s['r']==rid:
                for i in s['s']: names.add(stops[i][0])
        tt['routes'][rid]={'c':lbl[rid][0],'n':lbl[rid][1],'y':lbl[rid][2],'s':'|'.join(sorted(names)),
            'd':[{'f':f,'t':to,'x':sorted(x)} for (f,to),x in sorted(dirs.items(),key=lambda kv:-len(kv[1]))]}
    os.makedirs(OUTD+cid,exist_ok=True)
    json.dump(sf,open(OUTD+cid+'/shapes.json','w'),separators=(',',':'),ensure_ascii=False)
    compact.compact_file(OUTD+cid+'/shapes.json')
    json.dump(tt,open(OUTD+cid+'/timetable.json','w'),separators=(',',':'),ensure_ascii=False)
    print(cid,'routes',len(sf['vz']),'trips',len(tripmap),'shapes.json',os.path.getsize(OUTD+cid+'/shapes.json')//1024,'KB','timetable',os.path.getsize(OUTD+cid+'/timetable.json')//1024,'KB')
