import json, copy
base = json.load(open('/private/tmp/mira-535-film603/tools/scenes/cinema/w50/22e-omega-surf-sample.json'))
spots = {"a": ([630, 20], [700, -20]), "b": ([600, 0], [660, -60]), "c": ([640, 40], [720, 40]), "d": ([560, -20], [620, -80]),
         "e": ([620, 12], [660, 60]), "f": ([600, 30], [600, -40])}
for k, (c, t) in spots.items():
    s = copy.deepcopy(base); s['name'] = f'scout-surf-{k}'; s['duration'] = 3.0
    s.pop('input', None); s['bots'] = {"bots": 0, "player": False, "end": 0.5, "cues": []}
    s['camera'] = {"type": "free", "safety": {"ground": True, "liquid": True, "clearance": 0.6}, "keys": [
        {"t": 0, "position": {"x": c[0], "z": c[1], "up": 2.5}, "target": {"x": t[0], "z": t[1], "up": 0}, "fov": 55},
        {"t": 3, "position": {"x": c[0], "z": c[1], "up": 2.5}, "target": {"x": t[0], "z": t[1], "up": 0}, "fov": 55}]}
    json.dump(s, open(f'/tmp/mira-535-driver/scout-surf/{k}.json', 'w'), indent=2)
print('ok')
