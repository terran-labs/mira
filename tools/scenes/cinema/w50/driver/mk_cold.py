import json, sys
D='/private/tmp/mira-535-scenes/tools/scenes/cinema/w50/'
ROLL=(10.0,11.2); PULL=(11.2,12.3); PITCHKEY=sys.argv[1] if len(sys.argv)>1 else 'KeyS'; ROLLKEY='KeyD'
scene={"name":"w50-18-cold-open-flight",
 "about":"Cold open : the player's jet glides between cloud layers at dawn, opens the throttle, rolls inverted and pulls through a split-S into a dive toward the planet. Flown by keyed inputs, real physics.",
 "world":{"planet":"archipelago","seed":7,"vehicle":"jet","params":{"bots.count":0}},
 "timeOfDay":7.2,"resolution":"3840x2160","fps":30,"duration":15,"preroll":1,"quality":5,"motionBlur":False,
 "input":[{"at":0.05,"code":"Space","down":True},{"at":0.15,"code":"Space","down":False},
          {"at":6.0,"code":"KeyE","down":True},
          {"at":ROLL[0],"code":ROLLKEY,"down":True},{"at":ROLL[1],"code":ROLLKEY,"down":False},
          {"at":PULL[0],"code":PITCHKEY,"down":True},{"at":PULL[1],"code":PITCHKEY,"down":False}],
 "camera":{"type":"follow","subject":"player","frame":"world","safety":False,"keys":[
   {"t":0,"offset":[-16,3,7],"aim":[14,0,0],"fov":40,"ease":"inOut"},
   {"t":6,"offset":[-14,2.5,6],"aim":[14,0,0],"fov":40},
   {"t":9.8,"offset":[-21,3,5],"aim":[10,0,0],"roll":0,"fov":40},
   {"t":11.0,"offset":[-14,6,10],"aim":[6,0,0],"roll":-25,"fov":42},
   {"t":12.3,"offset":[-2,14,6],"aim":[-4,-12,0],"roll":-35,"fov":44},
   {"t":15,"offset":[7,12,-1],"aim":[-10,-17,0],"roll":0,"fov":46}]},
 "bots":{"bots":0,"player":True,"end":0.5,"cues":[{"t":0,"bot":"player","place":{"at":[-430,382,-450],"heading":-90,"speed":70}}]}}
json.dump(scene,open(D+'18-cold-open-flight.json','w'),indent=2); print('ok')
