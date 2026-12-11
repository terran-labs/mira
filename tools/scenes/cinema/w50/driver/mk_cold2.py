"""Cold open v4: eased analogue flight, roll on the word "roll", dive commits on "dive".

Usage: python3 mk_cold2.py CONFIG.json
CONFIG: { planet, seed, timeOfDay, roll, dive, end, start: [x, y, z], heading, speed,
          target: [x, y, z] or null, trace: path to a trace log of this same flight or null,
          out: scene path, vertical: bool }
Move `roll` and `dive` to the song's words; everything (inputs, camera) is keyed from them.
"""
import json, math, re, sys

cfg = json.load(open(sys.argv[1]))
R, D, END = cfg['roll'], cfg['dive'], cfg['end']
V = cfg.get('vertical', False)

# Controls: x roll (+ right), y pitch (- pulls back), z throttle (0..1 in flight; 0.5 is neutral).
RI, RH, RR = cfg.get('rollIn', 1.8), cfg.get('rollHold', 3.0), cfg.get('rollRate', 0.55)
axes = [
    {"at": 0.0, "z": 0.5},
    {"at": 0.5, "z": cfg.get('glideThrottle', 0.5)},        # easy on the throttle
    {"at": R - cfg.get('throttleLead', 4.0), "z": cfg.get('glideThrottle', 0.5)},   # calm glide
    {"at": R - 0.8, "z": 1.0},                               # throttle eases up over ~3 s
    {"at": R, "x": 0.0, "ease": "in"},                       # the roll starts on the word
    {"at": R + RI, "x": RR},                                 # roll rate builds
    {"at": R + RH, "x": RR, "y": 0.0, "ease": "in"},        # inverted: start letting the roll go
    {"at": R + RH + 0.8, "x": 0.0, "y": -0.3},               # a gentle pull begins
    {"at": D - cfg.get('pullLead', 0.4), "y": -cfg.get('pull', 1.0)},                # tightest onto the word
] + ([
    {"at": D + cfg.get('slantHold', 0.1), "y": -cfg.get('pull', 1.0), "ease": "inOut"},  # pull through the word
    {"at": D + cfg.get('slantHold', 0.1) + 0.3, "y": cfg.get('slantTrim', -0.1)},       # let go: hold the slant
    {"at": END, "y": cfg.get('slantTrim', -0.1)},
] if cfg.get('slant') else [
    {"at": D + cfg.get('pullHold', 1.1), "y": -cfg.get('pull', 1.0), "ease": "inOut"},  # through the vertical
    {"at": D + cfg.get('pullHold', 1.1) + cfg.get('levelIn', 0.6), "y": cfg.get('levelTrim', 0.0)},  # level out
    {"at": END, "y": cfg.get('levelTrim', 0.0)},
]) + [
    {"at": D - 0.6, "z": 1.0},
    {"at": D + 0.8, "z": cfg.get('diveThrottle', 0.4)},
]

# Where the jet is, from a trace of this same flight: frame -> position (first sub-frame).
track = {}
if cfg.get('trace'):
    for line in open(cfg['trace']):
        m = re.search(r'trace frame (\d+) sub 0 .*?player drawn ([-\d.]+) ([-\d.]+) ([-\d.]+)', line)
        if m: track[int(m.group(1))] = tuple(float(v) + sh for v, sh in zip(m.group(2, 3, 4), cfg.get('traceShift', [0, 0, 0])))
FPS = 30


def pos(t):
    f = min(max(track), max(min(track), round(t * FPS)))
    return track[f]


def aim_at_target(t, k=18.0, lift=0.0):
    """Follow-camera aim offset (from the jet) pointing k metres toward the landmark."""
    if not track or not cfg.get('target'):
        return None
    p, T = pos(t), cfg['target']
    d = [T[i] - p[i] for i in range(3)]
    if k is None:  # the look point is the landmark itself
        return [round(d[0], 2), round(d[1] + lift, 2), round(d[2], 2)]
    n = math.sqrt(sum(c * c for c in d)) or 1
    return [round(d[0] / n * k, 2), round(d[1] / n * k + lift, 2), round(d[2] / n * k, 2)]


fov = (lambda h: round(h * 1.4, 1)) if V else (lambda h: h)
ahead = 3 if V else 14  # a tall frame keeps the jet nearer the centre
keys = [
    {"t": 0, "offset": [-12, 10, 6], "aim": [ahead, -10, 0], "fov": fov(40), "ease": "inOut"},            # high, looking down: the jet against lit cloud
    {"t": R - 4.0, "offset": [-9, 8, 7], "aim": [ahead, -9, 0], "fov": fov(40)},                          # slow push in on the glide
    {"t": R - 0.5, "offset": [-16, 8, 5], "aim": [ahead * 0.7, -8, 0], "roll": 0, "fov": fov(40)},       # pull back as it throttles up
    {"t": R + 1.4, "offset": [-14, 9, 10], "aim": [6 if not V else 2, -6, 0], "roll": -20, "fov": fov(42)},  # bank with the jet
]
tw = bool(track and cfg.get('target'))  # aims toward the landmark are world-frame already
dive_aim = aim_at_target(D) or [-4, -12, 0]
end_aim = aim_at_target(END, None) or [-10, -17, 0]
keys += [
    {"t": D - 0.4, "offset": [-3, 14, 6], "aim": dive_aim, "roll": -30, "fov": fov(44), "_world": tw},  # tip over the edge
    {"t": D + 2.0, "offset": cfg.get('midOffset', [4, 12, 1]), "aim": aim_at_target(D + 2.0, None) or dive_aim, "roll": -8, "fov": fov(46), "_world": tw},
    {"t": END, "offset": cfg.get('endOffset', [8, 9, -1]), "aim": end_aim, "roll": 0, "fov": fov(cfg.get('endFov', 42)), "_world": tw},
]

# A tall frame: the glide's camera nearer the jet's line and aimed closer to it, so the jet sits
# in the upper middle of the frame with the cloud and peaks below it.
if V:
    for k in keys[:4]:
        k['offset'] = [k['offset'][0], k['offset'][1] * 0.8, k['offset'][2] * 0.35]
        k['aim'] = [k['aim'][0], k['aim'][1] * 0.5, k['aim'][2]]
# Keys above are authored for a jet flying +x with +z on its right; turn them to the real heading
# (degrees, 0 faces -z): forward f = (-sin h, -cos h), right r = (cos h, -sin h).
hr = math.radians(cfg['heading'])
fx, fz, rx, rz = -math.sin(hr), -math.cos(hr), math.cos(hr), -math.sin(hr)
def turn(v):
    return [round(v[0] * fx + v[2] * rx, 2), v[1], round(v[0] * fz + v[2] * rz, 2)]
for k in keys:
    k['offset'] = turn(k['offset'])
    if k.get('aim') is not None and not k.get('_world'):
        k['aim'] = turn(k['aim'])
    k.pop('_world', None)

scene = {
    "channel": "beta",
    "name": "w50-18-cold-open-flight" + ("-vertical" if V else ""),
    "about": "Cold open: the player's jet glides at dawn, eases its throttle up, rolls inverted on the song's word 'roll' and pulls through a split-S into a dive at " + cfg.get('landmark', 'the planet') + " on 'dive'. Flown with eased analogue controls (scene axes), real physics.",
    "world": {"planet": cfg['planet'], "seed": cfg['seed'], "vehicle": "jet", "params": {"bots.count": 0}},
    "timeOfDay": cfg['timeOfDay'],
    "resolution": "2160x3840" if V else "3840x2160", "fps": 30, "duration": END, "preroll": 1, "quality": 5, "motionBlur": False,
    "input": [{"at": 0.05, "code": "Space", "down": True}, {"at": 0.15, "code": "Space", "down": False}],
    "axes": axes,
    "bots": {"bots": 0, "player": True, "end": 0.5, "cues": [
        {"t": 0, "bot": "player", "place": {"at": cfg['start'], "heading": cfg['heading'], "speed": cfg['speed']}}]},
    "camera": {"type": "follow", "subject": "player", "frame": "world", "safety": False, "keys": keys},
}
if cfg.get('query'):
    scene['world']['query'] = cfg['query']
json.dump(scene, open(cfg['out'], 'w'), indent=2)
print('wrote', cfg['out'], 'roll', R, 'dive', D, 'end', END, 'track frames', len(track))
