"""Hovercraft 19i (owner, cut 12 notes on 19h): slower, shallower, the surface crossing held, curves under water among
kelp and creatures. Route from the #619 scout's rank-1 shelf on alpine 7: channel (-237.9, 325.5) to (-286.1, 338.5),
bearing 105, 4.9 to 5.6 m deep, kelp both sides (>= 4.5 m clear), jellies and a manta near; local 12:30 (tod 15.57)."""
import json, math
W = '/private/tmp/mira-535-film1100/tools/scenes/cinema/w50/'
base = json.load(open(W + '19h-hover-gentle-dive.json'))
B = math.radians(105); f = (-math.sin(B), -math.cos(B))           # travel direction, (-0.966, 0.259)
A = (-237.9, 325.5)                                               # the channel's start, where the sink begins
V, L = 11.0, 2.0
def back(m): return [round(A[0] - f[0]*m, 1), round(A[1] - f[1]*m, 1)]
def make(name, duration, orbit_deg, about):
    h = json.loads(json.dumps(base))
    h.update(name=name, channel='beta', preroll=3, lead=L, duration=duration, timeOfDay=15.57)
    h['world']['params'] = {**h['world'].get('params', {}), 'world.spaceBases': 0}
    T = lambda s: round(s + L, 2)                                  # film seconds to timeline
    h['bots']['cues'][0]['place'] = {"at": back(V*(L + 3.2)), "heading": 105, "speed": V}
    h['input'] = [{"at": 0.0, "code": "KeyW", "down": True}, {"at": T(3.0), "code": "Space", "down": True},
                  {"at": T(3.1), "code": "Space", "down": False}]
    # Throttle W held; z: a gentle 2 s nose-down to about 2.5 m, then level; x: slow S-curves under water.
    ax = [{"at": 0.0, "z": 0.0, "x": 0.0}, {"at": T(3.2), "z": 0.0, "ease": "inOut"}, {"at": T(4.4), "z": -0.3},
          {"at": T(5.4), "z": -0.08, "ease": "inOut"}, {"at": T(6.2), "z": 0.04}, {"at": T(5.6), "x": 0.0, "ease": "inOut"}]
    t, s = 6.6, 1
    while t < duration:
        ax.append({"at": T(t), "x": 0.18 * s, "ease": "inOut"}); t += 2.2; s = -s
    ax.append({"at": T(duration), "z": 0.04})
    h['axes'] = sorted(ax, key=lambda a: a['at'])
    keys = [{"t": 0, "offset": [4.0, 7.5, 11.0], "aim": [0, 0, -6], "fov": 52, "ease": "inOut"},
            {"t": T(2.6), "offset": [3.5, 6.0, 9.0], "aim": [0, -0.3, -5], "fov": 52, "ease": "inOut"},
            {"t": T(3.6), "offset": [4.5, 1.4, 7.0], "aim": [0, -0.6, -3], "fov": 54, "ease": "inOut"},
            {"t": T(4.6), "offset": [5.0, 0.5, 5.5], "aim": [0, -0.4, -1], "fov": 56, "ease": "inOut"},   # the waterline across the lens
            {"t": T(5.6), "offset": [5.5, -0.6, 4.0], "aim": [0, 0.2, 0], "fov": 58, "ease": "inOut"}]
    a0 = math.degrees(math.atan2(4.0, 5.5)); start, span = T(5.6), duration - 5.6
    steps = max(2, int(orbit_deg // 30))
    for i in range(1, steps + 1):
        a = math.radians(a0 - orbit_deg * i / steps)
        keys.append({"t": round(start + span * i / steps, 2), "offset": [round(7*math.cos(a), 2), -0.9, round(7*math.sin(a), 2)], "aim": [0, 0.2, 0], "fov": 58})
    h['camera'] = {"type": "follow", "subject": "player", "frame": "heading", "safety": False, "keys": keys}
    h['about'] = about
    json.dump(h, open(W + name.replace('w50-', '') + '.json', 'w'), indent=2); print('wrote', name)
make('w50-19i-hover-shallow-kelp', 8.49, 110,
  "Hover couplet (owner, cut 12 on 19h: slower, shallower, more kelp and creatures, curves): alpine 7's 5 m shelf channel from the #619 "
  "scout (kelp both sides, jellies and a manta near), local 12:30, bases off. Already skimming at 11 m/s from above, the wake long; a "
  "gentle 2 s sink with the waterline held across the lens; under water it weaves slow S-curves down the channel, clear of kelp and "
  "bed, as the camera eases a third of the way round.")
make('w50-19i-hover-shallow-kelp-long', 14.0, 330,
  "Hover couplet, long version (about 14 s): the same run, sink and held surface crossing, then S-curves down the kelp channel with a slow, nearly full orbit.")
