"""W50 retakes that need scouting first: Omega on the dune crest, orbit from a social beach, plants scout."""
import json, copy
W = '/private/tmp/mira-535-film603/tools/scenes/cinema/w50/'
def load(n): return json.load(open(W + n + '.json'))
def save(n, s): json.dump(s, open(W + n + '.json', 'w'), indent=2); print('wrote', n)

# Omega 22f: rolls up the flowery archipelago dune and stops on its crest with the sea and islands behind;
# the roof opens only in the last half second (a glimpse of the gecko). 2 s lead: already driving.
o = load('22d-omega-base-windows'); L = 2.0
o.update(name='w50-22f-omega-dune-crest', channel='beta', preroll=3, lead=L, duration=8.0, timeOfDay=3.0)
o['world'] = {"planet": "archipelago", "seed": 7, "vehicle": "omega", "query": {"weather": "0"}, "params": {"bots.count": 0}}
o['bots'] = {"bots": 0, "player": True, "end": 0.5, "cues": [{"t": 0, "bot": "player", "place": {"at": [535, 62], "face": [652, -8], "speed": 9}}]}
o['axes'] = [{"at": 0, "y": 0.4}, {"at": 4.2, "y": 0.4}, {"at": 4.8, "y": 0.0}, {"at": 10.0, "y": 0.0}]
o['input'] = [{"at": 4.8, "code": "ShiftLeft", "down": True}, {"at": 7.2, "code": "ShiftLeft", "down": False},
              {"at": L + 7.4, "code": "Space", "down": True}, {"at": L + 7.5, "code": "Space", "down": False}]
o['camera'] = {"type": "track", "subject": "player", "safety": {"ground": True, "liquid": True, "clearance": 0.8}, "keys": [
  {"t": 0, "position": {"x": 548, "z": 74, "up": 2.6}, "aim": [0, 1.0, 0], "fov": 48, "ease": "inOut"},
  {"t": L + 4.0, "position": {"x": 556, "z": 66, "up": 3.0}, "aim": [0, 1.0, 0], "fov": 46},
  {"t": L + 8.0, "position": {"x": 560, "z": 62, "up": 3.4}, "aim": [0, 1.2, 0], "fov": 44}]}
o['about'] = ("Vehicles couplet, Omega (owner, cut 12): the Stock Omega, already driving, climbs the sunny flowery dune on archipelago 7 "
  "and rolls to a stop on its crest with the sea and islands behind; wide camera from behind and inland; Space only at the last half "
  "second so the panels just start back and we glimpse the gecko. Stop point to check by trace (crest near (583, 32)).")
save('22f-omega-dune-crest', o)

# Orbit 20d: from a sunny beach with four buggies hanging out, straight up at fixed longitude.
r = load('20-orbit-pullaway')
r.update(name='w50-20d-orbit-beach-buggies', channel='beta', preroll=2, timeOfDay=8.1, duration=8.36)
r['world'] = {"planet": "archipelago", "seed": 7, "query": {"weather": "0"}, "params": {"bots.count": 4}}
spots = [[604, 26], [611, 19], [598, 18], [616, 29]]
faces = [[620, 10], [596, 30], [612, 8], [604, 40]]
r['bots'] = {"bots": 4, "kinds": ["buggy"] * 4, "end": 8.36, "cues":
  [{"t": 0, "bot": [0, 1, 2, 3], "place": [{"at": a, "face": f, "speed": 0} for a, f in zip(spots, faces)]},
   {"t": 0, "bot": [0, 1, 2, 3], "do": "stay"}]}
X, Z = 590, 30
r['camera'] = {"type": "free", "safety": False, "keys": [
  {"t": 0.0, "position": [X, 22, Z], "target": [607, 6, 22], "fov": 50, "ease": "in"},
  {"t": 2.0, "position": [X, 700, Z], "target": [610, 0, 10], "fov": 50},
  {"t": 4.0, "position": [X, 2200, Z], "target": [620, 0, -40], "fov": 48},
  {"t": 6.2, "position": [X, 5000, Z], "target": [640, 0, -120], "fov": 46},
  {"t": 8.36, "position": [X, 8000, Z], "target": [660, 0, -200], "fov": 44, "ease": "out"}]}
r['about'] = ("Orbit couplet (owner, cut 12): from a sunny archipelago beach with four buggies hanging out, the camera climbs straight up "
  "(fixed longitude, about 15:00 local) until the planet sits small among the stars. Late-shot heading to be set after scouting so the "
  "sun and a neighbouring planet are in frame.")
save('20d-orbit-beach-buggies', r)

# Plants scout 21s: the giant-cap grove on alpine 7 from above, to find a rise that lands a buggy on a cap.
p = load('21d-small-mushrooms-crawl')
p.update(name='scout-21s-cap-grove', channel='beta', duration=2.0, preroll=1, timeOfDay=8.0)
p.pop('axes', None); p.pop('input', None); p.pop('timeScale', None)
p['bots'] = {"bots": 0, "player": True, "end": 0.5, "cues": []}
p['camera'] = {"type": "free", "safety": False, "keys": [
  {"t": 0, "position": [470, 60, -215], "target": [466, 0, -255], "fov": 60},
  {"t": 2, "position": [470, 60, -215], "target": [466, 0, -255], "fov": 60}]}
p['about'] = "Scout: the giant purple-cap grove on alpine 7 from 60 m, for a small rise that could launch a buggy onto a big cap."
save('scout-21s-cap-grove', p)
