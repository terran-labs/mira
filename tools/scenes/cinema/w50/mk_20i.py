"""Write 20i-orbit-hovercraft-offaxis.json and 20i-orbit-hovercraft-offaxis-4k.json on v26.12.1206.

Owner on 20h Ring 1 (12 Dec):
"My God, it's gorgeous. Wonderful look with this... I love all the fluffy clouds. Please be slightly off axis
from directly behind the hovercraft for the shot, otherwise it looks absolutely perfect. I love love love love
the rapid transition up to the planetary orbital layer."

Change from 20h: start camera slightly off-axis (~26 deg rear three-quarter right of directly behind the
hovercraft, +3.4 m X, -6.9 m Z), smoothly curving onto the exact same vertical climb column [271.6, y, -1100.5]
so the rapid ascent and orbital view with cloudLimbRing=1 are 100% identical to 20h Ring 1.
"""
import json, math, pathlib

A41, AEND = 1100.0, 1700.0
LEAD, DUR = 3.0, 8.4
CRAFT = [272.0, -1089.5]
FACE = [272.2, -1070.0]
X, Z = 271.6, -1100.5

# Start ~26 deg off-axis to the right of straight behind, easing smoothly onto [X, y, Z] as the climb begins
cam = [
    [275.4, 2.7, -1096.4],   # 0: slightly off-axis rear 3/4 (+3.4 m right, 6.9 m back -> 7.7 m, 26 deg)
    [274.2, 4.4, -1098.8],   # 1: gentle sweep back and up
    [X, 7.8, Z],             # 2: meets exact 20h climb column
    [X, 18.0, Z],
    [X, 60.0, Z],
    [X, 250.0, Z],
    [X, A41, Z],
    [X, AEND, Z],
]

def plen(p):
    return sum(math.dist(p[i], p[i + 1]) for i in range(len(p) - 1))

L = plen(cam)
T_ORB = 4.1
d41 = plen(cam[:7]); OFF = 3.0
ts = [i * 0.05 for i in range(int(DUR * 20) + 1)]
RK = [(0.0, 0.40), (2.5, 0.45), (3.0, 2.5), (3.4, 5.4), (3.8, 3.5), (4.1, 1.6), (4.8, 0.3), (6.0, 0.08), (8.4, 0.03)]

def rate(t):
    for (a, ra), (b, rb) in zip(RK, RK[1:]):
        if t <= b: return ra + (rb - ra) * (t - a) / (b - a)
    return RK[-1][1]

def integ(scale_mid, scale_tail):
    g = math.log(OFF); out = [0.0]
    for i in range(1, len(ts)):
        tm = (ts[i] + ts[i - 1]) / 2
        r = rate(tm) * (scale_mid if 2.5 < tm <= 4.1 else scale_tail if tm > 4.1 else 1.0)
        g += r * 0.05; out.append(math.exp(g) - OFF)
    return out

def solve():
    sm, st = 1.0, 1.0
    for _ in range(40):
        lo, hi = 0.2, 5.0
        for _ in range(60):
            sm = (lo + hi) / 2
            if integ(sm, st)[round(T_ORB / 0.05)] < d41: lo = sm
            else: hi = sm
        lo, hi = 0.0, 10.0
        for _ in range(60):
            st = (lo + hi) / 2
            if integ(sm, st)[-1] < L: lo = st
            else: hi = st
    return sm, st

A, FLOOR = solve()
D = integ(A, FLOOR)
def d_of(t): return D[min(round(t / 0.05), len(D) - 1)]
along = [[round(LEAD, 2), 0.0]] + [[round(t + LEAD, 2), round(min(d_of(t) / L, 1.0), 6)] for t in ts[1:]]

def cam_at(dd):
    for a, b in zip(cam, cam[1:]):
        sg = math.dist(a, b)
        if dd <= sg: u = dd / sg; return [a[k] + (b[k] - a[k]) * u for k in range(3)]
        dd -= sg
    return list(cam[-1])

def smooth(u):
    u = min(max(u, 0.0), 1.0)
    return u * u * (3.0 - 2.0 * u)

def pitch_at(t):
    return math.radians(-5.0 - 83.0 * smooth((t - 1.0) / 3.3))

yaw_orb = math.atan2(FACE[0] - CRAFT[0], FACE[1] - CRAFT[1])
look, lt = [], []
for t in ts:
    if round(t * 20) % 2: continue
    c = cam_at(d_of(t))
    # Aim directly at the hovercraft at t=0, smoothly blending yaw to yaw_orb by t=2.6 s as climb begins
    yaw_craft = math.atan2(CRAFT[0] - c[0], CRAFT[1] - c[2])
    w_orb = smooth((t - 0.6) / 2.2)
    yaw = yaw_craft * (1.0 - w_orb) + yaw_orb * w_orb
    p = pitch_at(t)
    look.append([
        round(c[0] + 100 * math.cos(p) * math.sin(yaw), 3),
        round(c[1] + 100 * math.sin(p), 3),
        round(c[2] + 100 * math.cos(p) * math.cos(yaw), 3),
    ])
    lt.append(t)

pts, tt = [look[0]], [lt[0]]
for p, t in zip(look[1:], lt[1:]):
    if math.dist(p, pts[-1]) > 1e-3: pts.append(p); tt.append(t)
cum = [0.0]
for a, b in zip(pts, pts[1:]): cum.append(cum[-1] + math.dist(a, b))
LL = cum[-1]
lal = [[round(t + LEAD, 2), round(c / LL, 6)] for t, c in zip(tt, cum)]
roll = [[round(LEAD + T_ORB - 0.6, 2), 0.0], [round(LEAD + DUR, 2), 22.0]]

base_scene = {
    "name": "w50-20i-orbit-hovercraft-offaxis",
    "about": ("Orbit 20i (owner on 20h Ring 1, 12 Dec): slightly off-axis (~26 deg rear 3/4) start behind the hovercraft, "
              "flowing smoothly onto the exact 20h vertical climb column and orbital view with beta v26.12.1206 fluffy cloud ring (cloudLimbRing=1)."),
    "channel": "beta",
    "planet": "archipelago", "seed": 7,
    "params": {"bots.tagBeams": False, "world.spaceBases": 0, "post.cloudLimbRing": 1},
    "query": {"weather": "0"}, "weather": 0.1,
    "timeOfDay": 12.3, "dayLength": 0,
    "resolution": "1920x1080", "fps": 24, "duration": DUR, "preroll": LEAD + 0.5, "lead": LEAD, "quality": 5, "motionBlur": False,
    "random": "w50-20g-orbit-hovercraft-single-pull",
    "camera": {
        "type": "rig", "path": cam, "along": {"keys": along, "start": "still", "end": "moving"},
        "look": {"path": pts, "along": {"keys": lal, "start": "still", "end": "still"}, "smooth": 0.0},
        "roll": {"keys": roll, "start": "still", "end": "moving"}, "focal": 22, "safety": False,
    },
    "bots": {"bots": 1, "kinds": ["hovercraft"], "end": LEAD + DUR + 1, "cues": [
        {"t": 0, "bot": 0, "place": {"at": CRAFT, "face": FACE, "speed": 0}},
        {"t": 0, "bot": 0, "do": "stay"},
    ]},
}

W = pathlib.Path('/private/tmp/mira-589-t1206/tools/scenes/cinema/w50')
(W / '20i-orbit-hovercraft-offaxis.json').write_text(json.dumps(base_scene, indent=2) + '\n')

master_scene = json.loads(json.dumps(base_scene))
master_scene['resolution'] = '3840x2880'
master_scene['openGate'] = True
master_scene['motionBlur'] = {'subframes': 4, 'shutter': 180}
(W / '20i-orbit-hovercraft-offaxis-4k.json').write_text(json.dumps(master_scene, indent=2) + '\n')
print('Wrote 20i draft + 4K scenes in', W)
