import json, math
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 3)
R=(-509,-603)
b=math.radians(200); cx=R[0]-math.sin(b)*110; cz=R[1]-math.cos(b)*110
roads = """(() => { const t = window.mira.terrain, out = []; for (const r of t.roadPaths()) { const near = r.points.filter((p) => Math.hypot(p.x + 509, p.z + 603) < 250); if (near.length) out.push({ kind: r.kind, n: near.length, pts: near.filter((_, i) => i % 2 === 0).map((p) => [Math.round(p.x), Math.round(p.y * 10) / 10, Math.round(p.z)]) }) } const k = window.mira.game.scene.children.find((o) => 'sunDirection' in o); const s = k.sunDirection.value; const m = t.data?.monument; return { roads: out, sun: [s.x, s.y, s.z], monument: m ? Object.fromEntries(Object.entries(m).filter(([, v]) => typeof v !== 'object')) : null, ringGround: t.heightAt(-509, -603) } })()"""
poses=[]
for h in (17.4,17.8,18.1):
    poses.append({"name":f"C-{h}","params":{"sun.timeOfDay":tod(h,cx)},"position":{"x":round(cx,1),"z":round(cz,1),"up":32},"target":[R[0],6,R[1]],"fov":42,"steps":40})
poses.append({"name":"C-17.8-lessfog","params":{"sun.timeOfDay":tod(17.8,cx),"weather.fogDensity":0.0001},"position":{"x":round(cx,1),"z":round(cz,1),"up":32},"target":[R[0],6,R[1]],"fov":42,"steps":40})
plan=[{"world":{"planet":"alpine","seed":7,"query":{"weather":"0"}},"info":False,"probe":roads,"timeOfDay":tod(17.8,cx),"poses":poses}]
json.dump(plan,open('/tmp/mira-535-driver/plan9.json','w')); print(round(cx,1),round(cz,1))
