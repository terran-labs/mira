"""Closing meadow on alpine 7: low among flowers, buggy mid-ground, aurora overhead. mk_meadow.py H UP FOV0 FOV1"""
import json, math, sys
p = '/private/tmp/mira-535-film603/tools/scenes/cinema/w50/26a-close-meadow-alpine.json'
s = json.load(open(p))
H, UP, F0, F1 = (float(v) for v in sys.argv[1:5])
C = (70, 196)
a = math.radians(H); f = (-math.sin(a), -math.cos(a)); r = (math.cos(a), -math.sin(a))
bx, bz = C[0] + f[0]*11 - r[0]*1.0, C[1] + f[1]*11 - r[1]*1.0
s['preroll'] = 25; s['duration'] = 24.0
s['bots']['end'] = 24
s['bots']['cues'][0]['place'] = {"at": [round(bx,1), round(bz,1)], "face": [round(bx + r[0]*10,1), round(bz + r[1]*10,1)], "speed": 0}
T = lambda d, up: {"x": round(C[0] + f[0]*d, 1), "z": round(C[1] + f[1]*d, 1), "up": up}
P = lambda back, up: {"x": round(C[0] - f[0]*back, 1), "z": round(C[1] - f[1]*back, 1), "up": up}
s['camera']['keys'] = [
  {"t": 0, "position": P(2.0, 0.35), "target": T(60, UP), "fov": F0, "roll": 0, "ease": "inOut"},
  {"t": 21, "position": P(0.0, 1.1), "target": T(60, UP + 2), "fov": F1, "roll": 0},
  {"t": 24, "position": P(0.0, 1.1), "target": T(60, UP + 2), "fov": F1, "roll": 0}]
s['about'] = ("Closing shot: alpine 7 flower meadow at night under a broad aurora; the buggy idles with lamps on "
              f"among flowers and red mushrooms; slow push and crane, settled for the last 3 s. Heading {H:g}. No base, ramp or monolith.")
json.dump(s, open(p, 'w'), indent=2)
print('ok', H, UP, F0, F1)
