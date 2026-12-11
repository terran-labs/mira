import json, math
d = json.load(open('/tmp/mira-535-driver/badlands7.json'))
F = d['fine']; N = len(F)
def h(x, z):
    i = int(((z + 1024) // 32) % N); j = int(((x + 1024) // 32) % N)
    return F[i][j]
cx, cz = 320, -128
fx, fz = 0.7071, -0.7071   # travel, heading -45 deg
rx, rz = 0.7071, 0.7071    # right of travel
print('ground under the line:', [h(cx + fx*s, cz + fz*s) for s in range(-352, 353, 32)])
print('max within 200 lateral:', max(h(cx + fx*s + rx*l, cz + fz*s + rz*l) for s in range(-352, 353, 16) for l in range(-200, 201, 16)))
for l in (-160, -128, -96, -64, 64, 96, 128, 160):
    print('lateral', l, [h(cx + fx*s + rx*l, cz + fz*s + rz*l) for s in range(-160, 97, 32)])
