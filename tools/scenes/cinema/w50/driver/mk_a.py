import json
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 2)
D='/private/tmp/mira-535-scenes/tools/scenes/cinema/w50/'
base={"resolution":"3840x2160","fps":30,"preroll":1,"quality":5,"motionBlur":False}
def save(n,s): json.dump({**base,**s},open(D+n,'w'),indent=2)
# 06 Mars: buggy small, crossing the dunes toward a low sun
save('06-mars.json',{
 "name":"w50-06-mars",
 "about":"Mars (renamed from Ares IV, 9 December): a lone buggy crosses rippled dunes toward a low sun going blue at the edges, kicking up iron-oxide dust. 9:16 crop centre: frame centre (the buggy is held there).",
 "world":{"planet":"ares","seed":7,"params":{"bots.tagBeams":False}},
 "timeOfDay":tod(17.15,130),"duration":11,
 "camera":{"type":"track","subject":0,"keys":[
   {"t":0,"position":{"x":130,"z":128,"up":3.0},"aim":[0,1,0],"fov":34},
   {"t":11,"position":{"x":124,"z":118,"up":4.5},"aim":[0,1,0],"fov":30}]},
 "bots":{"bots":1,"kinds":["buggy"],"end":11,"cues":[
   {"t":0,"bot":0,"place":{"at":[10,215],"face":[10,40],"speed":12}},
   {"t":0,"bot":0,"do":"waypoints","speed":14,"points":[[8,170],[4,120],[0,70],[-6,20],[-12,-40]]}]}})
# 08 high orbit
save('08-orbit.json',{
 "name":"w50-08-orbit",
 "about":"High orbit (4 December) with weather fronts (8 December): a slow drift over the archipelago planet, clouds banked in fronts, the limb lit. 9:16 crop centre: frame centre (the island).",
 "world":{"planet":"archipelago","seed":7},"timeOfDay":15.5,"weather":0.55,"duration":10,
 "camera":{"type":"free","safety":False,"keys":[
   {"t":0,"position":[-150,880,760],"target":[0,0,-420],"fov":46},
   {"t":10,"position":[170,960,640],"target":[40,0,-430],"fov":44}]}})
# 09 Omega splash
save('09-omega.json',{
 "name":"w50-09-omega",
 "about":"Omega (open to every player, 9 December) charges off the beach into the sea and throws its weight-scaled splash crown (9 December), seen from a low camera in the water. 9:16 crop centre: about 45% across, on the splash.",
 "world":{"planet":"archipelago","seed":7,"vehicle":"omega","params":{"bots.count":0}},
 "timeOfDay":tod(17.0,18),"duration":8,
 "input":[{"at":0,"code":"KeyW","down":True}],
 "camera":{"type":"track","subject":"player","safety":{"liquid":False,"ground":True,"clearance":0.3},"keys":[
   {"t":0,"position":[20,0.9,60],"aim":[0,1.5,0],"fov":34},
   {"t":8,"position":[16,1.1,57],"aim":[0,1.2,0],"fov":40}]},
 "bots":{"bots":0,"player":True,"end":1,"cues":[
   {"t":0,"bot":"player","place":{"at":[2,-14],"heading":180,"up":1.0,"speed":13}}]}})
print('ok')
