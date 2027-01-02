import { Group, Vector3 as V } from 'three/webgpu'
import { joint, sides } from '../worldFauna/sculpt'
import { strand } from '../worldFauna/skin'
import { leg } from '../drylandFauna/models/skeleton'

export function newtRig() {
  const root = new Group()
  const chest = joint(root, 'chest', .156, .058)
  const head = joint(chest, 'skull', .034, .006)
  const back = [chest]
  const stations = [.156,.106,.032,-.04,-.101,-.153,-.21,-.269,-.321,-.371,-.413]
  const links = [{ bone: chest, at: new V(.19), way: new V(-1), soft: .041 }]
  for (let i=1; i<stations.length; i++) {
    const x = stations[i]
    const bone = joint(back[i-1], i === 4 ? 'pelvis' : 'spine '+i, x-stations[i-1])
    back.push(bone)
    links.push({bone, at:new V(x), way:new V(-1), soft:i<5 ? .056 : .043})
  }
  const hide = strand(root, head, links)
  const legs = sides.flatMap(s => [
    leg(root,chest,true,s,new V(0,-.006,s*.029),new V(.17,0,s*.095),.049,.049,.009),
    leg(root,back[4],false,s,new V(0,-.008,s*.027),new V(-.123,0,s*.102),.055,.055,.009),
  ])
  const gills = sides.flatMap(s => [0,1,2].map(i => {
    const at = new V(.199-i*.004,.082-i*.009,s*(.041+i*.002))
    const end = new V([.132,.092,.104][i],[.166,.131,.083][i],s*[.082,.118,.14][i])
    const bone = joint(head,'gill '+s+' '+i,at.x-.19,at.y-.064,at.z)
    const hold = strand(root, head, [{bone, at, way:end.clone().sub(at), soft:.026}])
    return {s,i,at,end,bone,hold}
  }))
  const bones = [...hide.bones,...legs.flatMap(l=>[l.arm,l.shin,l.paw]),...gills.map(g=>g.bone)]
  return {root,head,chest,back,hide,legs,gills,bones}
}
export type NewtRig = ReturnType<typeof newtRig>
