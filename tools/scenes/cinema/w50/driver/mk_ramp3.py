"""Ramp pair on desert 2's launch ramp: bot slightly ahead, player's buggy nearer the camera.

Usage: python3 mk_ramp3.py CONFIG.json   (pace, side, lead, lip, trim keys, timeOfDay, out)
"""
import json, sys

cfg = json.load(open(sys.argv[1]))
S = (322.4, 154.7)
d = (0.383, 0.924)            # travel
r = (-0.924, 0.383)           # the riders' right (west, the sun side)


def P(a, s=0.0):
    return [round(S[0] + d[0] * a + r[0] * s, 1), round(S[1] + d[1] * a + r[1] * s, 1)]


def C(a, s, up):
    x, z = P(a, s)
    return {"x": x, "z": z, "up": up}


PACE, SIDE, LEAD, LIP = cfg['pace'], cfg['side'], cfg['lead'], cfg['lip']
END = cfg.get('end', 9.5)
scene = {
    "name": "w50-17d-ramp-pair-desert",
    "channel": "beta",
    "about": "Set 1 bots couplet: 'I taught the bots to take the ramps in pairs and stick the landing / Side by side and airborne, and they land it, still upstanding'. A bot and the player's buggy take desert 2's launch ramp as a staggered pair, the bot a car length ahead, sail, and land on the marked strip, then run on flat out across the desert valley at low sun. The player's buggy is trimmed in the air with eased analogue throttle (scene axes); the bot holds its pilot's own air throttle. No water, surf or space base near. Beta v26.12.1012.",
    "world": {"planet": "desert", "seed": 2, "vehicle": "buggy", "query": {"weather": "0"},
              "params": {"bots.tagBeams": False, "bots.freeSpirit": 0}},
    "timeOfDay": cfg.get('timeOfDay', 12.3), "resolution": "3840x2160", "fps": 30, "duration": END, "preroll": 1,
    "quality": 5, "motionBlur": False,
    "axes": cfg['axes'],
    "bots": {"bots": 1, "player": True, "kinds": ["buggy"], "end": END, "cues": [
        {"t": 0, "bot": [0], "place": [{"at": P(-60 + LEAD, -SIDE), "face": P(0, -SIDE), "speed": PACE}]},
        {"t": 0, "bot": "player", "place": {"at": P(-60, SIDE), "face": P(0, SIDE), "speed": PACE}},
        {"t": 0, "bot": 0, "do": "waypoints", "speed": PACE, "points": [P(-30, -SIDE), P(0, -SIDE), P(10, -SIDE)]},
        {"t": LIP, "bot": 0, "do": "waypoints", "speed": 40, "points": [P(200, -SIDE), P(320, -SIDE)]}]},
    "camera": {"type": "track", "subject": "player", "keys": cfg.get('camera') or [
        {"t": 0, "position": C(-48, 14, 1.0), "aim": [0, 0.8, 0], "fov": 40, "ease": "inOut"},
        {"t": LIP - 0.6, "position": C(-8, 15, 1.4), "aim": [0, 1.0, 0], "fov": 40},
        {"t": LIP + 1.0, "position": C(20, 17, 4.5), "aim": [0, 1.0, 0], "fov": 42},
        {"t": LIP + 2.4, "position": C(46, 15, 1.2), "aim": [0, 0.8, 0], "fov": 40},
        {"t": END, "position": C(60, 14, 1.0), "aim": [0, 0.6, 0], "fov": 36}]},
}
if cfg.get('timeScale'):
    scene['timeScale'] = cfg['timeScale']
json.dump(scene, open(cfg['out'], 'w'), indent=2)
print('wrote', cfg['out'])
