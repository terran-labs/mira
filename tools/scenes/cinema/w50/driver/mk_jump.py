import json, math, sys
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 3)
S=(947.8,226.6); d=(0.383,0.924); r=(-0.924,0.383)
def P(a, s=0.0): return [round(S[0]+d[0]*a+r[0]*s,1), round(S[1]+d[1]*a+r[1]*s,1)]
def C(a, s, up): x,z=P(a,s); return {"x":x,"z":z,"up":up}
PACE=float(sys.argv[1]) if len(sys.argv)>1 else 13.3
side=1.3
scene={"name":"w50-17-ramp-jump",
 "about":"Bots that jump launch ramps in pairs and land on the marked strip (3 and 4 December): two buggies take the archipelago launch ramp side by side at the bots' own landing pace, leave the lip on one arc and land on the strip, seen by a camera dollying alongside. 9:16 crop centre: on the pair.",
 "world":{"planet":"archipelago","seed":7,"query":{"weather":"0"},"params":{"bots.tagBeams":False,"bots.freeSpirit":0}},
 "timeOfDay":tod(17.0,P(10,24)[0]),"resolution":"3840x2160","fps":30,"duration":9.5,"preroll":1,"quality":5,"motionBlur":False,
 "camera":{"type":"track","subject":0,"keys":[
   {"t":0,"position":C(-82,-9,5),"aim":[0,1,0],"fov":40,"ease":"in"},
   {"t":4.5,"position":C(-24,-11,9),"aim":[0,1,0]},
   {"t":6.4,"position":C(38,12,8)},
   {"t":7.6,"position":C(48,9,1.6),"aim":[0,0.6,0]},
   {"t":9.5,"position":C(54,8,1.6),"aim":[0,0.6,0],"fov":40}]},
 "bots":{"bots":2,"kinds":["buggy","buggy"],"end":9.5,"cues":[
   {"t":0,"bot":[0,1],"place":[{"at":P(-62,-side),"face":P(0,-side),"speed":PACE},{"at":P(-64,side),"face":P(0,side),"speed":PACE}]},
   {"t":0,"bot":0,"do":"waypoints","speed":PACE,"points":[P(-30,-side),P(0,-side),P(10,-side),P(42,-side),P(70,-side)]},
   {"t":5.2,"bot":0,"do":"waypoints","speed":40,"points":[P(42,-side),P(80,-side)]},
   {"t":5.2,"bot":1,"do":"waypoints","speed":40,"points":[P(42,side),P(80,side)]},
   {"t":0,"bot":1,"do":"waypoints","speed":PACE,"points":[P(-30,side),P(0,side),P(10,side),P(42,side),P(70,side)]}]}}
json.dump(scene,open('/private/tmp/mira-535-scenes/tools/scenes/cinema/w50/17-ramp-jump.json','w'),indent=2)
print('ok', scene['timeOfDay'])
