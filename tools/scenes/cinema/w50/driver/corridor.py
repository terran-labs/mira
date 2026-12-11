import json, math
d = json.load(open('/tmp/mira-535-driver/badlands7.json'))
F = d['fine']; N = len(F)
def h(x, z):
    i = int(((z + 1024) // 32) % N); j = int(((x + 1024) // 32) % N)
    return F[i][j]
best = []
for cx in range(-960, 961, 64):
    for cz in range(-960, 961, 64):
        for a in range(0, 180, 15):
            r = math.radians(a); fx, fz = math.sin(r), math.cos(r); rx, rz = fz, -fx
            peak = -1e9; base = 1e9
            for s in range(-320, 321, 32):
                for lat in range(-200, 201, 40):
                    v = h(cx + fx * s + rx * lat, cz + fz * s + rz * lat)
                    peak = max(peak, v)
                    if lat == 0: base = min(base, v)
            # a corridor flanked by something tall nearby is prettier: report the flank peak at 250-400 m too
            flank = max(h(cx + rx * L * sg + fx * s, cz + rz * L * sg + fz * s) for s in range(-320, 321, 64) for L in (260, 340, 420) for sg in (-1, 1))
            best.append((peak, -flank, cx, cz, a, base, flank))
best.sort()
for b in best[:15]: print('peak %d flank %d centre (%d,%d) bearing %d base %d' % (b[0], b[6], b[2], b[3], b[4], b[5]))
