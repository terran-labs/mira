import json
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 2)
probe_sea = """(() => { const g = []; window.mira.game.scene.traverse((o) => { if (o.name === 'seabed-life') g.push(o) }); const out = {}; for (const root of g) root.traverse((o) => { if (!o.isInstancedMesh) return; const e = o.instanceMatrix.array, pts = []; const step = Math.max(1, Math.floor(o.count / 400)); for (let i = 0; i < o.count; i += step) pts.push([Math.round(e[i*16+12]), Math.round(e[i*16+13]), Math.round(e[i*16+14])]); const k = out[o.name || 'unnamed'] ?? (out[o.name || 'unnamed'] = { count: 0, pts: [] }); k.count += o.count; k.pts = k.pts.concat(pts) }); return out })()"""
arch_rim=[{"name":f"rim-{h}","params":{"sun.timeOfDay":tod(h,80)},"position":{"landmark":"road","road":"rim","along":28,"right":-5,"up":1.0},"target":{"landmark":"road","along":-30},"fov":38,"steps":25} for h in (16.8,17.4,17.9)]
arch_lake=[{"name":"lake-across","params":{"sun.timeOfDay":tod(17.4,-60)},"position":{"landmark":"rim","bearing":120,"out":3,"up":3},"target":{"landmark":"landing"},"fov":40,"steps":25}]
omega=[{"name":"omega-shore","params":{"sun.timeOfDay":tod(17.2,18)},"position":[18,1.2,58],"target":[0,3,28],"fov":40,"steps":25}]
clouds=[{"name":f"dawn-y{y}","params":{"sun.timeOfDay":tod(6.6,-300)},"position":[-300,y,400],"target":[300,y+40,400],"fov":45,"steps":30} for y in (150,300,500,800)]
plan=[
 {"world":{"planet":"archipelago","seed":7},"info":False,"probe":probe_sea,"poses":arch_rim+arch_lake+omega+clouds},
 {"world":{"planet":"alpine","seed":7,"query":{"aurora":"1","comet":"1"}},"info":False,"params":{"sky.auroraActivity":1,"weather.auroraFrequency":1,"weather.cometFrequency":1},"timeOfDay":tod(22,-416),
  "poses":[{"name":"aurora-up","position":[-416,22,-544],"target":[-380,90,-650],"fov":50,"steps":60},
           {"name":"aurora-meadow","position":[-430,19.5,-530],"target":[-400,22,-580],"fov":40,"steps":30},
           {"name":"aurora-other","position":[-416,22,-544],"target":[-450,80,-440],"fov":50,"steps":30}]},
 {"world":{"planet":"ares","seed":7},"info":False,"timeOfDay":tod(17.2,96),
  "poses":[{"name":f"flats-{h}","params":{"sun.timeOfDay":tod(h,96)},"position":[130,23,128],"target":[-150,32,128],"fov":40,"steps":25} for h in (16.9,17.2,17.5)]},
]
json.dump(plan,open('/tmp/mira-535-driver/plan3.json','w'))
