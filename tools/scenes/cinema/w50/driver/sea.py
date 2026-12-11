import json, math
d = json.load(open('/tmp/mira-535-driver/arch7.json'))
F = d['fine']; N = len(F)
print('\n'.join(d['grid']))
def h(x, z):
    return F[int(((z + 1024) // 32) % N)][int(((x + 1024) // 32) % N)]
sea = min(min(r) for r in F)
print('min height (sea)', sea)
res = []
for cx in range(-960, 961, 64):
  for cz in range(-960, 961, 64):
    for a in range(0, 180, 15):
      r = math.radians(a); fx, fz = math.sin(r), math.cos(r); rx, rz = fz, -fx
      peak = max(h(cx + fx*s + rx*l, cz + fz*s + rz*l) for s in range(-320, 321, 32) for l in range(-170, 171, 34))
      if peak > sea + 3: continue
      for side in (-1, 1):
        # island behind (far side) 250-700 m, shore for camera (near side) 90-200 m
        far = max(h(cx + rx*l*side + fx*s, cz + rz*l*side + fz*s) for l in range(250, 701, 50) for s in range(-160, 161, 80))
        near = [(l, h(cx - rx*l*side, cz - rz*l*side)) for l in range(60, 241, 20)]
        shore = next((l for l, v in near if v > sea + 2), None)
        if shore: res.append((far, -shore, cx, cz, a, side, shore))
res.sort(reverse=True)
for r in res[:12]: print('island behind %d, shore at %d m, centre (%d,%d) bearing %d side %d' % (r[0], r[6], r[2], r[3], r[4], r[5]))
