import json
D='/private/tmp/mira-535-scenes/tools/scenes/cinema/w50/'
def ld(n): return json.load(open(D+n))
def sv(n,s): json.dump(s,open(D+n,'w'),indent=2)
s=ld('04-night.json')
s['world']['params'].update({"post.volumetricFogDensity":0,"weather.fogDensity":0.00004})
s['bots']['cues'][0]['place']={"at":[-414,-553],"face":[-380,-545],"speed":0}
sv('04-night.json',s)
s=ld('02-kelp.json'); s['duration']=6.5; s['camera']['keys'][-1]['t']=6.5; sv('02-kelp.json',s)
s=ld('03-surface.json')
s['camera']['keys']=[{"t":0,"position":[-172,-8,74],"target":[-170,-8,40],"fov":46},
  {"t":3,"position":[-168,-2.5,72],"target":[-160,1,25],"ease":"inOut"},
  {"t":5,"position":[-165,1.6,76],"target":[-150,4,10]},
  {"t":10,"position":[-160,20,96],"target":[-70,50,-400],"fov":44}]
sv('03-surface.json',s)
s=ld('12-showpiece.json'); J=170
s['camera']['keys'][-2]={"t":30,"position":[20,150,-360],"target":[60,170,-470]}
s['camera']['keys'][-1]={"t":35,"position":[34,175,-390],"target":[90,180,-520],"fov":42}
s['bots']['cues'][0]['place']=[{"at":[560,J,-440],"heading":90,"speed":40},{"at":[574,J,-426],"heading":90,"speed":40},{"at":[574,J,-454],"heading":90,"speed":40}]
s['bots']['cues'][1]['points']=[[300,J,-440],[0,J,-440],[-300,J,-440],[-600,J,-440]]
sv('12-showpiece.json',s)
print('ok')
