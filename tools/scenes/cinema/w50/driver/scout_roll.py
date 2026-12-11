import json, math, copy
base = json.load(open('/private/tmp/mira-535-film603/tools/scenes/cinema/w50/26a-close-meadow-alpine.json'))
C = (68, 198); H = 333
a = math.radians(H); f = (-math.sin(a), -math.cos(a)); r = (math.cos(a), -math.sin(a))
for name, roll in (('m', -6), ('p', 6)):
    s = copy.deepcopy(base); s['name'] = f'scout-roll-{name}'; s['duration'] = 2.0
    bx, bz = C[0] + f[0]*12 + r[0]*1.5, C[1] + f[1]*12 + r[1]*1.5
    s['bots']['cues'][0]['place'] = {"at": [round(bx,1), round(bz,1)], "face": [round(bx - r[0]*10,1), round(bz - r[1]*10,1)], "speed": 0}
    P = {"x": C[0], "z": C[1], "up": 0.4}; T = {"x": round(C[0]+f[0]*60,1), "z": round(C[1]+f[1]*60,1), "up": 22}
    s['camera']['keys'] = [{"t":0,"position":P,"target":T,"fov":66,"roll":roll},{"t":2,"position":P,"target":T,"fov":66,"roll":roll}]
    json.dump(s, open(f'/tmp/mira-535-driver/scout-meadow/roll-{name}.json','w'), indent=2)
