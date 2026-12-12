import json
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 2)
D='/private/tmp/mira-535-scenes/tools/scenes/cinema/w50/'
base={"resolution":"3840x2160","fps":30,"preroll":1,"quality":5,"motionBlur":False}
def save(n,s): json.dump({**base,**s},open(D+n,'w'),indent=2)
Z=-729.1
save('10a-ramps.json',{"name":"w50-10a-ramps",
 "about":"Monolith ramps (2 December) and bots that take them in pairs (3 December): two buggies side by side launch off the ramp pair and over its spire, seen from the side in low sun. 9:16 crop centre: on the lead buggy, which the camera holds at centre.",
 "world":{"planet":"archipelago","seed":7,"query":{"weather":"0"},"params":{"bots.tagBeams":False}},
 "timeOfDay":tod(16.9,-120),"duration":8,
 "camera":{"type":"track","subject":0,"keys":[{"t":0,"position":[-98,15,-684],"aim":[0,1,-1],"fov":40},{"t":8,"position":[-140,17,-682],"aim":[0,1,0],"fov":44}]},
 "bots":{"bots":2,"kinds":["buggy","buggy"],"end":8,"cues":[
   {"t":0,"bot":[0,1],"place":[{"at":[30,Z-2.2],"heading":90,"speed":24},{"at":[30,Z+2.2],"heading":90,"speed":24}]},
   {"t":0,"bot":0,"do":"waypoints","speed":32,"points":[[-30,Z-2.2],[-90,Z-2.2],[-150,Z-2.2],[-210,Z-2.2],[-260,Z-2.2]]},
   {"t":0,"bot":1,"do":"waypoints","speed":32,"points":[[-30,Z+2.2],[-90,Z+2.2],[-150,Z+2.2],[-210,Z+2.2],[-260,Z+2.2]]}]}})
Y=22; L=256
save('10b-jets.json',{"name":"w50-10b-jets",
 "about":"A vee of three jets skims the sea at 22 m straight at a low camera and banks past it, backlit by a low sun; jets hover on small flames and turn sharper since 6 December. 9:16 crop centre: frame centre (the leader).",
 "world":{"planet":"archipelago","seed":7,"query":{"weather":"0"},"params":{"bots.tagBeams":False}},
 "timeOfDay":tod(17.6,100),"duration":9.5,
 "camera":{"type":"track","subject":0,"safety":{"liquid":True,"ground":True,"clearance":1.5},"keys":[{"t":0,"position":[150,4,L+12],"aim":[0,0,0],"fov":30},{"t":9.5,"position":[156,5,L+14],"aim":[0,0,0],"fov":46}]},
 "bots":{"bots":3,"kinds":["jet","jet","jet"],"end":9.5,"cues":[
   {"t":0,"bot":[0,1,2],"place":[{"at":[-180,Y,L],"heading":-90,"speed":44},{"at":[-194,Y,L+14],"heading":-90,"speed":44},{"at":[-194,Y,L-14],"heading":-90,"speed":44}]},
   {"t":0,"bot":0,"do":"waypoints","speed":44,"altitude":30,"points":[[0,Y,L],[200,Y,L],[450,Y+6,L]]},
   {"t":0,"bot":[1,2],"do":"formation","leader":0,"shape":"vee","spacing":14}]}})
save('13-recurring.json',{"name":"w50-13-recurring",
 "about":"THE RECURRING SHOT (film every week, unchanged): archipelago seed 7, north beach. The player's buggy parked at (-30, 6) facing the sea; the camera orbits it at 16 m, 4 m up, from bearing 150 to 210 degrees over 12 s at local 16:00, clear weather, no bots. Shows terrain, water, sky and a vehicle. 9:16 crop centre: frame centre (the buggy).",
 "world":{"planet":"archipelago","seed":7,"vehicle":"buggy","query":{"weather":"0"},"params":{"bots.count":0}},
 "timeOfDay":tod(16.0,-30),"duration":12,"epoch":"2026-12-09T00:00:00Z","random":"w50-recurring",
 "camera":{"type":"orbit","center":[-30,6],"keys":[{"t":0,"radius":16,"height":4,"angle":150,"aim":[0,1.4,0],"fov":40,"ease":"inOut"},{"t":12,"radius":16,"height":4,"angle":210,"aim":[0,1.4,0],"fov":40}]},
 "bots":{"bots":0,"player":True,"end":0.5,"cues":[{"t":0,"bot":"player","place":{"at":[-30,6],"heading":180,"up":0.8}}]}})
save('01-cold-open.json',{"name":"w50-01-cold-open",
 "about":"Cold open: a jet climbs through layered clouds with the sun on them (5 December) into dawn light over the archipelago. 9:16 crop centre: frame centre (the jet, followed from behind).",
 "world":{"planet":"archipelago","seed":7,"params":{"bots.tagBeams":False}},
 "timeOfDay":6.9,"duration":10,
 "camera":{"type":"follow","subject":0,"frame":"heading","safety":False,"keys":[{"t":0,"offset":[4,-3,17],"aim":[0,3,-40],"fov":44},{"t":10,"offset":[2.5,-1,13],"aim":[0,2,-40],"fov":38}]},
 "bots":{"bots":1,"kinds":["jet"],"end":10,"cues":[
   {"t":0,"bot":0,"place":{"at":[-300,230,256],"heading":-90,"velocity":[50,12,0]}},
   {"t":0,"bot":0,"do":"waypoints","speed":50,"points":[[-50,320,256],[250,420,256],[550,520,256],[850,580,256]]}]}})
print('ok')
