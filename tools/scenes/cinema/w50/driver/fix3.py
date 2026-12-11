import json
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 2)
D='/private/tmp/mira-535-scenes/tools/scenes/cinema/w50/'
def ld(n): return json.load(open(D+n))
def sv(n,s): json.dump(s,open(D+n,'w'),indent=2)
# cold open: a little later dawn
s=ld('01-cold-open.json'); s['timeOfDay']=7.3; sv('01-cold-open.json',s)
# ramps: start closer, camera higher and further out so the run-up is in view
Z=-729.1
s=ld('10a-ramps.json')
s['camera']['keys']=[{"t":0,"position":[-92,24,-672],"aim":[0,1,-1],"fov":38},{"t":8,"position":[-142,26,-670],"aim":[0,1,0],"fov":42}]
s['bots']['cues'][0]['place']=[{"at":[-8,Z-2.2],"heading":90,"speed":26},{"at":[-8,Z+2.2],"heading":90,"speed":26}]
sv('10a-ramps.json',s)
# jets: closer start, camera level with them and further off the line
s=ld('10b-jets.json'); Y=22; L=256
s['duration']=7
s['camera']['keys']=[{"t":0,"position":[110,20,L+26],"aim":[0,0,0],"fov":28},{"t":7,"position":[118,21,L+28],"aim":[0,0,0],"fov":40}]
s['bots']['cues'][0]['place']=[{"at":[-120,Y,L],"heading":-90,"speed":44},{"at":[-134,Y,L+14],"heading":-90,"speed":44},{"at":[-134,Y,L-14],"heading":-90,"speed":44}]
s['bots']['end']=7
sv('10b-jets.json',s)
# recurring: orbit on the land side so the sea is behind the buggy; buggy side-on
s=ld('13-recurring.json')
s['camera']['keys']=[{"t":0,"radius":16,"height":4,"angle":-35,"aim":[0,1.4,0],"fov":40,"ease":"inOut"},{"t":12,"radius":16,"height":4,"angle":25,"aim":[0,1.4,0],"fov":40}]
s['bots']['cues'][0]['place']['heading']=90
s['about']="THE RECURRING SHOT (film every week, unchanged): archipelago seed 7, north beach. The player's buggy parked at (-30, 6), heading 90 degrees (nose to -x); the camera orbits that point at 16 m radius, 4 m up, from bearing -35 to 25 degrees over 12 s, aimed 1.4 m above the ground, at local 16:00, clear weather, no bots. The sea is behind the buggy, the island's hills to the side, sky above. 9:16 crop centre: frame centre (the buggy)."
sv('13-recurring.json',s)
# rim run: start closer to the crest
def rim(a,r): return {"landmark":"road","road":"rim","along":a,"right":r}
s=ld('11-rim-run.json')
s['bots']['cues'][0]['place']=[{"at":rim(8,-2),"face":rim(0,-2),"speed":10},{"at":rim(14,2),"face":rim(2,2),"speed":10},{"at":rim(20,-2),"face":rim(8,-2),"speed":10},{"at":rim(26,2),"face":rim(14,2),"speed":10}]
s['bots']['cues'][1]['points']=s['bots']['cues'][1]['points'][1:]
s['bots']['cues'][2]['points']=s['bots']['cues'][2]['points'][1:]
sv('11-rim-run.json',s)
# omega: camera higher above the swell, on the entry
s=ld('09-omega.json')
s['camera']['keys']=[{"t":0,"position":[14,3.6,44],"aim":[0,1.0,0],"fov":34},{"t":6,"position":[12,3.8,42],"aim":[0,0.6,0],"fov":40}]
sv('09-omega.json',s)
# night: clear weather
s=ld('04-night.json'); s['world']['query']['weather']='0'; sv('04-night.json',s)
print('ok')
