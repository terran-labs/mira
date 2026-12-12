import json, math, sys
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 3)
S=(947.8,226.6); d=(0.383,0.924); r=(-0.924,0.383)
def P(a, s=0.0): return [round(S[0]+d[0]*a+r[0]*s,1), round(S[1]+d[1]*a+r[1]*s,1)]
def C(a, s, up): x,z=P(a,s); return {"x":x,"z":z,"up":up}
A=[float(v) for v in sys.argv[1:4]] if len(sys.argv)>3 else [958.3,30.5,251.9]
R=12.5; PACE=float(__import__("os").environ.get("PACE","13.3")); side=float(__import__("os").environ.get("SIDE","1.3"))
def orbit(theta, dy):
    t=math.radians(theta); vx=math.cos(t)*(-d[0])+math.sin(t)*r[0]; vz=math.cos(t)*(-d[1])+math.sin(t)*r[1]
    return [round(A[0]+vx*R,2), round(A[1]+dy,2), round(A[2]+vz*R,2)]
H0,H1=6.26,6.41
keys=[{"t":0,"position":C(-82,-9,5),"aim":[0,1,0],"fov":40,"ease":"in"},
      {"t":4.5,"position":C(-26,-11,10),"aim":[0,1,0]},
      {"t":6.0,"position":orbit(-20,3)}]
n=6
for i in range(n+1):
    keys.append({"t":round(H0+(H1-H0)*i/n,4),"position":orbit(-20+150*i/n,2-1*i/n),"aim":[0,0.5,0],"fov":38})
keys+= [{"t":6.9,"position":C(38,12,8)},{"t":7.9,"position":C(48,9,1.6),"aim":[0,0.6,0]},{"t":9.4,"position":C(54,8,1.6),"aim":[0,0.6,0],"fov":40}]
scene={"name":"w50-17c-ramp-jump-player",
 "about":"Bots that jump launch ramps in pairs and land on the marked strip (3 and 4 December), in bullet time: the pair takes the archipelago launch ramp at the bots' own landing pace; at the apex time slows to 0.05 while the camera circles 150 degrees round them, then releases for the landing on the strip. 9:16 crop centre: on the pair.",
 "world":{"planet":"archipelago","seed":7,"vehicle":"buggy","query":{"weather":"0"},"params":{"bots.tagBeams":False,"bots.freeSpirit":0}},
 "timeOfDay":tod(17.0,960),"resolution":"3840x2160","fps":30,"duration":12.7,"preroll":1,"quality":5,"motionBlur":False,
 "timeScale":[{"at":0,"scale":1},{"at":6.0,"scale":1},{"at":6.5,"scale":0.05},{"at":9.5,"scale":0.05},{"at":10.0,"scale":1}],
 "camera":{"type":"track","subject":0,"keys":keys},
 "input":[{"at":0.0,"code":"KeyW","down":True},{"at":float(__import__("os").environ.get("WUP","12.5")),"code":"KeyW","down":False}],
 "bots":{"bots":1,"player":True,"kinds":["buggy"],"end":9.6,"cues":[
   {"t":0,"bot":[0],"place":[{"at":P(-62,-side),"face":P(0,-side),"speed":PACE}]},
   {"t":0,"bot":"player","place":{"at":P(-68+float(__import__("os").environ.get("PSHIFT","0")),side),"face":P(0,side),"speed":PACE}},
   {"t":0,"bot":0,"do":"waypoints","speed":PACE,"points":[P(-30,-side),P(0,-side),P(10,-side),P(42,-side),P(70,-side)]},
   {"t":5.2,"bot":0,"do":"waypoints","speed":40,"points":[P(150,-side),P(220,-side)]}]}}
json.dump(scene,open('/private/tmp/mira-535-scenes/tools/scenes/cinema/w50/17c-ramp-jump-player.json','w'),indent=2)
print('apex',A)
