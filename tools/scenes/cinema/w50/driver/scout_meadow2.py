import json, math, copy, sys
base = json.load(open('/private/tmp/mira-535-film603/tools/scenes/cinema/w50/26a-close-meadow-alpine.json'))
C = (70, 196)
for h in (200, 225, 250):
    s = copy.deepcopy(base)
    a = math.radians(h)
    f = (-math.sin(a), -math.cos(a)); r = (math.cos(a), -math.sin(a))
    s['name'] = f'scout2-meadow-h{h}'; s['preroll'] = 25; s['duration'] = 2.0
    bx, bz = C[0] + f[0]*10 - r[0]*1.5, C[1] + f[1]*10 - r[1]*1.5
    s['bots']['cues'][0]['place'] = {"at": [round(bx,1), round(bz,1)], "face": [round(bx + r[0]*10,1), round(bz + r[1]*10,1)], "speed": 0}
    T = {"x": round(C[0] + f[0]*60,1), "z": round(C[1] + f[1]*60,1), "up": 16}
    P = {"x": C[0], "z": C[1], "up": 0.4}
    s['camera']['keys'] = [{"t":0,"position":P,"target":T,"fov":54},{"t":2,"position":P,"target":T,"fov":54}]
    json.dump(s, open(f'/tmp/mira-535-driver/scout-meadow/s2-h{h}.json','w'), indent=2)
