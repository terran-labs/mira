"""Write masters/manifest.json from the rendered masters and the shot notes below."""
import glob, json, os, subprocess
M = '/Users/vtn/Movies/MiraWeekly/weeks/2026-W50/masters'
WT = '/private/tmp/mira-535-scenes'
commit = subprocess.check_output(['git', '-C', WT, 'rev-parse', 'HEAD'], text=True).strip()
capture = '585814773d21950221029953fe2b493e0f79edb8'
# scene: (feature, shipped, usable in, usable out, 9:16 crop centre across 0..1 or None, slow motion)
NOTES = {
    '01-cold-open': ('Layered clouds with the sun on them', '2026-12-05', 1.5, 10.0, 0.5, False),
    '05-cave': ('Drivable hillside caves', '2026-12-05', 0.0, 7.5, 0.5, False),
    '04-night': ('Wildflowers, chrome headlights and aurora curtains', '2026-12-02, 2026-12-05, 2026-12-06', 0.0, 10.0, 0.55, False),
    '08-orbit': ('High orbit with weather fronts', '2026-12-04, 2026-12-08', 0.0, 10.0, 0.5, False),
    '06-mars': ('Mars: dunes, iron-oxide dust and the small low sun', '2026-12-09', 0.5, 5.0, 0.5, False),
    '09-omega': ('Omega for every player and its weight-scaled splash crown', '2026-12-09', 0.3, 3.2, 0.45, True),
    '11-rim-run': ('Bot pack on the summit road (roads and bots, 2 and 3 December)', '2026-12-02, 2026-12-03', 1.0, 4.5, 0.5, False),
    '14-mushrooms': ('Bouncy mushrooms', '2026-12-08', 0.5, 5.5, 0.5, False),
    '10b-jets': ('Jets hover on small flames and turn sharper; a vee low over the sea', '2026-12-06', 1.6, 3.8, 0.5, False),
    '10a-ramps': ('Monolith ramps and bots that jump them in pairs', '2026-12-02, 2026-12-03', 5.0, 8.0, 0.5, True),
    '02-kelp-v4': ('The hovercraft that becomes a submarine, on the surface before its dive', '2026-12-05', 0.0, 1.0, 0.5, False),
}
out = []
for path in sorted(glob.glob(f'{WT}/tools/scenes/cinema/w50/masters/*.json')):
    name = os.path.basename(path)[:-5]
    s = json.load(open(path))
    vertical = name.endswith('-vertical')
    key = name.replace('-vertical', '')
    feature, shipped, tin, tout, crop, slow = NOTES[key]
    if name == '04-night-vertical': tout = 6.0  # the buggy reaches the right edge at about 6 s
    files = sorted(glob.glob(f"{M}/{s['name']}-*.mov"))
    if not files:
        continue
    f = files[-1]
    probe = subprocess.check_output(['/opt/homebrew/bin/ffprobe', '-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets,width,height,r_frame_rate:format=duration,size', '-of', 'json', f], text=True)
    p = json.loads(probe)
    st, fm = p['streams'][0], p['format']
    world = s.get('world', {})
    out.append({
        'file': os.path.basename(f),
        'scene': f'tools/scenes/cinema/w50/masters/{name}.json',
        'sceneCommit': commit, 'captureCommit': capture,
        'world': world.get('planet'), 'seed': world.get('seed'),
        'feature': feature, 'shipped': shipped,
        'size': f"{st['width']}x{st['height']}", 'fps': st['r_frame_rate'],
        'duration': round(float(fm['duration']), 3), 'frames': int(st['nb_read_packets']), 'bytes': int(fm['size']),
        'in': tin, 'out': min(tout, round(float(fm['duration']), 3)),
        'cropCentre916': None if vertical else crop,
        'slowMotion': slow, 'motionBlur': '16 sub-frames, 180 degree shutter',
    })
json.dump({'week': '2026-W50', 'window': '2026-12-02 to 2026-12-09', 'clips': out}, open(f'{M}/manifest.json', 'w'), indent=2)
print(len(out), 'clips,', sum(c['bytes'] for c in out) / 1e9, 'GB')
