import json
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 2)
D='/private/tmp/mira-535-scenes/tools/scenes/cinema/w50/'
base={"resolution":"3840x2160","fps":30,"preroll":1,"quality":5,"motionBlur":False}
def save(n,s): json.dump({**base,**s},open(D+n,'w'),indent=2)
def rim(a,r): return {"landmark":"road","road":"rim","along":a,"right":r}
def vol(a,r): return {"landmark":"road","along":a,"right":r}
save('11-rim-run.json',{"name":"w50-11-rim-run",
 "about":"Rim run, redone: four buggies come round the crater rim past the lake, crest the top of the summit road and pour down toward a low camera, backlit by a low sun with dust in the air. 9:16 crop centre: frame centre (the lead buggy).",
 "world":{"planet":"archipelago","seed":7,"query":{"weather":"0"},"params":{"bots.tagBeams":False}},
 "timeOfDay":tod(17.3,110),"duration":9,
 "camera":{"type":"track","subject":0,"keys":[{"t":0,"position":{**vol(-46,5.5),"up":0.8},"aim":[0,0.8,0],"fov":32},{"t":9,"position":{**vol(-50,6.5),"up":1.1},"aim":[0,0.6,0],"fov":42}]},
 "bots":{"bots":4,"kinds":["buggy","buggy","buggy","buggy"],"end":9,"cues":[
   {"t":0,"bot":[0,1,2,3],"place":[
      {"at":rim(20,-2),"face":rim(4,-2),"speed":9},{"at":rim(26,2),"face":rim(10,2),"speed":9},
      {"at":rim(33,-2),"face":rim(17,-2),"speed":9},{"at":rim(40,2),"face":rim(24,2),"speed":9}]},
   {"t":0,"bot":0,"do":"waypoints","speed":13,"points":[rim(6,-2),vol(-6,-2),vol(-24,-2.5),vol(-44,-2.5),vol(-70,-2.5),vol(-100,-2.5)]},
   {"t":0,"bot":1,"do":"waypoints","speed":13,"points":[rim(10,2),vol(-4,2),vol(-22,2.5),vol(-42,2.5),vol(-68,2.5),vol(-98,2.5)]},
   {"t":0,"bot":2,"do":"formation","leader":0,"offset":[0,0,11]},
   {"t":0,"bot":3,"do":"formation","leader":1,"offset":[0,0,11]}]}})
cam0=[-442,19.6,-517]; cam1=[-430,18.9,-532]; car=[-414,-553]
save('04-night.json',{"name":"w50-04-night",
 "about":"Night on Alpine: a slow push-in over wildflowers (5 December) toward a buggy with its chrome headlights lit (5 and 8 December), an aurora curtain arcing over the monolith and the ridge (2 and 6 December), falling stars on. 9:16 crop centre: about 55% across (the buggy and the aurora above it).",
 "world":{"planet":"alpine","seed":7,"query":{"aurora":"1","comet":"1"},"params":{"sky.auroraActivity":1,"weather.auroraFrequency":1,"weather.cometFrequency":1,"bots.tagBeams":False}},
 "timeOfDay":tod(21.3,-420),"duration":10,
 "camera":{"type":"free","keys":[{"t":0,"position":cam0,"target":[-398,34,-592],"fov":44},{"t":10,"position":cam1,"target":[-401,30,-590],"fov":40}]},
 "bots":{"bots":1,"kinds":["buggy"],"end":10,"cues":[
   {"t":0,"bot":0,"place":{"at":car,"face":[cam0[0],cam0[2]],"speed":0}},
   {"t":0,"bot":0,"do":"stay"}]}})
print('ok')
