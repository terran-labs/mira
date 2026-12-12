import json
SIZE=2048
def tod(local, x): return round((local - 24*x/SIZE) % 24, 2)
D='/private/tmp/mira-535-scenes/tools/scenes/cinema/w50/'
base={"resolution":"3840x2160","fps":30,"preroll":1,"quality":5,"motionBlur":False}
def save(n,s): json.dump({**base,**s},open(D+n,'w'),indent=2)
save('02-kelp.json',{"name":"w50-02-kelp",
 "about":"The hovercraft as a submarine (5 December) dives into the kelp forest (2 December), which parts round its hull and sways back in its wake (8 December). 9:16 crop centre: frame centre (the hovercraft, followed from behind).",
 "world":{"planet":"archipelago","seed":7,"vehicle":"hovercraft","query":{"weather":"0"},"params":{"bots.count":0,"hover.subMode":True}},
 "timeOfDay":tod(16,-170),"duration":10,
 "input":[{"at":0.1,"code":"KeyW","down":True},{"at":0.3,"code":"Space","down":True},{"at":0.4,"code":"Space","down":False},{"at":0.6,"code":"KeyQ","down":True},{"at":2.6,"code":"KeyQ","down":False}],
 "camera":{"type":"follow","subject":"player","frame":"heading","safety":{"ground":True,"liquid":False,"clearance":0.6},"keys":[{"t":0,"offset":[2.5,1.5,9],"aim":[0,0,-8],"fov":46},{"t":10,"offset":[3,0.6,8],"aim":[0,-0.5,-8],"fov":44}]},
 "bots":{"bots":0,"player":True,"end":0.5,"cues":[{"t":0,"bot":"player","place":{"at":[-170,0.4,118],"heading":0,"speed":5}}]}})
save('03-surface.json',{"name":"w50-03-surface",
 "about":"Through the surface: a crane up from the kelp bed (2 December) through the water's surface (half-submerged views split cleanly at the waterline, 9 December) to open sky over the island. Liquid safety off. 9:16 crop centre: frame centre.",
 "world":{"planet":"archipelago","seed":7,"query":{"weather":"0"},"params":{"bots.count":0}},
 "timeOfDay":tod(16.5,-160),"duration":10,
 "camera":{"type":"free","safety":{"ground":True,"liquid":False,"clearance":0.8},"keys":[
   {"t":0,"position":[-160,-8,66],"target":[-160,-6,20],"fov":46},
   {"t":4,"position":[-160,-1.2,72],"target":[-160,1.5,20],"ease":"inOut"},
   {"t":6,"position":[-160,1.6,77],"target":[-150,4,10]},
   {"t":10,"position":[-160,20,96],"target":[-70,50,-400],"fov":44}]}})
J=240
save('12-showpiece.json',{"name":"w50-12-showpiece",
 "about":"Showpiece, one unbroken move: from the kelp bed (2 December) up through the surface, over the island's green hills to the crater lake between its peaks, and up into the sky as a vee of jets passes over. 9:16 crop centre: frame centre throughout.",
 "world":{"planet":"archipelago","seed":7,"query":{"weather":"0"},"params":{"bots.tagBeams":False}},
 "timeOfDay":tod(16.6,-60),"duration":35,
 "camera":{"type":"free","safety":{"ground":True,"liquid":False,"clearance":1.5},"keys":[
   {"t":0,"position":[-170,-8,70],"target":[-170,-9,30],"fov":46},
   {"t":5,"position":[-165,-3,66],"target":[-160,0,20]},
   {"t":8,"position":[-160,1.8,60],"target":[-140,8,0]},
   {"t":13,"position":[-140,22,20],"target":[-80,40,-200]},
   {"t":19,"position":[-90,72,-150],"target":[0,90,-400]},
   {"t":25,"position":[-20,112,-300],"target":[10,84,-450]},
   {"t":30,"position":[20,165,-360],"target":[40,210,-480]},
   {"t":35,"position":[40,205,-400],"target":[60,235,-560],"fov":44}]},
 "bots":{"bots":3,"kinds":["jet","jet","jet"],"end":35,"cues":[
   {"t":16,"bot":[0,1,2],"place":[{"at":[600,J,-500],"heading":90,"speed":40},{"at":[614,J,-486],"heading":90,"speed":40},{"at":[614,J,-514],"heading":90,"speed":40}]},
   {"t":16,"bot":0,"do":"waypoints","speed":40,"altitude":40,"points":[[300,J,-500],[0,J,-500],[-300,J,-500],[-600,J,-500]]},
   {"t":16,"bot":[1,2],"do":"formation","leader":0,"shape":"vee","spacing":14}]}})
print('ok')
