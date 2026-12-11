import json, math, copy
base = json.load(open('/private/tmp/mira-535-film603/tools/scenes/cinema/w50/26a-close-meadow-alpine.json'))
C = (70, 196)
for h in (0, 60, 120, 180, 240, 300):
    s = copy.deepcopy(base)
    a = math.radians(h)
    f = (-math.sin(a), -math.cos(a)); r = (math.cos(a), -math.sin(a))
    s['name'] = f'scout-meadow-h{h}'
    s['preroll'] = 25
    s['duration'] = 1.0
    bx, bz = C[0] + f[0]*11 + r[0]*2, C[1] + f[1]*11 + r[1]*2
    s['bots']['cues'][0]['place'] = {"at": [round(bx,1), round(bz,1)], "face": [round(bx + r[0]*10,1), round(bz + r[1]*10,1)], "speed": 0}
    T = [round(C[0] + f[0]*60,1), 55, round(C[1] + f[1]*60,1)]
    s['camera']['keys'] = [{"t":0,"position":{"x":C[0],"z":C[1],"up":0.5},"target":T,"fov":50},{"t":1,"position":{"x":C[0],"z":C[1],"up":0.5},"target":T,"fov":50}]
    json.dump(s, open(f'/tmp/mira-535-driver/scout-meadow/h{h}.json','w'), indent=2)
print('ok')
