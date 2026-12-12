"""Write 18Z-cold-open-above-cloud.json from the #619 solver's verified 18Z take (owner on wide 8, 12 Dec).

Owner: smoother camera, start further behind (the friends-cut framing), throttle, a very slow bank,
a longer pull to inverted, pop through light cloud, end well above the base, camera smoothly behind.

Camera, measured against the friends cut (take 18 at 0.449x): open on its framing (16 m back,
3 up, 6.6 to the side, 40 deg), drift back to 21 m through the glide so the jet eases toward the
centre, lift above the jet through the bank and roll, then ride 16 m back along the flight path
(plus a little back horizontally, so the jet sits below the base in frame) through the pull and
dive. Offsets follow the jet's smoothed velocity, so the camera stays behind it as it pitches
down: no snap onto the base; the look follows the flight path and only blends to the base in
the last seconds, where the nose is within a few degrees of it anyway. Smoothing on for position
and look. Every key is placed in film seconds and converted to the camera clock.

usage: python3 mk_18z.py <take.json.gz> <out scene.json> [name suffix]
"""
import base64, gzip, json, math, struct, sys

TAKE, OUT = sys.argv[1], sys.argv[2]
SUFFIX = sys.argv[3] if len(sys.argv) > 3 else '18Z'
BASE = [-478.7, 39.5, 810.4]                      # the skydeck's upper deck top (solver)
THROTTLE, BANK, ROLL, PULL, END = (float(x) for x in __import__('os').environ.get('SYNC', '10.76,15.5,19.29,23.55,28.19').split(','))
CORK = float(__import__('os').environ.get('CORK', str(PULL + 2.0)))   # corkscrew start (film s), from the solver's sync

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
    """Piecewise smoothstep between keys: each segment eases in and out, so speeds are continuous at keys."""
    if t <= keys[0][0]: return keys[0][1]
    for (a, va), (b, vb) in zip(keys, keys[1:]):
        if a <= t <= b:
            u = (t - a) / (b - a) if b > a else 0; f = u * u * (3 - 2 * u)
            return va + (vb - va) * f
    return keys[-1][1]


def game(T, n=4000):
    h = T / n
    return LEAD + sum(lerp(clk, (i + .5) * h) for i in range(n)) * h


nS = tk['steps']; KK = len(tk['keys']); kp = tk['keys'].index('player')
bod = struct.unpack(f'<{nS*KK*13}f', base64.b64decode(tk['body']))
PP = lambda i: bod[(i*KK+kp)*13:(i*KK+kp)*13+3]
DT = tk['meta'].get('fixedDt', 0.02)
j0 = next((i for i in range(1, nS) if math.dist(PP(i), PP(i-1)) > 20), 0)


def jet(g):
    x = j0 + g / DT; i = min(int(x), nS - 2); f = x - i
    a, b = list(PP(i)), list(PP(i + 1))
    for c in (0, 2): b[c] -= round((b[c] - a[c]) / 2048.0) * 2048.0   # never blend across a seam's tile jump
    return [a[c] + (b[c] - a[c]) * f for c in range(3)]


TILE = 2048.0   # the wrapping world's tile: the take's positions jump by this at a seam crossing


def vel(g, span=0.6):
    """Velocity averaged over +-span game seconds: a smoothed direction of flight. A seam crossing inside the
    window is a jump of one tile in x or z, so the difference is taken modulo the tile (18Z1 crosses at 18.79 s)."""
    a, b = jet(max(g - span, 0)), jet(g + span)
    d = [b[c] - a[c] for c in range(3)]
    for c in (0, 2): d[c] = (d[c] + TILE / 2) % TILE - TILE / 2
    return [x / (2 * span) for x in d]


def unit(v):
    n = math.sqrt(sum(x * x for x in v)) or 1
    return [x / n for x in v]


# Film-time profiles. back: metres back along the flight path; up: world metres up; side: metres to
# the right of the horizontal heading; hback: extra metres back horizontally (puts the jet below the
# base in the dive). Friends cut at 0/16/19.29: 16.8 m, 21.3 m, 18.2 m.
MODE = __import__('os').environ.get('MODE', 'z2'); Z2 = MODE == 'z2'; Z4 = MODE == 'z4'
SD = float(__import__("os").environ.get("SD", "3"))
if Z2:
    # 18Z2 (coordinator on 18Z1): higher through the glide and bank so the look tilts onto the cloud tops skimming below,
    # wider to the side so the jet shows its planform, never farther than the friends cut at the same moment.
    BACK = [[0, 15.0], [6, 14.0], [THROTTLE, 13.0], [13, 12.5], [ROLL, 14.0], [PULL, 15.0], [PULL + 2.5, 13.0], [END, 12.0]]
    UP = [[0, 3.0], [6, 4.0], [THROTTLE, 8.0], [13, 11.0], [ROLL, 11.0], [PULL, 10.0], [PULL + 2.5, 4.0], [END, 2.0]]
    BUMP = float(__import__('os').environ.get('BUMP', '0'))   # 18Z3: extra side through 26.5 to 27.0 so the nose clears the deck's edge
    SIDE = [[0, 6.6], [6, 7.0], [THROTTLE, 8.0], [ROLL, 8.0], [PULL, 6.0], [PULL + 2.5, SD], [26.55, SD + BUMP], [27.0, SD + BUMP], [27.8, SD], [END, SD]]
elif Z4:
    # 18Z4 (owner on 18Z3 in wide 9): almost directly behind at the start, a push-in on the throttle (16 to 9 m in
    # 1.25 s, held 1 s, released over 2.5 s to 14 m), no camera roll through the fast roll-and-pull, then 6 m off
    # the flight axis in the dive (outside the wingtip helix) with a clockwise roll at RATIO of the jet's rate.
    T = THROTTLE
    BACK = [[0, 17.0], [T, 16.0], [T + 1.25, 9.0], [T + 2.25, 9.0], [T + 4.75, 14.0], [ROLL, 15.0], [PULL, 16.0], [END, 16.0]]
    UP = [[0, 3.5], [T, 3.5], [T + 1.25, 2.5], [T + 2.25, 2.5], [T + 4.75, 4.0], [ROLL, 5.0], [PULL, 5.0], [CORK, 2.0], [END, 2.0]]
    SIDE = [[0, 2.0], [T, 2.0], [T + 1.25, 1.5], [T + 2.25, 1.5], [T + 4.75, 3.0], [ROLL, 3.0], [PULL, 3.0], [CORK, SD], [END, SD]]
    if __import__('os').environ.get('Z5', '0') == '1':
        # 18Z5 (coordinator on 18Z4): through the climb-out (12.4 to 18.5) the camera drops below the jet's line and holds
        # about 14 m, so the cloud tops stay in the bottom of the frame and fall away as the jet climbs; in the dive it
        # holds about 18 m so the jet keeps its 24 s size to the cut.
        CUP = float(__import__('os').environ.get('CUP', '-1.5'))
        BACK = [[0, 17.0], [T, 16.0], [T + 1.25, 9.0], [T + 2.25, 9.0], [T + 4.75, 14.0], [17.0, 14.0], [PULL, 16.0], [CORK, float(__import__('os').environ.get('DB', '18'))], [END, float(__import__('os').environ.get('DB', '18'))]]
        UP = [[0, 3.5], [T, 3.5], [T + 1.25, 2.5], [T + 2.25, 2.0], [14.0, CUP], [17.0, CUP], [PULL, 3.5], [CORK, 2.0], [END, 2.0]]   # eased from 17 s to the pull, never a jump at the roll
    FARB, FARS = float(__import__('os').environ.get('FARB', '0')), float(__import__('os').environ.get('FARS', '0'))   # placement B: ease out over the last 3 s to FARB back, FARS off axis
    if FARB > 0:
        BACK = [k for k in BACK if k[0] < END - 3.0] + [[END - 3.0, 16.0], [END, FARB]]
        SIDE = [k for k in SIDE if k[0] < END - 3.0] + [[END - 3.0, SD], [END, FARS]]
else:
    BACK = [[0, 16.0], [THROTTLE, 18.0], [BANK + 0.5, 21.0], [ROLL, 21.0], [PULL, 19.0], [PULL + 2.5, 17.0], [END, 16.0]]
    UP = [[0, 3.0], [THROTTLE, 3.0], [BANK + 0.5, 3.2], [ROLL, 6.0], [PULL, 9.0], [PULL + 2.5, 3.0], [END, 0.0]]
    SIDE = [[0, 6.6], [BANK + 0.5, 5.0], [ROLL, 7.0], [PULL, 5.0], [PULL + 2.5, SD], [END, SD]]
HBACK = [[0, 0.0], [PULL, 0.0], [PULL + 2.5, float(__import__('os').environ.get('HB', '-3'))], [END, float(__import__('os').environ.get('HB', '-3'))]]   # negative: forward of the path line, so the jet sits below the base
AHEAD = [[0, 14.0], [THROTTLE, 13.0], [BANK + 0.5, 10.0], [ROLL, 9.0], [PULL, 9.0], [END, 9.0]]
TB0 = float(__import__('os').environ.get('TB0', '24.6')); TBW = float(__import__('os').environ.get('TBW', '0.75'))
TOBASE = [[0, 0.0], [TB0, 0.0], [TB0 + 2.2, TBW], [END, TBW]]   # blend of the look onto the base, begun with the pull's steepening   # blend of the look onto the base
FOCAL = [[0, 33.0], [BANK, 33.0], [ROLL, 31.0], [PULL + 2.0, 30.0], [END, 30.0]]
if Z4:
    FPEAK = float(__import__('os').environ.get('FPEAK', '38'))   # 38 mm at the push's peak; 33 = no lens pull, push-in only
    FOCAL = [[0, 33.0], [THROTTLE, 33.0], [THROTTLE + 1.25, FPEAK], [THROTTLE + 2.25, FPEAK], [THROTTLE + 4.75, 33.0], [END, 33.0]]

DOWN = [[0, 0.0], [6, 0.5], [THROTTLE, 3.0], [13, 4.5], [ROLL, 4.0], [PULL, 2.0], [PULL + 1.0, 0.0]] if Z2 else [[0, 0.0], [END, 0.0]]
if Z4:
    HBACK = [[0, 0.0], [END, 0.0]]
    # The solver's still look (coordinator): aim 14 m ahead, 1.5 m above the jet to film 3, 1.5 m below it from 4 to 13
    # (about 6 deg below the jet's line, so the lit cloud, the sun and the jet share the frame), 1 m above by 15.
    # DOWN is subtracted from the aim height, so negative DOWN aims above the jet.
    AHEAD = [[0, 14.0], [15.0, 14.0], [ROLL, 9.0], [PULL, 9.0], [END, 9.0]]
    DOWN = [[0, -1.5], [3.0, -1.5], [4.0, 1.5], [12.0, 1.5], [15.5, 4.5], [17.5, 3.0], [ROLL, 0.0], [END, 0.0]]   # climb-out: aim lower so the jet rises in frame
    if __import__('os').environ.get('Z5', '0') == '1':
        CDOWN = float(__import__('os').environ.get('CDOWN', '6'))   # aim this far below the climb path: the look tips toward the cloud tops
        DOWN = [[0, -1.5], [3.0, -1.5], [4.0, 1.5], [12.0, 1.5], [14.0, CDOWN], [17.0, CDOWN], [PULL, 0.0], [END, 0.0]]
        HBD = float(__import__('os').environ.get('HBD', '4'))   # dive: set back horizontally, so the jet sits above the base and the base ends below and ahead
        HBACK = [[0, 0.0], [CORK, 0.0], [CORK + 1.5, HBD], [END, HBD]]
STEP = 0.25
FRIENDS = [[0, [-16, 3, 7]], [6, [-14, 2.5, 6]], [9.8, [-21, 3, 5]], [11, [-14, 6, 10]], [12.3, [-4, 18, 8]], [15, [8, 22, 4]]]


def smooth_lerp_v(keys, t):
    if t <= keys[0][0]: return keys[0][1]
    for (a, va), (b2, vb) in zip(keys, keys[1:]):
        if a <= t <= b2:
            f = (t - a) / (b2 - a); return [x + (y - x) * f for x, y in zip(va, vb)]
    return keys[-1][1]


SCR = []
off, aim, focal, rows = [], [], [], []
t = 0.0
while t <= END + 1e-6:
    g = game(t); p = jet(g); v = unit(vel(g))
    h = unit([v[0], 0, v[2]]); r = [-h[2], 0, h[0]]
    b, u, s, hb = (smooth_lerp(K, t) for K in (BACK, UP, SIDE, HBACK))
    o = [-b * v[c] - hb * h[c] + s * r[c] for c in range(3)]; o[1] += u
    a_path = [smooth_lerp(AHEAD, t) * v[c] for c in range(3)]
    a_path[1] -= smooth_lerp(DOWN, t)   # look onto the cloud tops below the glide
    w = smooth_lerp(TOBASE, t)
    tgt = [BASE[c] - p[c] for c in range(3)]
    # blend direction, not points: the base is far, so blend a unit look and keep the aim 60 m out
    la = unit([a_path[c] - o[c] for c in range(3)]); lb = unit([tgt[c] - o[c] for c in range(3)])
    lk = unit([(1 - w) * la[c] + w * lb[c] for c in range(3)])
    dist = 60 if w > 0 else math.dist(a_path, o)
    am = [o[c] + dist * lk[c] for c in range(3)]
    cam_t = round(g, 3)
    off.append([cam_t, [round(x, 3) for x in o]])
    aim.append([cam_t, [round(x, 3) for x in am]])
    # screen report: camera at jet + o, looking along lk, vfov from the focal, world up
    fv = 2 * math.degrees(math.atan(12 / smooth_lerp(FOCAL, t))); th = math.tan(math.radians(fv / 2))
    rt = unit([lk[2] * 0 - 0, 0, 0]) if False else unit([-lk[2], 0, lk[0]]); up = [rt[1]*lk[2]-rt[2]*lk[1], rt[2]*lk[0]-rt[0]*lk[2], rt[0]*lk[1]-rt[1]*lk[0]]
    def scr(q):
        d = [q[c] - o[c] for c in range(3)]; z = sum(d[c]*lk[c] for c in range(3))
        return (round(sum(d[c]*rt[c] for c in range(3)) / z / (th*16/9), 2), round(sum(d[c]*up[c] for c in range(3)) / z / th, 2)) if z > 0 else None
    dcam = math.sqrt(sum(x * x for x in o)); tail = math.degrees(math.acos(max(-1, min(1, -sum(o[c] * v[c] for c in range(3)) / dcam))))
    fo = smooth_lerp_v(FRIENDS, 2.33 + 0.449 * t); fd = math.sqrt(sum(x * x for x in fo))
    SCR.append((round(t, 2), scr([0, 0, 0]), scr(tgt), round(p[1] - BASE[1], 1), round(dcam, 1), round(fd, 1), round(tail)))
    rows.append((round(t, 2), round(p[1], 1), round(p[1] + o[1], 1), round(math.degrees(math.asin(max(-1, min(1, v[1])))), 1)))
    t = round(t + STEP, 6)
focal = [[round(game(k), 3), f] for k, f in FOCAL]

# 18Z4: camera roll from the jet's own roll. The take's body is [pos 3, quat xyzw 4, linvel 3, angvel 3] per step;
# the nose is local -Z. Roll rate = angvel . nose; integrated over game time from the corkscrew's start, the camera
# rolls RATIO of it (sign ROLL_SIGN: the rig's roll that turns the picture with a clockwise jet, as in 18U),
# eased in over 0.8 s. Before the corkscrew the camera does not roll (the fast roll-and-pull is held level).
ROLLK = []
if Z4:
    RATIO = float(__import__('os').environ.get('RATIO', '0.15')); ROLL_SIGN = float(__import__('os').environ.get('ROLL_SIGN', '-1'))
    def body(i): return bod[(i*KK+kp)*13:(i*KK+kp)*13+13]
    def nose(q):
        x, y, z, w = q   # rotate (0, 0, -1) by q
        return [-(2*(x*z + w*y)), -(2*(y*z - w*x)), -(1 - 2*(x*x + y*y))]
    def cumroll(g0, g1):
        i0, i1 = int(j0 + g0 / DT), int(j0 + g1 / DT); tot = 0.0
        for i in range(max(i0, 1), min(i1, nS - 1)):
            b_ = body(i); n_ = nose(b_[3:7]); tot += sum(b_[10 + c] * n_[c] for c in range(3)) * DT
        return math.degrees(tot)
    gC = game(CORK)
    tt = round(CORK + 0.125, 6)   # the [gC, 0] key below is the corkscrew start; never two keys at one time
    while tt <= END + 1e-6:
        g = game(tt); u = min(max((tt - CORK) / 0.8, 0), 1); w = u * u * (3 - 2 * u)
        ROLLK.append([round(g, 3), round(ROLL_SIGN * RATIO * w * cumroll(gC, g), 2)])
        tt = round(tt + 0.125, 6)
    ROLLK.insert(0, [round(game(0), 3), 0.0]); ROLLK.insert(1, [round(gC, 3), 0.0])
    if __import__('os').environ.get('Z5', '0') == '1':
        # 18Z5: "slightly rotate clockwise, slower than the jet": a fixed total roll RTOT over the plunge, smoothstep in
        # from the corkscrew's start and settled one second before the cut, so the last second is steady.
        RTOT = float(__import__('os').environ.get('RTOT', '55'))
        ROLLK = [[round(game(0), 3), 0.0], [round(gC, 3), 0.0]]
        tt = round(CORK + 0.25, 6)
        while tt <= END - 1.0 + 1e-6:
            u = (tt - CORK) / (END - 1.0 - CORK); w = u * u * (3 - 2 * u)
            ROLLK.append([round(game(tt), 3), round(ROLL_SIGN * RTOT * w, 2)]); tt = round(tt + 0.25, 6)
        ROLLK.append([round(game(END), 3), round(ROLL_SIGN * RTOT, 2)])
        print('fixed camera roll over the plunge:', ROLL_SIGN * RTOT, 'deg, settled at film', END - 1.0)
    print('jet roll from corkscrew start to cut (deg):', round(cumroll(gC, game(END)), 1), ' camera roll at cut:', ROLLK[-1][1])

scene = {
    "name": f"w50-{SUFFIX}-cold-open-above-cloud",
    "about": ("Cold open redo (owner on wide 8, 12 Dec): above the cloud layer, throttle 10.76, a very slow bank from 15.5, "
              "the roll to inverted from 19.29, a long pull from 23.55, a pop through scattered cloud, cut about 250 m above "
              "the skydeck; replay of the #619 solver's verified take. Camera on the friends-cut framing at the start, drifting "
              "back to 21 m through the glide, above and behind through the bank and roll, then 16 m back along the flight path "
              "in the dive; offsets follow the jet's smoothed velocity; smoothing on; every key on the camera clock."),
    "channel": "beta",
    "world": meta.get('world'),
    "timeOfDay": meta.get('timeOfDay'),
    "resolution": "1920x1080",
    "fps": 24,
    "duration": END,
    "preroll": meta.get('preroll', 3.33),
    "quality": 5,
    "motionBlur": False,
    "lead": LEAD,
    "clocks": meta['clocks'],
    "replay": TAKE,
    "openGate": False,
    "camera": {
        "type": "rig", "subject": "player", "safety": False, "smooth": float(__import__("os").environ.get("SMP", "0.2")),
        "follow": {"frame": "world", "offset": {"keys": off}},
        "look": {"aim": {"keys": aim}, "smooth": float(__import__("os").environ.get("SML", "0.12"))},
        "focal": {"keys": focal},
        **({"roll": {"keys": ROLLK, "end": "moving"}} if ROLLK else {}),
    },
}
for k in ('params', 'dayLength'):
    if k in meta: scene[k] = meta[k]
json.dump(scene, open(OUT, 'w'), indent=2)
print(json.dumps({"out": OUT, "j0": j0, "game_end": round(game(END), 3), "keys": len(off)}))
for r in SCR:
    if r[0] % 1 == 0 or r[0] >= 24.5:
        print('film %5.2f jet %s base %s  deck+%s  cam %s m (friends %s m)  off tail %s deg' % r)
for row in rows[::8]: print('film %5.2f  jet y %6.1f  lens y %6.1f  path pitch %6.1f' % row)
