import json, copy
base = json.load(open('/private/tmp/mira-535-film603/tools/scenes/cinema/w50/18b-cold-open-sunrise.json'))
for y in (300, 420, 520, 650):
    s = copy.deepcopy(base); s['name'] = f'skyalt-{y}'; s['duration'] = 1.0
    s.pop('axes', None); s.pop('input', None)
    s['camera'] = {"type": "free", "safety": False, "keys": [
      {"t": 0, "position": [640, y, 600], "target": [900, y + 40, 560], "fov": 60},
      {"t": 1, "position": [640, y, 600], "target": [900, y + 40, 560], "fov": 60}]}
    json.dump(s, open(f'/tmp/mira-535-driver/scout-meadow/skyalt-{y}.json', 'w'), indent=2)
