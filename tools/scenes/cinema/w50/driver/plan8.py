import json, math
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 2)
def pose(name,pos,tgt,fov,h,safety=True,steps=30):
    x=pos[0] if isinstance(pos,list) else pos['x']
    return {"name":name,"params":{"sun.timeOfDay":tod(h,x)},"position":pos,"target":tgt,"fov":fov,"steps":steps,"safety":safety}
grot = """(() => { const g = window.mira.terrain.grottos; const f = g?.footprints ?? g?.sites ?? null; return { keys: g ? Object.keys(g).slice(0, 30) : null, footprints: Array.isArray(f) ? f.slice(0, 20).map((s) => ({ x: Math.round(s.x), z: Math.round(s.z), r: Math.round(s.radius ?? s.r ?? 0) })) : f, param: window.mira.params.get('world.grottos')?.value } })()"""
R=(-509,-603)
def ring(b,d,up,h,name,ty=12,fov=36):
    r=math.radians(b); x=R[0]-math.sin(r)*d; z=R[1]-math.cos(r)*d
    return pose(name,{"x":round(x,1),"z":round(z,1),"up":up},[R[0],ty,R[1]],fov,h)
al=[ring(200,70,6,17.2,'rec-A-road-sea'),ring(45,70,6,17.2,'rec-B-peaks'),ring(200,110,32,17.2,'rec-C-crane',ty=6,fov=42)]
for (x,y,z) in ((-472,-17,-856),(-424,-11,-856),(-520,-10,-808)):
    al.append(pose(f'kelp-{x}-{z}',[x,y+4,z+20],[x,y+1,z-20],50,16,safety=False))
for b in (60,150,240,330):
    r=math.radians(b); al.append(pose(f'moon-{b}',{"x":-416,"z":-544,"up":2},[-416-math.sin(r)*200,110,-544-math.cos(r)*200],60,19.2))
al.append(pose('night-sea',{"x":-480,"z":-770,"up":2},[-480,-1,-880],45,22))
sw=[pose(f'kelp-{x}-{z}',[x,y+4,z+20],[x,y+1,z-20],50,16,safety=False) for (x,y,z) in ((440,-14,344),(392,-16,392),(488,-16,488))]
plan=[{"world":{"planet":"alpine","seed":7,"query":{"weather":"0"}},"info":False,"probe":grot,"poses":al},
      {"world":{"planet":"swamp","seed":7,"query":{"weather":"0"}},"info":False,"probe":grot,"poses":sw}]
json.dump(plan,open('/tmp/mira-535-driver/plan8.json','w'))
