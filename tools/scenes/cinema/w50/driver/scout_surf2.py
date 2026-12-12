import json, copy
base = json.load(open('/tmp/mira-535-driver/scout-surf/a.json'))
spots = {"g": ([631, -250], [631, -140]), "h": ([560, -182], [700, -188]), "i": ([700, -230], [610, -150])}
for k, (c, t) in spots.items():
    s = copy.deepcopy(base); s['name'] = f'scout-surf-{k}'; s['duration'] = 6.0
    s['camera'] = {"type": "free", "safety": {"ground": True, "liquid": True, "clearance": 0.6}, "keys": [
        {"t": 0, "position": {"x": c[0], "z": c[1], "up": 3}, "target": {"x": t[0], "z": t[1], "up": 0}, "fov": 55},
        {"t": 6, "position": {"x": c[0], "z": c[1], "up": 3}, "target": {"x": t[0], "z": t[1], "up": 0}, "fov": 55}]}
    json.dump(s, open(f'/tmp/mira-535-driver/scout-surf/{k}.json', 'w'), indent=2)
print('ok')
