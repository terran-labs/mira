import json, sys
SIZE=2048
LOCAL=float(sys.argv[1]) if len(sys.argv)>1 else 16.8
def tod(local, x): return round((local - 24*x/SIZE) % 24, 3)
CAM0=(-462,-486,46); CAM1=(-487,-541,16); RING=(-509,-603)
scene={
 "name":"recurring-ring-crane",
 "about":"THE RECURRING SHOT. Filmed unchanged every week (README.md here). Alpine seed 7: a slow eased crane down and toward the ring-gate monument at golden hour while one bot buggy drives the paved road through the ring toward the sea.",
 "world":{"planet":"alpine","seed":7,"query":{"weather":"0"},"params":{"bots.tagBeams":False,"bots.freeSpirit":0}},
 "timeOfDay":tod(LOCAL,CAM0[0]),"dayLength":0,"epoch":"2026-12-09T00:00:00Z","random":"recurring-ring-crane",
 "resolution":"3840x2160","fps":60,"duration":10,"preroll":1,"quality":5,"motionBlur":{"subframes":16,"shutter":180},
 "camera":{"type":"free","safety":{"ground":True,"liquid":True,"clearance":1.0},"keys":[
   {"t":0,"position":{"x":CAM0[0],"z":CAM0[1],"up":CAM0[2]},"target":[RING[0],7,RING[1]],"fov":40,"ease":"inOut"},
   {"t":10,"position":{"x":CAM1[0],"z":CAM1[1],"up":CAM1[2]},"target":[RING[0]-3,6,RING[1]-6],"fov":36}]},
 "bots":{"bots":1,"kinds":["buggy"],"end":10,"cues":[
   {"t":0,"bot":0,"place":{"at":[-452,-530],"face":[-463,-543],"speed":12}},
   {"t":0,"bot":0,"do":"waypoints","speed":12,"points":[[-463,-543],[-473,-556],[-488,-575],[-502,-594],[-509,-603],[-517,-617],[-523,-627]]}]}}
json.dump(scene,open('/private/tmp/mira-535-scenes/tools/scenes/cinema/recurring/ring-crane.json','w'),indent=2)
print('timeOfDay', scene['timeOfDay'])
