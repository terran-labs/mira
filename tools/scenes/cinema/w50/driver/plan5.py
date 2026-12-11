import json
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 2)
poses=[]
for h in (15.0,18.6,21.5):
  poses.append({"name":f"shelf-{h}","params":{"sun.timeOfDay":tod(h,-60)},"position":[-60,-6,78],"target":[-60,-10,40],"fov":50,"safety":False,"steps":40})
  poses.append({"name":f"up-{h}","params":{"sun.timeOfDay":tod(h,-60)},"position":[-60,-9,70],"target":[-60,4,40],"fov":50,"safety":False,"steps":20})
poses.append({"name":"surface-split","params":{"sun.timeOfDay":tod(17.0,-60)},"position":[-60,0.05,80],"target":[-60,2,30],"fov":50,"safety":False,"steps":20})
plan=[{"world":{"planet":"archipelago","seed":7,"query":{"weather":"0"}},"info":False,"poses":poses},
      {"world":{"planet":"alpine","seed":7,"query":{"aurora":"1","comet":"1","weather":"0"}},"info":False,"params":{"sky.auroraActivity":1,"weather.auroraFrequency":1,"weather.cometFrequency":1},"timeOfDay":tod(21.3,-420),
       "poses":[{"name":"night-clear","position":[-442,19.6,-517],"target":[-398,34,-592],"fov":44,"steps":60}]}]
json.dump(plan,open('/tmp/mira-535-driver/plan5.json','w'))
