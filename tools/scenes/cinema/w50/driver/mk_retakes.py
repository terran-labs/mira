"""W50 retake scenes after the owner's cut-12 notes (11 December). Times are timeline times; with
`lead` L the film shows timeline L .. L + duration, so vehicles are moving on frame one."""
import json, math, copy
W = '/private/tmp/mira-535-film603/tools/scenes/cinema/w50/'
def load(n): return json.load(open(W + n + '.json'))
def save(n, s): json.dump(s, open(W + n + '.json', 'w'), indent=2); print('wrote', n)

# Closing meadow 26e: the 04-night composition, higher camera, Ken Burns orbit, aurora nearly still.
n = load('04-night'); s = copy.deepcopy(n)
B = (-414.0, -553.0); c0 = (-442.0, -517.0)
R = math.hypot(c0[0]-B[0], c0[1]-B[1]); a0 = math.atan2(c0[1]-B[1], c0[0]-B[0])
def orb(da, y):
    a = a0 + math.radians(da); return [round(B[0]+R*math.cos(a), 1), y, round(B[1]+R*math.sin(a), 1)]
s.update(name='w50-26e-close-meadow-cliffs', channel='beta', duration=24.0, preroll=2)
s['world']['params'] = {**n['world']['params'], 'bots.count': 1, 'sky.auroraSpeed': 0.05}
s['bots']['end'] = 24
s['camera'] = {"type": "free", "safety": False, "keys": [
  {"t": 0, "position": orb(0, 23.5), "target": [-398, 33, -592], "fov": 44, "ease": "inOut"},
  {"t": 12, "position": orb(-5, 23.8), "target": [-399, 32.5, -591], "fov": 43},
  {"t": 24, "position": orb(-10, 24.0), "target": [-400, 32, -590], "fov": 42}]}
s['about'] = ("Closing shot (owner, cut 12): the 04-night composition on alpine 7 with the aurora band echoing the cliff line; buggy idling "
  "with lamps on at its old spot; camera about 4 m higher than 04-night so ground shows under the wheels; a super slow orbit, 10 degrees "
  "over 24 s; aurora nearly still (sky.auroraSpeed 0.05). Heading to be checked by still so the geodesic base and the sun-through-hill "
  "fault stay out of frame.")
save('26e-close-meadow-cliffs', s)

# Caverns 23c: the original in-cave camera, wider, buggy already rolling (3 s lead).
c = load('23-caverns'); L = 3.0
c.update(name='w50-23c-caverns-mouth', channel='beta', preroll=4, lead=L, duration=9.0)
keys = c['camera']['keys']
c['camera']['keys'] = [dict(keys[0], t=0, fov=54)] + [dict(k, t=round(k['t'] + L, 2), fov=54) for k in keys]
c['bots']['end'] = 9.0 + L
c['about'] = ("Caverns couplet (owner, cut 12: the camera stays in the cave). The camera waits inside volcanic 7's cavern; the buggy, "
  "already rolling on its headlights (3 s lead), passes, drives out through the bright mouth and pops down the hillside, small against "
  "the view. Lens widened to 54.")
save('23c-caverns-mouth', c)

# Jets 10d: take 2's shot, 8.5 s, already at speed (3 s lead), sun behind the camera at about 13:30 local.
j = load('10c-jets-noon'); L = 3.0; v = 44
j.update(name='w50-10d-jets-sunny', channel='beta', preroll=4, lead=L, duration=8.5, timeOfDay=12.2)
cues = j['bots']['cues']
cues[0]['place'] = [dict(p, at=[p['at'][0] - v*L, p['at'][1], p['at'][2]]) for p in cues[0]['place']]
cues[1]['points'] = [[100, 8, 256], [340, 8, 256]]
for cu in cues[3:]: cu['t'] = round(cu['t'] + L, 2)
cues.append({"t": 10.5, "bot": 0, "do": "waypoints", "speed": 44, "altitude": 40, "points": [[420, 40, 256]], "clearance": 8, "floor": "below"})
j['bots']['end'] = 8.5 + L
ks = j['camera']['keys']
j['camera']['keys'] = [dict(ks[0], t=0)] + [dict(k, t=round(k['t'] + L, 2)) for k in ks] + [dict(ks[-1], t=8.5 + L)]
j['about'] = ("Vehicles couplet 'Drive them like you borrowed them, / return them when you please' (owner, cut 12: excellent, more sun): "
  "the take-2 shot, the vee already at 44 m/s on frame one (3 s lead), close pass near 3.5 s (to set on 'borrowed' from the editor's "
  "table), wingmen peel away and climb; about 13:30 local with the sun behind the camera.")
save('10d-jets-sunny', j)

# Hovercraft 19h (cut length) and 19h-long (about 14 s, full orbit).
def hover(name, duration, orbit_deg, about):
    h = load('19g-hover-from-above'); L = 2.0
    h.update(name=name, channel='beta', preroll=3, lead=L, duration=duration)
    h['bots']['cues'][0]['place'] = {"at": [-100, 402], "heading": -90, "speed": 14}
    T = lambda f: round(f + L, 2)   # film seconds to timeline
    h['input'] = [{"at": 0.0, "code": "KeyW", "down": True}, {"at": T(2.6), "code": "Space", "down": True},
                  {"at": T(2.7), "code": "Space", "down": False}, {"at": T(5.5), "code": "KeyW", "down": False}]
    h['axes'] = [{"at": 0.0, "z": 0.0}, {"at": T(2.9), "z": 0.0, "ease": "inOut"}, {"at": T(4.9), "z": -0.45},
                 {"at": T(5.6), "z": -0.15, "ease": "inOut"}, {"at": T(6.4), "z": 0.05}, {"at": T(duration), "z": 0.05}]
    keys = [{"t": 0, "offset": [4.0, 7.0, 10.0], "aim": [0, 0, -6], "fov": 50, "ease": "inOut"},
            {"t": T(3.0), "offset": [3.0, 8.0, 8.0], "aim": [0, -0.5, -4], "fov": 50},
            {"t": T(4.4), "offset": [4.0, 3.0, 6.0], "aim": [0, -1, -2], "fov": 52},
            {"t": T(5.4), "offset": [6.0, -1.2, 3.0], "aim": [0, 0.3, 0], "fov": 56}]
    # The orbit: from the right side round the nose, radius 7, 1 m under the hull's level, slow and even.
    start, span = T(5.4), duration - 5.4
    steps = max(2, int(orbit_deg // 30))
    a0 = math.degrees(math.atan2(3.0, 6.0))   # the angle of the last offset (x right, z behind)
    for i in range(1, steps + 1):
        a = math.radians(a0 - orbit_deg * i / steps)
        keys.append({"t": round(start + span * i / steps, 2), "offset": [round(7*math.cos(a), 2), -1.2, round(7*math.sin(a), 2)], "aim": [0, 0.3, 0], "fov": 58})
    h['camera']['keys'] = keys
    h['about'] = about
    save(name.replace('w50-', ''), h)
hover('w50-19h-hover-gentle-dive', 8.49, 120,
  "Hover couplet (owner, cut 12): the hovercraft already skimming at 14 m/s on frame one (2 s lead); about 3 s of long wake seen from "
  "above, a gradual 2 s nose-down sink as the camera slips under with it, then an unhurried third of an orbit round the craft underwater.")
hover('w50-19h-hover-gentle-dive-long', 14.0, 360,
  "Hover couplet, long version for the owner (about 14 s): the same run, wake and gradual sink, then a slow full orbit round the craft underwater.")
