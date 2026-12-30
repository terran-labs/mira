import { toWorld, type CavernPlacement } from './cavernShape'

// Shore coordinates in metres. +z looks out to sea. Both meshes use the
// same chords, including where the outside shelf breaks at the inlet.
export const club = {
  vault: 15.25, island: 6.55, bank: 12.1, crown: 3.42, step: 5.06,
  top: 1.38, middle: 1.08, skirt: .82, curb: 1.28, ledge: 1.04,
  road: 9.3, archZ: 8.05, gate: .39,
} as const
export const archHeight = (x: number) => 5.82 - .018*x*x
const pi = Math.PI
type XYZ = [number,number,number]
type Face = (a:XYZ,b:XYZ,c:XYZ,d:XYZ,k:number,layer:number) => void

/** A stepped plinth, two retaining walls and a voussoir arch. Interiors
 * buried under the slab have no faces. Keep the entrance open at both LODs. */
export function tidalStone(face: Face) {
  const { island,bank,crown,step,top,middle,skirt,curb,ledge,gate,archZ } = club
  function lathe(profile: XYZ[], n: number, gap = 0) {
    for (let i=0;i<n;i++) {
      const angle = (j:number) => gap+(2*pi-2*gap)*j/n
      const at = ([r,h]:XYZ, a:number): XYZ => [r*Math.sin(a),h,r*Math.cos(a)]
      const a=angle(i), b=angle(i+1)
      for (let j=1;j<profile.length;j++) {
        const p=profile[j-1], q=profile[j]
        face(at(p,a),at(p,b),at(q,b),at(q,a),i,q[2])
      }
    }
  }
  // Walk from the centre out, then from the lane up over the outer bank.
  lathe([[0,top,0],[crown-.07,top,1],[crown,top-.07,2],[crown,middle,3],
    [step-.08,middle,1],[step,middle-.08,2],[step,skirt,3],[island-.37,skirt,1],
    [island-.37,curb-.08,3],[island-.29,curb,2],[island-.08,curb,1],
    [island,curb-.08,2],[island,.41,3],[island-.06,.34,4],[island,-.9,3]],52)
  lathe([[bank,-.9,0],[bank,.34,3],[bank+.06,.41,4],[bank,curb-.08,3],
    [bank+.09,curb,2],[bank+.32,curb,1],[bank+.4,ledge,2],[16,ledge,1]],68,gate)
  for (const side of [-1,1]) {
    const end = (r:number,h:number):XYZ => [side*r*Math.sin(gate),h,r*Math.cos(gate)]
    const a=side>0 ? bank : 16, b=side>0 ? 16 : bank
    face(end(a,-1),end(b,-1),end(b,ledge),end(a,ledge),0,3)
  }
  for (let i=0;i<32;i++) {
    const x = (i-16)*.66, u = x+.66
    for (let k=0;k<4;k++) {
      const at = (a:number, j:number):XYZ => [a,archHeight(a)+(j%4>=2 ? .72 : 0),archZ+((j+1)%4<2 ? .48 : -.48)]
      face(at(x,k),at(u,k),at(u,k+1),at(x,k+1),i,k===3 ? 2 : 3)
    }
  }
}

/** Append to the rock collider so streaming, wrap and retirement stay
 * atomic with the vault. No independent physics bodies or lazy guards. */
export function tidalCollider(c: CavernPlacement, vertices: Float32Array, indices: Uint32Array) {
  const h=c.tidalHall!, o=toWorld(c,h.s,h.t,{x:0,z:0})
  const xyz:number[]=[], tri:number[]=[]
  tidalStone((a,b,d,e)=>{
    const k=(vertices.length+xyz.length)/3
    for (const [x,y,z] of [a,b,d,e]) {
      xyz.push(o.x-c.centreX-c.dirZ*x-c.dirX*z,h.sea+y,o.z-c.centreZ+c.dirX*x-c.dirZ*z)
    }
    if (a[0]!==b[0] || a[2]!==b[2] || a[1]!==b[1]) tri.push(k,k+2,k+1)
    tri.push(k,k+3,k+2)
  })
  const v=new Float32Array(vertices.length+xyz.length), i=new Uint32Array(indices.length+tri.length)
  v.set(vertices)
  v.set(xyz,vertices.length)
  i.set(indices)
  i.set(tri,indices.length)
  return {vertices:v,indices:i}
}
