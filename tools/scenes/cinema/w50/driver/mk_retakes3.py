"""Plants graze 21h and the two-angle ramp 17f (owner, cut 12)."""
import json, copy
W = '/private/tmp/mira-535-film1100/tools/scenes/cinema/w50/'
def load(n): return json.load(open(W + n + '.json'))
def save(n, s): json.dump(s, open(W + n + '.json', 'w'), indent=2); print('wrote', n)

# Plants 21h: a bot buggy at an easy 5 m/s grazes past the two small mushrooms 1.4 m off their line,
# so its flank brushes them and they lean away and sway back; wide, sunny, already moving (2 s lead).
p = load('21d-small-mushrooms-crawl'); L = 2.0; v = 5.0
d = (0.713, 0.700); n = (0.700, -0.713)
mid = (467.5, -250.0)
off = 1.4
def pt(along): return [round(mid[0] + d[0]*along + n[0]*off, 2), round(mid[1] + d[1]*along + n[1]*off, 2)]
p.update(name='w50-21h-mushroom-graze', channel='beta', preroll=3, lead=L, duration=8.1, timeOfDay=8.0)
p.pop('axes', None); p.pop('input', None); p.pop('timeScale', None)
p['world']['params'] = {'bots.count': 1, 'bots.tagBeams': False, 'bots.freeSpirit': 0}
p['bots'] = {"bots": 1, "kinds": ["buggy"], "end": 8.1 + L, "cues": [
  {"t": 0, "bot": 0, "place": {"at": pt(-26), "face": pt(-16), "speed": v}},
  {"t": 0, "bot": 0, "do": "waypoints", "speed": v, "points": [pt(-12), pt(0), pt(14), pt(30)]}]}
cam = (round(mid[0] - n[0]*15 - d[0]*3, 1), round(mid[1] - n[1]*15 - d[1]*3, 1))
p['camera'] = {"type": "track", "subject": 0, "keys": [
  {"t": 0, "position": {"x": cam[0], "z": cam[1], "up": 1.6}, "aim": [0, 0.6, 0], "fov": 46, "ease": "inOut"},
  {"t": 8.1 + L, "position": {"x": round(cam[0] + d[0]*4, 1), "z": round(cam[1] + d[1]*4, 1), "up": 1.8}, "aim": [0, 0.6, 0], "fov": 42}]}
p['about'] = ("Plants couplet (owner, cut 12: never drive over a mushroom; graze and tickle it): a buggy already rolling at an easy "
  "5 m/s passes 1.4 m off the two small mushrooms on alpine 7 so its flank brushes them; they lean away and sway back. Wide, "
  "sunny (about 13:25 local), camera 15 m off on the other side of the mushrooms.")
save('21h-mushroom-graze', p)

# Ramp 17f: the original archipelago pair (17), already rolling (3 s lead); shot A follows them up the
# ramp, shot B cuts to a wide side angle for the whole jump and landing.
r = load('17-ramp-jump'); L = 3.0
r.update(name='w50-17f-ramp-two-angles', channel='beta', preroll=4, lead=L, duration=8.5)
r['bots']['end'] = 8.5 + L
lip = 5.3
A = [k for k in r['camera']['keys'] if k['t'] <= 4.5]
A = [dict(k, fov=46) for k in A] + [{"t": lip + 0.1, "position": {"x": 950.5, "z": 214.0, "up": 9.5}, "aim": [0, 1, 0], "fov": 46}]
B = [{"t": 0, "position": {"x": 994.0, "z": 236.0, "up": 3.0}, "aim": [0, 1.0, 0], "fov": 50, "ease": "inOut"},
     {"t": 8.5 + L - lip, "position": {"x": 996.0, "z": 246.0, "up": 3.4}, "aim": [0, 0.8, 0], "fov": 46}]
r['camera'] = {"shots": [{"at": 0, "type": "track", "subject": 0, "keys": A},
                         {"at": lip + 0.1, "type": "track", "subject": 0, "keys": B}]}
r['about'] = ("Bots couplet (owner, cut 12: follow them up the ramp, then a different angle for an expansive jump): the pair on "
  "archipelago 7's launch ramp (scene 17), already rolling on frame one; shot A follows them up the ramp, a hard cut at the lip to "
  "shot B, a wide side angle 40 m off for the flight and the landing on the strip. Beta v26.12.1100 bots (no #596 fix).")
save('17f-ramp-two-angles', r)
