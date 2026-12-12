"""Project the jet's wingtip trails into the camera frame of a generated cold-open scene (coordinator, 12 Dec).

For chosen film times, take the camera from the scene's keyed offset, aim and roll (rig smoothing ignored, which
lags only fractions of a metre at these speeds), the jet's wingtips from the take (position +/- HALF_SPAN along
the body's right axis), and each tip's trail as its positions over the last LIFE seconds. Writes a sheet: one
panel per time, the 16:9 frame outlined, the jet's centre, the base, the 0.8 s trail in white and the extra of a
2.5 s trail in orange. Prints, per time and life, the share of trail points inside the frame and the roll angle
those visible points span (how much twist is on screen).

usage: python3 trailproj.py <scene.json> <out.ppm> <t1,t2,...>
"""
import base64, gzip, json, math, struct, sys
import numpy as np

SC = json.load(open(sys.argv[1])); OUT = sys.argv[2]; TIMES = [float(x) for x in sys.argv[3].split(',')]
HALF_SPAN = 3.55   # trail anchors at x +-3.55, y -0.05 (src/vehicles/jetgen/shipped.ts:43, 64; solver)
tk = json.load(gzip.open(SC['replay'])); nS = tk['steps']; KK = len(tk['keys']); kp = tk['keys'].index('player')
bod = struct.unpack(f'<{nS*KK*13}f', base64.b64decode(tk['body'])); DT = tk['meta'].get('fixedDt', 0.02)
B = lambda i: bod[(i*KK+kp)*13:(i*KK+kp)*13+13]
j0 = next((i for i in range(1, nS) if math.dist(B(i)[:3], B(i-1)[:3]) > 20), 0)
clk = SC['clocks']['camera']; LEAD = SC['lead']; cam = SC['camera']


def lerp(keys, t):
    if t <= keys[0][0]: return keys[0][1]
    for (a, va), (b, vb) in zip(keys, keys[1:]):
        if a <= t <= b:
            f = (t - a) / (b - a) if b > a else 0
            return [x + (y - x) * f for x, y in zip(va, vb)] if isinstance(va, list) else va + (vb - va) * f
    return keys[-1][1]


def game(T, n=3000):
    h = T / n
    return LEAD + sum(lerp(clk, (i + .5) * h) for i in range(n)) * h


def rot(q, v):
    x, y, z, w = q
    # v' = q v q*
    ux, uy, uz = x, y, z
    dot = ux*v[0] + uy*v[1] + uz*v[2]; cr = [uy*v[2]-uz*v[1], uz*v[0]-ux*v[2], ux*v[1]-uy*v[0]]
    s = w*w - (ux*ux+uy*uy+uz*uz)
    return [2*dot*u + s*vv + 2*w*c for u, vv, c in zip((ux, uy, uz), v, cr)]


def unwrapped(i, ref):
    p = list(B(i)[:3])
    for c in (0, 2): p[c] -= round((p[c] - ref[c]) / 2048.0) * 2048.0
    return p


def tips(i, ref):
    b = B(i); p = unwrapped(i, ref); r = rot(b[3:7], [1, 0, 0])
    return [[p[c] + s * HALF_SPAN * r[c] for c in range(3)] for s in (-1, 1)]


W, H = 480, 270
panels = []
for t in TIMES:
    g = game(t); i = int(j0 + g / DT); jet = list(B(i)[:3])
    o = lerp(cam['follow']['offset']['keys'], g); a = lerp(cam['look']['aim']['keys'], g)
    roll = lerp(cam['roll']['keys'], g) if 'roll' in cam else 0.0
    f = lerp(cam['focal']['keys'], g); th = 12 / f   # tan(vfov/2)
    C = [jet[c] + o[c] for c in range(3)]; L = [jet[c] + a[c] for c in range(3)]
    fw = np.array([L[c] - C[c] for c in range(3)]); fw /= np.linalg.norm(fw)
    rt = np.cross(fw, [0, 1, 0]); rt /= np.linalg.norm(rt); up = np.cross(rt, fw)
    cr, sr = math.cos(math.radians(roll)), math.sin(math.radians(roll))
    rt, up = cr*rt + sr*up, -sr*rt + cr*up

    def proj(q):
        d = np.array(q) - np.array(C); z = d @ fw
        if z <= 0.1: return None
        return (d @ rt) / z / (th * 16 / 9), (d @ up) / z / th
    img = np.zeros((H, W, 3), np.uint8) + 25
    img[[0, -1], :] = 120; img[:, [0, -1]] = 120

    def dot(pt, col, r=1):
        if pt is None: return
        x, y = int((pt[0] + 1) / 2 * (W - 1)), int((1 - (pt[1] + 1) / 2) * (H - 1))
        if 0 <= x < W and 0 <= y < H: img[max(0, y-r):y+r+1, max(0, x-r):x+r+1] = col
    line = [f'film {t:5.2f}  cam {math.dist(C, jet):4.1f} m from jet, roll {roll:6.1f}']
    for life, col in ((2.5, (255, 140, 0)), (0.8, (255, 255, 255))):
        n = int(life / DT); vis = 0; tot = 0; angs = []
        for k in range(n):
            ii = i - k
            if ii <= j0: break
            for tip in tips(ii, jet):
                pp = proj(tip); tot += 1
                if pp and abs(pp[0]) <= 1 and abs(pp[1]) <= 1:
                    vis += 1; dot(pp, col)
                    bb = B(ii); angs.append(ii)
        # twist on screen: the jet's roll between the oldest and newest visible trail step
        span = 0.0
        if angs:
            lo, hi = min(angs), max(angs)
            nose = lambda q: rot(q, [0, 0, -1])
            span = abs(math.degrees(sum(sum(B(s)[10+c] * nose(B(s)[3:7])[c] for c in range(3)) * DT for s in range(lo, hi + 1))))
        line.append(f'{life} s trail: {vis}/{tot} points in frame, twist on screen {span:5.0f} deg')
    pj = proj(jet); pb = proj([-478.7, 39.5, 810.4])
    line.append('jet ' + (f'({pj[0]:+.2f}, {pj[1]:+.2f})' if pj else 'behind') + ' base ' + (f'({pb[0]:+.2f}, {pb[1]:+.2f})' if pb else 'behind'))
    dot(pj, (80, 200, 255), 3)
    dot(pb, (80, 255, 80), 4)
    print('  '.join(line))
    panels.append(img)
sheet = np.concatenate([np.concatenate(panels[k:k+3] + [np.zeros_like(panels[0])] * (3 - len(panels[k:k+3])), 1) for k in range(0, len(panels), 3)], 0)
with open(OUT, 'wb') as fh:
    fh.write(f'P6 {sheet.shape[1]} {sheet.shape[0]} 255\n'.encode()); fh.write(sheet.tobytes())
print('wrote', OUT)
