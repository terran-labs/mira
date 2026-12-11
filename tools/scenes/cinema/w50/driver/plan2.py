import json
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 2)
probe_kelp = """(() => { const out = {}; window.mira.game.scene.traverse((o) => { if (!o.isInstancedMesh) return; const n = (o.name || o.material?.name || 'unnamed'); const e = o.instanceMatrix?.array; const pts = []; if (/kelp|lantern|plume|reef|coral/i.test(n) && e) { for (let i = 0; i < Math.min(o.count, 4000); i += Math.max(1, Math.floor(o.count / 300))) pts.push([Math.round(e[i*16+12]), Math.round(e[i*16+13]), Math.round(e[i*16+14])]) } const k = out[n] ?? (out[n] = { count: 0, meshes: 0, pts: [] }); k.count += o.count; k.meshes++; if (pts.length) k.pts = k.pts.concat(pts) }); return out })()"""
plan=[]
# archipelago: high orbit, ramps, kelp probe
plan.append({"world":{"planet":"archipelago","seed":7},"info":False,"probe":probe_kelp,"timeOfDay":tod(14,0),
 "poses":[
  {"name":"orbit900","position":[0,900,700],"target":[0,0,-450],"fov":50,"steps":40},
  {"name":"orbit1500-dawn","params":{"sun.timeOfDay":tod(7,0)},"position":[600,1500,900],"target":[0,0,-300],"fov":45,"steps":40},
  {"name":"ramp","params":{"sun.timeOfDay":tod(16.5,-120)},"position":[-122,30,-680],"target":[-122,12,-729],"fov":45,"steps":30},
 ]})
# volcanic: cave mouth outside/inside, rim golden hour variants
mouth=(299,74.4,-881); d=(-0.92,-0.391)
out_cam=[mouth[0]-d[0]*26, mouth[1]+3.5, mouth[2]-d[1]*26]
in_cam=[mouth[0]+d[0]*44+(-d[1])*(-8), mouth[1]+1.5, mouth[2]+d[1]*44+(d[0])*(-8)]
plan.append({"world":{"planet":"volcanic","seed":7},"info":False,"timeOfDay":tod(16,300),
 "poses":[
  {"name":"cave-out","position":out_cam,"target":[mouth[0]+d[0]*20,mouth[1]+2,mouth[2]+d[1]*20],"fov":45},
  {"name":"cave-in","position":in_cam,"target":[mouth[0]-d[0]*10,mouth[1]+3,mouth[2]-d[1]*10],"fov":50},
 ]+[{"name":f"rim-{h}","params":{"sun.timeOfDay":tod(h,90)},"position":{"landmark":"road","road":"rim","along":30,"right":5,"up":1.0},"target":{"landmark":"road","along":-20},"fov":40,"steps":25} for h in (16.6,17.0,17.4)]
  +[{"name":"lake-over-rim","params":{"sun.timeOfDay":tod(17.0,40)},"position":{"landmark":"rim","bearing":20,"out":-4,"up":2},"target":{"landmark":"summit","up":-15},"fov":45,"steps":25}]})
# ares: sunset over the plain near spawn, looking west
plan.append({"world":{"planet":"ares","seed":7},"info":False,"timeOfDay":tod(17,500),
 "poses":[{"name":f"plain-{h}","params":{"sun.timeOfDay":tod(h,500)},"position":[560,22,-680],"target":[300,30,-690],"fov":45,"steps":25} for h in (16.8,17.4,17.9,18.3)]})
# alpine night meadow with aurora and comet
plan.append({"world":{"planet":"alpine","seed":7,"query":{"aurora":"1","comet":"1"}},"info":False,"timeOfDay":tod(21.5,480),
 "poses":[{"name":"meadow-night","position":[468,18.5,20],"target":[480,16.5,6],"fov":40,"steps":40},
          {"name":"meadow-sky","position":[470,18,24],"target":[500,40,-30],"fov":50,"steps":20},
          {"name":"meadow-dusk","params":{"sun.timeOfDay":tod(19.3,480)},"position":[468,18.5,20],"target":[480,16.5,6],"fov":40,"steps":40}]})
json.dump(plan,open('/tmp/mira-535-driver/plan2.json','w'),indent=0)
print(json.dumps([[p['world']['planet'],[q['name'] for q in p['poses']]] for p in plan]))
