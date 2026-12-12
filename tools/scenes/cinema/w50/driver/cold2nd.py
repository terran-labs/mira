"""Cold open 18b second take: start on the break-out (jet placed at its traced 2 s position), glide
camera lower-aimed, closer, turned a few degrees off the tether. Usage: cold2nd.py [trace.log]"""
import json, subprocess, sys
D='/tmp/mira-535-driver'
c=json.load(open(f'{D}/cold-cfg-sunrise.json'))
c['start']=[640,356.2,719.2]; c['speed']=62; c['trace']=sys.argv[1] if len(sys.argv)>1 else None
json.dump(c,open(f'{D}/cold-cfg-sunrise2.json','w'),indent=1)
subprocess.run(['python3',f'{D}/mk_cold2.py',f'{D}/cold-cfg-sunrise2.json'],check=True)
p=c['out']; s=json.load(open(p)); s['name']='w50-18b-cold-open-sunrise'
k=s['camera']['keys']
k[0].update(offset=[-10.5,0.5,4.5], aim=[14,1.2,-4.0])
k[1].update(offset=[-8.5,1.0,5.5], aim=[14,1.0,-5.5])
k[2].update(offset=[-6.0,2.0,10.0], aim=[6,0.5,-9])
json.dump(s,open(p,'w'),indent=2)
print('keys', [(round(x['t'],2), x['offset'], x['aim']) for x in k])
