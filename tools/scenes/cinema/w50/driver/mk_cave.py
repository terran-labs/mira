import json, math
M=(299,74.4,-881); D=(-0.92,-0.391); L=58; BEND=-9
def ss(a,b,x):
    u=max(0,min(1,(x-a)/(b-a))); return u*u*(3-2*u)
def W(s, dt=0, up=0.0):
    t=BEND*ss(L*0.2,L*0.9,s)+dt
    x=M[0]+s*D[0]-t*D[1]; z=M[2]+s*D[1]+t*D[0]
    floor=M[1]-0.02*max(0,min(s,L*0.7))
    return [round(x,2),round(floor+up,2),round(z,2)]
def P(s,dt=0): p=W(s,dt); return [p[0],p[2]]
scene={
 "name":"w50-05-cave",
 "about":"Drivable hillside caves (5 December): a buggy drives out of a cavern toward the daylight at its mouth; the camera follows it down the tunnel, stops inside the mouth and lets it go. 9:16 crop centre: frame centre.",
 "world":{"planet":"volcanic","seed":7,"params":{"bots.tagBeams":False}},
 "timeOfDay":12.5,
 "resolution":"3840x2160","fps":30,"duration":7.5,"preroll":1,"quality":5,"motionBlur":False,
 "camera":{"type":"track","subject":0,"safety":{"ground":True,"liquid":True,"clearance":0.5},
   "keys":[{"t":0,"position":W(56,0,1.9),"aim":[0,0.7,0],"fov":44},
           {"t":3,"position":W(38,0,1.9)},
           {"t":5.5,"position":W(20,0,1.8),"ease":"out"},
           {"t":7.5,"position":W(18,0,1.8),"aim":[0,1.0,0],"fov":40}]},
 "bots":{"bots":1,"kinds":["buggy"],"end":7.5,"cues":[
   {"t":0,"bot":0,"place":{"at":P(47),"face":P(30),"speed":3}},
   {"t":0,"bot":0,"do":"waypoints","speed":8,"points":[P(36),P(22),P(10),P(0),P(-14),P(-24)]}]}
}
json.dump(scene,open('/private/tmp/mira-535-scenes/tools/scenes/cinema/w50/05-cave.json','w'),indent=2)
print(scene['camera']['keys'][0]['position'], scene['bots']['cues'][0]['place'])
