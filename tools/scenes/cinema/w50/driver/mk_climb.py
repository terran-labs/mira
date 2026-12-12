"""Sky ceiling test: one continuous linear camera climb 350 -> 800 m over 15 s, facing the sunrise
(alpine 7, tod 23.8 at x 640, about 07:18 local), plus the 18b jet gliding below as scale. Altitude at
frame f (30 fps) is exactly 350 + 450 * f / 450 m, because the free camera's keys are linear."""
import json, sys
base = json.load(open('/tmp/mira-535-driver/scout-meadow/skyalt-420.json'))
s = base; s['name'] = 'w50-sky-ceiling-climb'; s['duration'] = 15.0
s['about'] = ("Sky ceiling test: fixed-heading camera at (640, y, 600) facing the sunrise, y climbing linearly from 350 m at 0 s "
              "to 800 m at 15 s (altitude = 350 + 30 * t m). Alpine 7, timeOfDay 23.8, sun.dayLength 0, beta channel.")
s['camera'] = {"type": "free", "safety": False, "keys": [
  {"t": 0, "position": [640, 350, 600], "target": [900, 385, 560], "fov": 60, "ease": "linear"},
  {"t": 15, "position": [640, 800, 600], "target": [900, 835, 560], "fov": 60, "ease": "linear"}]}
json.dump(s, open(sys.argv[1], 'w'), indent=2)
print('ok')
