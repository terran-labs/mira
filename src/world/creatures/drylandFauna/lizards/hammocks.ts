import * as T from 'three/webgpu'
import { rng, subSeed } from '../../../terrain/noise'
import { hornSides, type SlabPlan } from './slabPlan'

/** Four grass slings in one draw. Split grass takes the load between
 * the stone horns. Curved leaves overlap it and tuck under the braid. */
export function* hammockSteps(plan: SlabPlan, fine: boolean, mobile: boolean, heap?: T.InstancedMesh) {
  const p:number[]=[], c:number[]=[], weight:number[]=[], indices:number[]=[]
  const first:number[]=[], give:number[]=[]
  const grass = [0xcba049,0xbb8835,0xe2c466,0xa78d3b,0xd6ac54]
  const leaf = [0x8fa234,0x9dad4b,0xabb03a,0x839137]
  const tint = new T.Color()
  const {sin,cos,PI} = Math
  const blades=fine ? mobile ? 26 : 34 : 12
  const steps=fine ? mobile ? 6 : 7 : 4

  function stitch(u:number,h:number,v:number,drop:number,shade:number,pull=0) {
    p.push(u,h,v)
    weight.push(drop)
    give.push(pull)
    c.push(tint.r*shade,tint.g*shade,tint.b*shade)
  }
  function ribbon(n:number,colour:number,lay:(t:number,side:number)=>void) {
    tint.set(colour)
    for (let i=0;i<=n;i++) {
      const k=p.length/3
      lay(i/n,-1)
      lay(i/n,1)
      if (i) indices.push(k-2,k-1,k,k-1,k+1,k)
    }
  }

  for (const [id,bed] of plan.beds.entries()) {
    first.push(weight.length)
    const {u,h,v,sag} = bed
    const side = Math.sign(v)
    const pick=rng(subSeed(plan.seed,id+1470))
    const reed=Math.floor(pick()*grass.length)
    const patch=Math.floor(pick()*blades)
    // q across the sling, s along it. The edge cords rise into the
    // knots. A sleeper loads the centre, leaving both lashings still.
    function basket(s:number,q:number,lift:number,shade:number,overhang=0) {
      const rise=s*s*(.22+.78*s*s), load=1-rise
      const width=.028+.194*Math.pow(Math.max(0,1-s*s),.77)
      const rim=q**4*(.046+.005*sin(9*s+id))
      const skew=.005*load*sin(4*s+id)
      const y=h+.205*rise+load*(rim+.003*sin(11*s+q*3+id))
      // Gather the ends at the inside face of the band. The anchors
      // are measured at the centre of the knob, 7 cm farther out.
      const gather=Math.max(0,(Math.abs(s)-.75)*4)
      const end=.68*s-Math.sign(s)*.070*gather*gather
      stitch(u+q*width+skew+overhang,y+lift,v+side*end,sag*load,shade)
    }
    // Three wide strips beneath the leaves close the narrow gaps.
    for (const q of [-2/3,0,2/3]) ribbon(fine ? 15 : 8,grass[reed],(t,b)=>{
      basket(t*2-1,q+b/3,-.007,.78+.04*b)
    })
    for (let j=0;j<blades;j++) {
      const fresh=j===patch || j===patch+1
      tint.set(fresh ? 0xe8cd80 : grass[(j*3+reed+2)%grass.length])
      const from=j%2 ? -1 : 1
      const lean=.19*sin(4.6*j+id)
      for(let i=0;i<=steps;i++) {
        const t=i/steps, arc=sin(PI*t)
        const span=(.58+.07*sin(j*8+id))*(.76+.24*arc)*Math.min(1,3.3*(1-t))
        const mid=j+.5+arc*(lean+.12*sin(5*t+j))
        // The soft fold runs all the way to a pale pointed tip.
        const k=p.length/3
        for (const edge of [-1,0,1]) {
          const s=Math.max(-1,Math.min(1,(mid+span*edge)*2/blades-1))
          const q=from*(2*t-1+.060*t*t-.028*edge*edge*t)
          const lift=.003*arc+.006*(1-edge*edge)*arc+.004*edge*(1-t*t)+.004*t*t
          basket(s,q,lift,.91+.08*edge+.16*t*t+.055*edge*edge)
        }
        if (i) for(const l of [k,k+1]) indices.push(l-3,l-2,l,l-2,l+1,l)
      }
    }
    for (const sign of [-1,1]) {
      // Split grass is doubled back to bind both long edges.
      for (const turn of [0,PI]) ribbon(fine ? mobile ? 24 : 32 : 10,turn ? 0x966228 : 0xedc260,(t,b)=>{
        const a=t*14*PI+turn+id
        basket(2*t-1,sign*(1+.062*b+.033*cos(a)),.008*sin(a),.96+.16*b)
      })
      const z=v+side*sign*.68
      const around=hornSides(fine,mobile)
      for(const turn of [-1,1]) {
        // Register the seams of both turns with the vertices in the
        // groove. A coarse helix cuts through the stone between them.
        ribbon(around,turn<0 ? 0xb88b3b : 0xe2bd71,(t,b)=>{
          const a=2*PI*t, r=turn<0 ? .0745 : .075
          stitch(u+r*cos(a),h+.201+turn*.012+.013*b+.002*sin(a+id),z+r*sin(a),0,.97+.11*b)
        })
        // Bring each side of the sling up round its half of the horn.
        ribbon(fine ? mobile ? 7 : 9 : 5,0xd7b257,(t,b)=>{
          const a=turn*(.24+1.32*t)+.086*b
          const r=.0745+.008*sin(PI*t)
          stitch(u+r*sin(a),h+.183+.042*t+.004*b,z-side*sign*r*cos(a),0,.94+.12*b)
        })
      }
    }
    // Bind each climbing cord through the lip and bury its loose end.
    const {strand,count,heading,pitch}=bed.cord
    const du=cos(heading),dv=sin(heading)
    for (const hand of [-1,1]) {
      const start=p.length/3, around=fine ? 6 : 4
      function turn(t:number,r:number,shade:number,dy=0) {
        const a=strand(hand,t), j=p.length/3
        for(let k=0;k<around;k++) {
          const b=2*PI*k/around+PI/2
          const x=-sin(pitch)*r*sin(b),z=r*cos(b)
          stitch(a.u+du*x-dv*z,a.h+dy+r*sin(b)*cos(pitch),a.v+dv*x+du*z,
            a.drop,shade*(.94+.12*sin(b)),hand*a.give)
          if(j>start) {
            const l=j+k,m=j+(k+1)%around
            indices.push(l-around,m-around,l,l,m-around,m)
          }
        }
      }
      tint.set(grass[(id+hand+2)%grass.length])
      // The bottom turn disappears into the sand beneath the stopper.
      turn(0,.007,.64,-.024)
      for(let j=0;j<=count;j++) {
        const r=j===0 ? .020 : j===count ? .016 : .0125
        if(j) turn((j-.115)/count,.0058,.84)
        if(fine && !mobile) turn((j-.052)/count,r*.89,.86)
        turn(j/count,r,1.27)
        if(fine) turn((j+.046)/count,r*.92,.88)
        if(j<count) turn((j+.115)/count,.0058,.95)
      }
      const a=strand(hand,1)
      ribbon(fine ? mobile ? 15 : 18 : 9,0xe2bd71,(t,b)=>{
        const angle=4*PI*t
        const x=.021*cos(angle),z=.036*(t-.5)+.006*b
        stitch(a.u+du*x-dv*z,a.h+.017*sin(angle)+.002*b,a.v+dv*x+du*z,a.drop,.87+.16*b)
      })
    }
    // The mender tucks a leaf in at the same place on each sling.
    // Older repairs follow other strands, which vary with the home.
    const mend=.34
    const patches=[mend,-.62+.42*pick(),pick()>.5 ? .57 : -.08]
    for (const [j,start] of patches.entries()) {
      const angle=(pick()<.5 ? -1 : 1)*(.11+.17*pick())
      const breadth=.11+.085*pick(), tip=.025+.028*pick()
      const colour=leaf[Math.floor(pick()*leaf.length)]
      if (!fine && j) continue
      ribbon(fine?10:5,colour,(t,b)=>{
        const width=.015+breadth*sin(PI*t)
        const q=.53+.53*t+b*width
        const s=start+(t-.5)*angle-b*width*.17*Math.sign(angle)
        basket(s,q,.014+.018*sin(PI*t)+tip*t*t,1.06-.17*b)
      })
    }
    // Loose grass curls back under the front binding. Split one
    // strand at its bend and taper both fibres towards the tips.
    if (fine) {
      const ends=[-.62+.29*pick(),.32+.33*pick()]
      if (pick()>.5) ends.push(-.17+.33*pick())
      for (const [i,s] of ends.entries()) {
        const drop=.048+.047*pick(), bend=(pick()-.5)*.22
        const fibre=(t:number,b:number,split:number)=>{
          const drift=bend*t*t+.021*sin(PI*t)+split*.023*Math.max(0,t-.52)
          const lift=.006-drop*(1-cos(PI*t))*.5
          const run=.039*sin(PI*t)+.008*t
          basket(s+drift+b*(.01-.008*t),1,lift,.97-.18*t,run)
        }
        ribbon(10,grass[(reed+i)%grass.length],(t,b)=>fibre(t,b,0))
        if (!i) ribbon(5,grass[2],(t,b)=>fibre(.5+.43*t,b*.48,1))
      }
    }
    yield
  }
  first.push(weight.length)
  // At rest, draw the picked twigs with the grass. During a game the
  // same twigs move independently and this last range stays hidden.
  const fabric=indices.length
  if (heap) {
    const shape=heap.geometry, faces=shape.index!
    const verts=shape.getAttribute('position'), colours=shape.getAttribute('color')
    const matrix=new T.Matrix4(), vertex=new T.Vector3()
    for (let i=0;i<heap.count;i++) {
      heap.getMatrixAt(i,matrix)
      heap.getColorAt(i,tint)
      const base=p.length/3
      for (let j=0;j<verts.count;j++) {
        vertex.fromBufferAttribute(verts,j).applyMatrix4(matrix)
        p.push(vertex.x,vertex.y,vertex.z)
        c.push(tint.r*colours.getX(j),tint.g*colours.getY(j),tint.b*colours.getZ(j))
      }
      for (let j=0;j<faces.count;j++) indices.push(base+faces.getX(j))
    }
    yield
  }
  const geometry = new T.BufferGeometry()
  const positions = new T.Float32BufferAttribute(p,3).setUsage(T.StreamDrawUsage)
  geometry.setAttribute('position',positions)
  geometry.setAttribute('color',new T.Float32BufferAttribute(c,3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const last = [0,0,0,0], left=[0,0,0,0], right=[0,0,0,0]
  function settle(load?: readonly number[], moves?:readonly {grips?:{leftPull:number;rightPull:number}}[]) {
    let changed=false
    for (let i=0;i<4;i++) {
      const w=load?.[i] ?? 0
      const {leftPull=0,rightPull=0}=moves?.[i].grips??{}
      if (w===last[i] && leftPull===left[i] && rightPull===right[i]) continue
      last[i]=w
      left[i]=leftPull
      right[i]=rightPull
      for (let j=first[i];j<first[i+1];j++) {
        const shift=give[j]<0 ? -give[j]*leftPull : give[j]*rightPull
        positions.setY(j,p[j*3+1]-weight[j]*w-shift)
      }
      changed=true
    }
    if(changed) positions.needsUpdate=true
  }
  function showHeap(visible:boolean) { geometry.setDrawRange(0,visible ? geometry.index!.count : fabric) }
  return {geometry,settle,showHeap}
}
