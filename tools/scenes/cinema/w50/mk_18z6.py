"""Write 18Z6-cold-open-human-carve.json from the verified 18Z6 take.

18Z6 (owner on 18Z5, 12 Dec):
- Keeps 0..18.75 s identical to 18Z5 (sunrise glide, throttle tighten, climb-out).
- Earlier gradual inverted pull-over (from 19.5 s), >=1.5 s inverted hold (20.57..22.25 s).
- Exact 370 deg clockwise corkscrew (22.25..24.90 s): camera gently tilts clockwise (~32 deg).
- Gradual unroll (24.90..27.70 s) and slow >=5 s carve back up toward level flight:
  camera smoothly unrolls back toward a level horizon (~0 deg) while keeping both the
  upright carving jet (upper left/centre) and the spiral skydeck base (lower right) in frame.
"""
import base64, gzip, json, math, os, struct, sys

TAKE, OUT = sys.argv[1], sys.argv[2]
SUFFIX = sys.argv[3] if len(sys.argv) > 3 else '18Z6'
BASE = [-478.7, 39.5, 810.4]
THROTTLE, BANK, ROLL, PULL, END = (float(x) for x in os.environ.get('SYNC', '10.76,15.5,18.75,19.5,28.19').split(','))
CORK0 = float(os.environ.get('CORK0', '22.25'))   # corkscrew start (film s)
CORK1 = float(os.environ.get('CORK1', '24.90'))   # corkscrew end / unroll + carve start (film s)
UNROLL1 = float(os.environ.get('UNROLL1', '27.70')) # unroll complete (film s)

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


def vel(g, span=0.6):
    a, b = jet(max(g - span, 0)), jet(g + span)
    d = [b[c] - a[c] for c in range(3)]
    for c in (0, 2): d[c] = (d[c] + TILE / 2) % TILE - TILE / 2
    return [x / (2 * span) for x in d]


def unit(v):
    n = math.sqrt(sum(x * x for x in v)) or 1
    return [x / n for x in v]


T = THROTTLE
CUP = float(os.environ.get('CUP', '-0.5'))
DB = float(os.environ.get('DB', '10.0'))
DB_END = float(os.environ.get('DB_END', '13.5'))
SD = float(os.environ.get('SD', '1.5'))
SD_END = float(os.environ.get('SD_END', '2.5'))
CDOWN = float(os.environ.get('CDOWN', '3.0'))
HBD = float(os.environ.get('HBD', '9.5'))
HBD_END = float(os.environ.get('HBD_END', '6.0'))
UP_END = float(os.environ.get('UP_END', '3.2'))
TB0 = float(os.environ.get('TB0', '22.8'))
TBW = float(os.environ.get('TBW', '0.38'))
TBW_END = float(os.environ.get('TBW_END', '0.32'))
FPEAK = float(os.environ.get('FPEAK', '38.0'))
RTOT = float(os.environ.get('RTOT', '32.0'))
REND = float(os.environ.get('REND', '0.0'))
ROLL_SIGN = float(os.environ.get('ROLL_SIGN', '-1.0'))

BACK = [
    [0, 17.0], [T, 16.0], [T + 1.25, 9.0], [T + 2.25, 9.0], [T + 4.75, 14.0],
    [17.0, 14.0], [20.3, 16.0], [CORK0, DB], [CORK1, DB], [END, DB_END],
]
UP = [
    [0, 3.5], [T, 3.5], [T + 1.25, 2.5], [T + 2.25, 2.0],
    [14.0, CUP], [17.0, CUP], [20.3, 3.5], [CORK0, 2.2], [CORK1, 2.2], [END, UP_END],
]
SIDE = [
    [0, 2.0], [T, 2.0], [T + 1.25, 1.5], [T + 2.25, 1.5], [T + 4.75, 3.0],
    [ROLL, 3.0], [20.3, 2.5], [CORK0, SD], [CORK1, SD], [END, SD_END],
]
HBACK = [[0, 0.0], [20.5, 0.0], [CORK0, 4.0], [CORK1, HBD], [END, HBD_END]]
AHEAD = [[0, 14.0], [15.0, 14.0], [ROLL, 9.0], [20.3, 9.0], [END, 11.0]]
DOWN = [[0, -1.5], [3.0, -1.5], [4.0, 1.5], [12.0, 1.5], [14.0, CDOWN], [17.0, CDOWN], [20.3, 0.0], [END, 0.0]]
TOBASE = [[0, 0.0], [TB0, 0.0], [TB0 + 2.0, TBW], [END, TBW_END]]
FOCAL = [[0, 33.0], [T, 33.0], [T + 1.25, FPEAK], [T + 2.25, FPEAK], [T + 4.75, 33.0], [END, 33.0]]

STEP = 0.25
SCR, off, aim = [], [], []
t = 0.0
while t <= END + 1e-6:
    g = game(t); p = jet(g); v = unit(vel(g))
    h = unit([v[0], 0, v[2]]); r = [-h[2], 0, h[0]]
    b, u_, s, hb = (smooth_lerp(K, t) for K in (BACK, UP, SIDE, HBACK))
    o = [-b * v[c] - hb * h[c] + s * r[c] for c in range(3)]; o[1] += u_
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

# Camera roll: 0 until corkscrew start, smooth clockwise tilt to RTOT across 370 deg corkscrew,
# then gently unrolls back toward REND (0 deg horizon level) as the jet unrolls and carves up.
ROLL_PROFILE = [[0.0, 0.0], [CORK0, 0.0], [CORK1, ROLL_SIGN * RTOT], [UNROLL1, ROLL_SIGN * REND], [END, ROLL_SIGN * REND]]
ROLLK = [[round(game(0.0), 3), 0.0], [round(game(CORK0), 3), 0.0]]
tt = round(CORK0 + 0.25, 6)
while tt <= END + 1e-6:
    ROLLK.append([round(game(tt), 3), round(smooth_lerp(ROLL_PROFILE, tt), 2)])
    tt = round(tt + 0.25, 6)

# Clamp clocks to END for the 28.19 s scene
clocks_out = {}
for k, arr in meta['clocks'].items():
    trimmed = [pt for pt in arr if pt[0] <= END]
    if trimmed[-1][0] < END:
        trimmed.append([END, lerp(arr, END)])
    clocks_out[k] = trimmed

scene = {
    "name": f"w50-{SUFFIX}-cold-open-human-carve",
    "about": ("Cold open 18Z6 (owner on 18Z5, 12 Dec): earlier gradual inverted pull, >=1.5 s inverted hold, "
              "exact 370 deg corkscrew, gradual unroll to upright, slow 6 s carve back up toward level flight; "
              "camera gently tilts with the 370 deg corkscrew and unrolls back to horizon level with the jet."),
    "channel": "beta",
    "world": meta.get('world'),
    "timeOfDay": 23,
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
    },
    "camera": {
        "type": "rig", "subject": "player", "safety": False,
        "smooth": float(os.environ.get("SMP", "0.2")),
        "follow": {"frame": "world", "offset": {"keys": off}},
        "look": {"aim": {"keys": aim}, "smooth": float(os.environ.get("SML", "0.12"))},
        "focal": {"keys": focal},
        "roll": {"keys": ROLLK, "end": "moving"},
    },
}
open(OUT, 'w').write(json.dumps(scene, indent=2) + '\n')
print(f"Wrote {OUT}: {len(off)} offset keys, roll peak {ROLL_SIGN*RTOT} deg -> end {ROLL_SIGN*REND} deg")
print("Screen check (film s, jet_xy, base_xy, agl, cam_dist):")
for row in SCR:
    if row[0] >= 19.0 and abs(row[0] * 2 - round(row[0] * 2)) < 0.01:
        print(" ", row)
