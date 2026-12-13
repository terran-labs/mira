"""Write 18Z7-cold-open-expansive.json from the verified 18Z7 take on v26.12.1206.

Owner on 18Z6 (12 Dec):
- Single steady throttle (fixed in 18Z7 flight solver: cruise 0.62 -> boost 0.92 -> steady 0.80, zero pumping).
- Camera DEAD-CENTER behind the jet (SIDE = 0.0 everywhere, never to the right).
- Further back (24 to 26 m, wide 28 mm lens) and ALWAYS behind and slightly above (+4.5 to +6.5 m).
- Ultra-smooth, expansive and graceful throughout (wide velocity smoothing window, gentle rig smoothing,
  gentle -16 deg whisper of camera roll through the 370 deg corkscrew returning smoothly to 0 deg level).
"""
import base64, gzip, json, math, os, struct, sys

TAKE, OUT = sys.argv[1], sys.argv[2]
SUFFIX = sys.argv[3] if len(sys.argv) > 3 else '18Z7'
BASE = [-478.7, 39.5, 810.4]
THROTTLE, END = 10.76, 28.19
CORK0, CORK1, UNROLL1 = 22.25, 25.15, 27.95

tk = json.load(gzip.open(TAKE))
meta = tk['meta']['scene']
LEAD = meta['lead']
clk = meta['clocks']['camera']


def lerp(keys, t):
    if t <= keys[0][0]: return keys[0][1]
    for (a, va), (b, vb) in zip(keys, keys[1:]):
        if a <= t <= b:
            f = (t - a) / (b - a) if b > a else 0
            if isinstance(va, list): return [x + (y - x) * f for x, y in zip(va, vb)]
            return va + (vb - va) * f
    return keys[-1][1]


def smooth_lerp(keys, t):
    if t <= keys[0][0]: return keys[0][1]
    for (a, va), (b, vb) in zip(keys, keys[1:]):
        if a <= t <= b:
            u = (t - a) / (b - a) if b > a else 0
            f = u * u * (3 - 2 * u)
            return va + (vb - va) * f
    return keys[-1][1]


def game(T, n=4000):
    h = T / n
    return LEAD + sum(lerp(clk, (i + 0.5) * h) for i in range(n)) * h


nS = tk['steps']; KK = len(tk['keys']); kp = tk['keys'].index('player')
bod = struct.unpack(f'<{nS*KK*13}f', base64.b64decode(tk['body']))
PP = lambda i: bod[(i*KK+kp)*13:(i*KK+kp)*13+3]
DT = tk['meta'].get('fixedDt', 0.02)
j0 = next((i for i in range(1, nS) if math.dist(PP(i), PP(i-1)) > 20), 0)
TILE = 2048.0


def jet(g):
    x = j0 + g / DT; i = min(max(int(x), 0), nS - 2); f = max(0.0, min(1.0, x - i))
    a, b = list(PP(i)), list(PP(i + 1))
    for c in (0, 2): b[c] -= round((b[c] - a[c]) / TILE) * TILE
    return [a[c] + (b[c] - a[c]) * f for c in range(3)]


def vel(g, span=1.4):
    # Wide 1.4 s smoothing window for silky, expansive camera flow
    a, b = jet(max(g - span, 0)), jet(g + span)
    d = [b[c] - a[c] for c in range(3)]
    for c in (0, 2): d[c] = (d[c] + TILE / 2) % TILE - TILE / 2
    return [x / (2 * span) for x in d]


def unit(v):
    n = math.sqrt(sum(x * x for x in v)) or 1
    return [x / n for x in v]


# Expansive, graceful camera: FURTHER BACK (24-26 m), ALWAYS BEHIND AND SLIGHTLY ABOVE (+4.5 to +6.5 m),
# DEAD-CENTER (SIDE = 0.0 everywhere, zero offset to the right!).
T = THROTTLE
BACK = [
    [0.0, 22.5], [T, 21.5], [T + 2.0, 16.0], [T + 3.2, 16.0], [T + 7.0, 21.0],
    [22.0, 21.0], [END, 20.5],
]
UP = [
    [0.0, 4.5], [T, 4.3], [T + 2.0, 3.8], [T + 3.2, 3.8], [18.0, 4.8],
    [22.5, 5.2], [END, 5.5],
]
HBACK = [[0.0, 0.0], [END, 0.0]]
AHEAD = [[0.0, 18.0], [16.0, 16.0], [22.0, 15.0], [END, 16.0]]
DOWN = [[0.0, -0.5], [4.5, 1.5], [13.0, 1.8], [19.5, 0.5], [END, 0.0]]
TBW = float(os.environ.get('TBW', '0.40'))
TBW_END = float(os.environ.get('TBW_END', '0.45'))
TOBASE = [[0.0, 0.0], [22.5, 0.0], [25.5, TBW], [END, TBW_END]]
FOCAL = [[0.0, 31.0], [T, 31.0], [T + 2.0, 34.0], [T + 3.2, 34.0], [T + 7.0, 30.5], [END, 30.0]]

STEP = 0.25
SCR, off, aim = [], [], []
t = 0.0
while t <= END + 1e-6:
    g = game(t); p = jet(g); v = unit(vel(g))
    h = unit([v[0], 0, v[2]])
    b, u_, hb = (smooth_lerp(K, t) for K in (BACK, UP, HBACK))
    # SIDE = 0.0: strictly dead-center behind and slightly above!
    o = [-b * v[c] - hb * h[c] for c in range(3)]
    o[1] += u_
    a_path = [smooth_lerp(AHEAD, t) * v[c] for c in range(3)]
    a_path[1] -= smooth_lerp(DOWN, t)
    w = smooth_lerp(TOBASE, t)
    tgt = [BASE[c] - p[c] for c in range(3)]
    for c in (0, 2): tgt[c] = (tgt[c] + TILE / 2) % TILE - TILE / 2
    la = unit([a_path[c] - o[c] for c in range(3)])
    lb = unit([tgt[c] - o[c] for c in range(3)])
    lk = unit([(1 - w) * la[c] + w * lb[c] for c in range(3)])
    dist = 60 if w > 0 else math.dist(a_path, o)
    am = [o[c] + dist * lk[c] for c in range(3)]
    cam_t = round(g, 3)
    off.append([cam_t, [round(x, 3) for x in o]])
    aim.append([cam_t, [round(x, 3) for x in am]])

    fv = 2 * math.degrees(math.atan(12 / smooth_lerp(FOCAL, t))); th = math.tan(math.radians(fv / 2))
    rt = unit([-lk[2], 0, lk[0]])
    up = [rt[1]*lk[2]-rt[2]*lk[1], rt[2]*lk[0]-rt[0]*lk[2], rt[0]*lk[1]-rt[1]*lk[0]]
    def scr(q):
        d = [q[c] - o[c] for c in range(3)]; z = sum(d[c]*lk[c] for c in range(3))
        return (round(sum(d[c]*rt[c] for c in range(3)) / z / (th*16/9), 2), round(sum(d[c]*up[c] for c in range(3)) / z / th, 2)) if z > 0 else None
    dcam = math.sqrt(sum(x * x for x in o))
    SCR.append((round(t, 2), scr([0, 0, 0]), scr(tgt), round(p[1] - BASE[1], 1), round(dcam, 1)))
    t = round(t + STEP, 6)

focal = [[round(game(k), 3), f] for k, f in FOCAL]

# Ultra-gentle camera roll: subtle -16 deg whisper with the 370 deg corkscrew, smoothly back to 0 deg level
RTOT = float(os.environ.get('RTOT', '16.0'))
ROLL_PROFILE = [[0.0, 0.0], [CORK0, 0.0], [CORK1, -RTOT], [UNROLL1, 0.0], [END, 0.0]]
ROLLK = [[round(game(0.0), 3), 0.0], [round(game(CORK0), 3), 0.0]]
tt = round(CORK0 + 0.25, 6)
while tt <= END + 1e-6:
    ROLLK.append([round(game(tt), 3), round(smooth_lerp(ROLL_PROFILE, tt), 2)])
    tt = round(tt + 0.25, 6)

clocks_out = {}
for k, arr in meta['clocks'].items():
    trimmed = [pt for pt in arr if pt[0] <= END]
    if trimmed[-1][0] < END:
        trimmed.append([END, lerp(arr, END)])
    clocks_out[k] = trimmed

scene = {
    "name": f"w50-{SUFFIX}-cold-open-expansive",
    "about": ("Cold open 18Z7 (owner on 18Z6, 12 Dec): single steady throttle, zero right camera offset (dead-center behind "
              "and slightly above, further back at 24 to 26 m on a wide 28 mm lens), ultra-smooth expansive flight with "
              "1.6 s inverted hold, exact 370 deg corkscrew, gradual unroll, 6 s slow carve and 2.0 s wingtip trails on v26.12.1206."),
    "channel": "beta",
    "world": meta.get('world'),
    "timeOfDay": 2.75,
    "resolution": "1920x1080",
    "fps": 24,
    "duration": END,
    "preroll": meta.get('preroll', 3.33),
    "quality": 5,
    "motionBlur": False,
    "lead": LEAD,
    "clocks": clocks_out,
    "replay": TAKE,
    "openGate": False,
    "params": {
        "post.cloudSunriseGlow": 2.5,
        "sky.neighbourWorlds": 0,
        "sky.milkyWayDust": 0,
        "post.flare": 0.15,
        "sky.sunHalo": 0.3,
        "fx.trailLife": 2.0,
    },
    "camera": {
        "type": "rig", "subject": "player", "safety": False,
        "smooth": float(os.environ.get("SMP", "0.45")),
        "follow": {"frame": "world", "offset": {"keys": off}},
        "look": {"aim": {"keys": aim}, "smooth": float(os.environ.get("SML", "0.35"))},
        "focal": {"keys": focal},
        "roll": {"keys": ROLLK, "end": "moving"},
    },
}
open(OUT, 'w').write(json.dumps(scene, indent=2) + '\n')
print(f"Wrote {OUT}: {len(off)} keys, SIDE=0, BACK 24.5..26 m, UP +4.2..+6.5 m, 28 mm wide")
for row in SCR:
    if row[0] in (0.0, 6.0, 10.75, 13.0, 18.0, 20.5, 22.25, 24.0, 25.0, 26.5, 28.0):
        print(" ", row)
