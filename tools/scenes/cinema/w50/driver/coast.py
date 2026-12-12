import json
d = json.load(open('/tmp/mira-535-driver/arch7.json'))
F = d['fine']; N = len(F)
def h(x, z): return F[int(((z + 1024) // 32) % N)][int(((x + 1024) // 32) % N)]
for zl in (120, 150, 180, 210):
    # pilot scan: up to ~270 m ahead and 45 deg each side; take a box x in [-340, 420], z in [zl-200, zl+200]
    peak = max(h(x, z) for x in range(-340, 421, 16) for z in range(zl - 200, zl + 201, 16))
    under = max(h(x, zl) for x in range(-340, 300, 16))
    behind = [max(h(x, z) for x in range(-200, 101, 32)) for z in range(zl - 60, zl - 400, -40)]
    print('line z=%d: peak in scan box %d, under line %d, max height behind by 40 m steps %s' % (zl, peak, under, behind))
