import json
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 2)
probe_bed = """(() => { const t = window.mira.terrain, out = []; for (let z = -40; z <= 420; z += 20) { const row = []; for (let x = -320; x <= 320; x += 20) row.push(Math.round(t.heightAt(x, z))); out.push(row) } const v = t.roadPaths().find((r) => r.kind === 'volcano'), r = t.roadPaths().find((r) => r.kind === 'rim'); return { bed: out, volcanoEnd: v.points.slice(-40).filter((_, i) => i % 4 === 0).map((p) => [Math.round(p.x), Math.round(p.y), Math.round(p.z)]), rim: r.points.filter((_, i) => i % 3 === 0).map((p) => [Math.round(p.x), Math.round(p.y), Math.round(p.z)]), sea: t.liquidHeightAt(0, 300) } })()"""
under=[{"name":f"under-{x}-{z}","position":[x,-5,z],"target":[x,-9,z-40],"fov":50,"safety":False,"steps":30} for (x,z) in ((-100,110),(0,140),(100,120),(-200,90),(60,200))]
rimv=[{"name":"rim-lake","params":{"sun.timeOfDay":tod(17.0,60)},"position":{"landmark":"landing","up":6},"target":{"landmark":"summit","up":-6},"fov":45,"steps":25},
      {"name":"rim-crest","params":{"sun.timeOfDay":tod(17.0,60)},"position":{"landmark":"road","road":"rim","along":22,"right":2,"up":0.9},"target":{"landmark":"road","along":-25},"fov":36,"steps":25}]
plan=[
 {"world":{"planet":"archipelago","seed":7,"query":{"weather":"0"}},"info":False,"probe":probe_bed,"timeOfDay":tod(15,0),"poses":under+rimv},
 {"world":{"planet":"alpine","seed":7,"query":{"aurora":"1","comet":"1"}},"info":False,"params":{"sky.auroraActivity":1,"weather.auroraFrequency":1,"weather.cometFrequency":1},"timeOfDay":tod(20.2,-416),
  "poses":[{"name":"dusk-grass","position":[-430,18.2,-530],"target":[-416,17,-548],"fov":38,"steps":60},
           {"name":"night-grass","params":{"sun.timeOfDay":tod(21.3,-416)},"position":[-430,18.2,-530],"target":[-416,17,-548],"fov":38,"steps":60},
           {"name":"night-wide","params":{"sun.timeOfDay":tod(21.3,-416)},"position":[-440,19.5,-520],"target":[-390,40,-600],"fov":45,"steps":30}]},
]
json.dump(plan,open('/tmp/mira-535-driver/plan4.json','w'))
