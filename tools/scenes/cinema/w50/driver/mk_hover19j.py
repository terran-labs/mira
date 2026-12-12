"""Hovercraft 19j: the #619 stunt solver's shelf route (hover-shelf-14.json fragment, copied as is) on alpine 7 with the
coordinator's camera notes: a steep look-down from above so the shallow bed reads, the waterline held as the craft sinks,
a small craft underwater with the surface and sun shafts in frame, a slow orbit. Times are timeline times (lead 5)."""
import json, math
W = '/private/tmp/mira-535-film1100/tools/scenes/cinema/w50/'
fr = json.load(open('/Users/vtn/dev/Mira-media/weeks/2026-W50/work/tools-demos/scout-stunts/hover-shelf-14.json'))['fragment']
base = json.load(open(W + '19i-hover-shallow-kelp.json'))
L = fr['lead']; T = lambda f: round(f + L, 2)
def make(name, duration, orbit_deg):
    s = {k: v for k, v in base.items() if k not in ('bots', 'axes', 'input', 'camera', 'start', 'lead', 'preroll', 'duration', 'playerChoice')}
    s.update(name=name, channel='beta', timeOfDay=15.57, duration=duration, preroll=fr['preroll'], lead=L,
             start=fr['start'], playerChoice=fr['playerChoice'], axes=fr['axes'], input=fr['input'])
    s['world'] = {**fr['world'], 'query': {'weather': '0'}, 'params': {**fr['world'].get('params', {}), 'world.spaceBases': 0, 'bots.count': 0, 'water.abyssalFauna': 2}}
    s['bots'] = {"bots": 0, "player": True, "end": 0.5, "cues": []}
    k = [{"t": 0, "offset": [3.0, 10.0, 8.0], "aim": [0, -1.0, -9], "fov": 50, "ease": "inOut"},
         {"t": T(1.2), "offset": [3.2, 8.5, 7.5], "aim": [0, -1.0, -7], "fov": 50, "ease": "inOut"},
         {"t": T(2.0), "offset": [3.8, 2.0, 6.5], "aim": [0, -0.8, -3], "fov": 54, "ease": "inOut"},
         {"t": T(2.6), "offset": [4.2, 1.45, 6.0], "aim": [0, -0.6, -2], "fov": 56, "ease": "inOut"},   # the waterline across the lens
         {"t": T(3.2), "offset": [4.6, 2.05, 6.0], "aim": [0, -0.4, -1], "fov": 56, "ease": "inOut"},   # held as the craft sinks
         {"t": T(3.9), "offset": [6.0, 1.2, 6.5], "aim": [0, 1.0, 0], "fov": 58, "ease": "inOut"}]
    a0 = math.degrees(math.atan2(6.5, 6.0)); start, span = T(3.9), duration - 3.9
    steps = max(3, int(orbit_deg // 30))
    for i in range(1, steps + 1):
        a = math.radians(a0 - orbit_deg * i / steps)
        k.append({"t": round(start + span * i / steps, 2), "offset": [round(9*math.cos(a), 2), -0.6, round(9*math.sin(a), 2)], "aim": [0, 1.3, 0], "fov": 60})
    s['camera'] = {"type": "follow", "subject": "player", "frame": "heading", "safety": False, "keys": k}
    s['about'] = ("Hover couplet (owner, cut 12): the #619 stunt solver's route on alpine 7's 5 m shelf (already at 11.7 m/s on frame one; "
      "Space at film 1.5 s and an eased 2 s nose-down to 2.5 m; S-curves at 7 to 8.5 m/s through a kelp lane into clear water; kelp >= 4.17 m "
      "from the hull, bed >= 3 m below). Camera: a steep look-down so the shallow bed reads, the waterline held as it sinks, then a small "
      "craft under the surface and sun shafts with a slow orbit. 12:30 local, bases off.")
    json.dump(s, open(W + name.replace('w50-', '') + '.json', 'w'), indent=2); print('wrote', name)
make('w50-19j-hover-solved', 8.49, 120)
make('w50-19j-hover-solved-long', 14.0, 330)
