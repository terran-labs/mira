"""Cold open 18c (owner, cut 12): the 004236 framing, wide and well behind, the jet toward the sun side;
'Easy on the throttle' (cfg throttleWord, from the editor's a5 table) eases the camera tighter; roll on
'roll it on its back' (19.29 s); a shallow dive on 'dive' (24.65 s) toward the skydeck about 1 km off.
Flies along z so the local hour (which follows x) holds. Usage: mk_cold18c.py [trace.log]"""
import json, subprocess, sys
D = '/tmp/mira-535-driver'
c = json.load(open(f'{D}/cold-cfg-18c.json'))
if len(sys.argv) > 1: c['trace'] = sys.argv[1]
c['throttleLead'] = round(c['roll'] - c['throttleWord'], 2)   # the throttle ramp starts on the word
json.dump(c, open(f'{D}/cold-cfg-18c.json', 'w'), indent=1)
subprocess.run(['python3', f'{D}/mk_cold2.py', f'{D}/cold-cfg-18c.json'], check=True)
p = c['out']; s = json.load(open(p))
s['name'] = 'w50-18c-cold-open-majestic'; s['preroll'] = 3
s['about'] = ("Cold open (owner, cut 12): the jet glides at about 520 m over sunlit cloud tops, seen wide from well behind; on 'Easy on "
              "the throttle' it throttles up (bigger flame) and the camera eases in; it rolls on its back on 'roll' and pulls a shallow "
              "dive on 'dive' toward the spiral skydeck about a kilometre off, which grows in frame by the cut. Sky-candidate build.")
# Heading 180 flies +z (south); +x (east, the sun) is on its left. World-frame offsets: [x, y, z].
W, R, E = c['throttleWord'], c['roll'], c['end']
k = s['camera']['keys']
glide = [
  {"t": 0, "offset": [-6, 11, -24], "aim": [8, -5, 30], "fov": 46, "ease": "inOut"},       # wide, well behind and above, sun side ahead-left
  {"t": W, "offset": [-6, 10, -22], "aim": [8, -5, 30], "fov": 46},
  {"t": W + 3.8, "offset": [-4, 7.5, -15], "aim": [5, -4, 24], "fov": 40},               # eased in through the line
  {"t": R - 0.6, "offset": [-4, 7, -14], "aim": [5, -4, 24], "fov": 40, "roll": 0},
]
for key in k:
    if key['t'] < R: continue
    glide.append(key)
s['camera']['keys'] = glide
# The throttle comes up on the word (the flame grows visibly) and then holds, rather than an 8 s creep.
ax = [a for a in s['axes'] if 'z' not in a or a['at'] >= R - 0.8]
ax = [{"at": 0.0, "z": 0.5}, {"at": 0.5, "z": c['glideThrottle']}, {"at": W, "z": c['glideThrottle'], "ease": "in"},
      {"at": W + 1.2, "z": 0.85}] + ax
s['axes'] = sorted(ax, key=lambda a: a['at'])
# A 2 s lead: the jet is already flying, throttle settled, on frame one; every time shifts by L.
L = 2.0
s['lead'] = L; s['preroll'] = 3
for a in s['axes']: a['at'] = round(a['at'] + L, 3)
for e in s.get('input', []): e['at'] = round(e['at'] + L, 3)
s['camera']['keys'] = [dict(s['camera']['keys'][0], t=0)] + [dict(x, t=round(x['t'] + L, 3)) for x in s['camera']['keys']]
s['bots']['end'] = round(s['bots'].get('end', 0.5) + L, 3)
json.dump(s, open(p, 'w'), indent=2)
print('keys', [(round(x['t'], 2), x['offset'], x.get('fov')) for x in glide])
