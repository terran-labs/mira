import json, math
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 2)
def look(cx,cz,dist,bear,up,ty=None,fov=40,name='',h=16.0,cy=None):
    b=math.radians(bear); x=cx-math.sin(b)*dist; z=cz-math.cos(b)*dist
    return {"name":name,"params":{"sun.timeOfDay":tod(h,x)},"position":{"x":round(x,1),"z":round(z,1),"up":up},"target":[cx,cy if cy is not None else (ty or 10),cz],"fov":fov,"steps":30}
bed = """(() => { const t = window.mira.terrain, out = []; for (let z = -1000; z < 1000; z += 48) for (let x = -1000; x < 1000; x += 48) { const h = t.heightAt(x, z); if (h < -6 && h > -24) { let land = false; for (const [dx, dz] of [[60,0],[-60,0],[0,60],[0,-60]]) if (t.heightAt(x + dx, z + dz) > 1) land = true; if (land) out.push([x, Math.round(h), z]) } } return out.slice(0, 80) })()"""
dust = """(() => { const r = {}; window.mira.game.scene.traverse((o) => { if (!o.isMesh) return; const n = o.name || 'unnamed'; if (/dust|devil|whirl/i.test(n)) { const p = o.getWorldPosition(o.position.clone()); (r[n] ??= []).push([Math.round(p.x), Math.round(p.y), Math.round(p.z), o.isInstancedMesh ? o.count : 1]) } }); return r })()"""
alpine=[look(-509,-603,70,45,14,cy=12,name='rec-alpine-mon-a',h=16.5),look(-509,-603,70,200,14,cy=12,name='rec-alpine-mon-b',h=16.5),
        look(369,-115,26,60,3,cy=16,name='springs-low',fov=40,h=17.6)]
for i,b in enumerate((0,90,180,270)):
    alpine.append({"name":f"dusk-moon-{b}","params":{"sun.timeOfDay":tod(19.0,-416)},"position":{"x":-416,"z":-544,"up":3},"target":[-416-math.sin(math.radians(b))*200,60,-544-math.cos(math.radians(b))*200],"fov":60,"steps":20})
alpine.append({"name":"night-waves","params":{"sun.timeOfDay":tod(22,-509)},"position":{"x":-470,"z":-640,"up":2},"target":[-560,0,-700],"fov":45,"steps":30})
plan=[
 {"world":{"planet":"alpine","seed":7,"query":{"weather":"0"}},"info":False,"probe":bed,"poses":alpine},
 {"world":{"planet":"ice","seed":7,"query":{"weather":"0"}},"info":False,"poses":[look(-322,-602,70,30,14,cy=22,name='rec-ice-mon',h=16.0)]},
 {"world":{"planet":"desert","seed":7,"query":{"weather":"0"}},"info":False,"poses":[look(-420,205,70,30,14,cy=8,name='rec-desert-spine',h=16.0),look(536,192,26,60,3,cy=26,name='springs-desert',h=17.6)]},
 {"world":{"planet":"swamp","seed":7,"query":{"weather":"0"}},"info":False,"probe":bed,"poses":[{"name":"swamp-spawn","params":{"sun.timeOfDay":tod(17,508)},"position":{"landmark":"spawn","up":20,"out":40,"bearing":180},"target":{"landmark":"spawn"},"fov":55,"steps":30}]},
 {"world":{"planet":"ares","seed":7},"info":False,"probe":dust,"poses":[{"name":"mars-sunset","params":{"sun.timeOfDay":tod(17.35,130)},"position":{"x":130,"z":128,"up":3},"target":[-200,40,128],"fov":34,"steps":30}]},
]
json.dump(plan,open('/tmp/mira-535-driver/plan7.json','w'))
