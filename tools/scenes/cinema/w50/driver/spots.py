import json, math
def load(w):
    d=json.load(open(f'/tmp/mira-535-scout/{w}.json')); F=d['fine']; N=len(F)
    def h(x,z): return F[int(((z+1024)//32)%N)][int(((x+1024)//32)%N)]
    return d,h
# alpine: flat dry ground 14-60 m, |z| 380-620, low local relief
d,h=load('alpine7'); res=[]
for x in range(-960,961,32):
  for z in list(range(-640,-380,32))+list(range(384,641,32)):
    v=h(x,z)
    if v!=int(v) or v<14 or v>80: continue
    nb=[h(x+dx,z+dz) for dx in (-64,-32,0,32,64) for dz in (-64,-32,0,32,64)]
    if any(n!=int(n) for n in nb): continue
    rel=max(nb)-min(nb)
    # something tall within 150-400 m for a backdrop
    back=max(h(x+r*math.cos(a),z+r*math.sin(a)) for r in (200,300,400) for a in [i*math.pi/8 for i in range(16)])
    res.append((rel, -back, x, z, v, back))
res.sort(); print('alpine meadows (relief, x, z, h, backdrop):', [(r[0],r[2],r[3],r[4],r[5]) for r in res[:8]])
# ares: flat plain away from spawn (508,-672) by >150 m, view west
d,h=load('ares7'); res=[]
for x in range(-960,961,32):
  for z in range(-960,961,32):
    if math.hypot(x-508,z+672)<200: continue
    v=h(x,z)
    nb=[h(x+dx,z) for dx in range(-320,1,32)]+[h(x,z+dz) for dz in (-64,0,64)]
    rel=max(nb)-min(nb)
    res.append((rel,x,z,v))
res.sort(); print('ares flats looking west (relief, x, z, h):', res[:8])
# archipelago north coast beach z 40-120, x -150..150: shore where land meets water
d,h=load('archipelago7')
for x in range(-160,161,32):
    col=[(z,h(x,z)) for z in range(-40,200,16)]
    shore=[z for (z,v),(z2,v2) in zip(col,col[1:]) if v==int(v) and v2!=int(v2)]
    print('arch x',x,'shore z',shore, [v for z,v in col][:10])
