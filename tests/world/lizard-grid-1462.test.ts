import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { contact } from '../../src/world/creatures/drylandFauna/lizards/board'
import { court, courtMaterials } from '../../src/world/creatures/drylandFauna/lizards/court'
import { gridStart, period, play, restStart, schedule } from '../../src/world/creatures/drylandFauna/lizards/games'

// First pond in each world. Use its local frame and hold daylight so
// that a night spent in the bunks cannot pass for two games.
it.each([[907400,2751638122],[558900,580289]])('leaves the swept pieces in place until pickup in Desert %i',(world,seed)=>{
  const site={x:0,y:0,z:0,dx:1,dz:0,seed,shore:true}
  const games=schedule(seed,site)
  const materials=courtMaterials(false)
  const arena=court(new T.Group(),site,()=>0,false,materials)
  const stones=arena.group.getObjectByName('Court pebbles') as T.InstancedMesh
  const twigs=arena.group.getObjectByName('Dry twigs') as T.InstancedMesh
  const weave=arena.group.getObjectByName('Plaited grass') as T.InstancedMesh
  const players=games.pack.map(()=>({root:new T.Group(),rig:{jaw:new T.Group()}}))
  const matrix=new T.Matrix4(), point=new T.Vector3()
  const last=Array.from({length:14},()=>new T.Vector3())
  const branch=twigs.geometry.getAttribute('position')
  const bed=weave.geometry.getAttribute('position')
  let peak=0, pickupGap=0, lifts=0, gamesSeen=0, sweeping=false
  try {
    // Include the walk up, the whole interval between games, and the
    // switch back to the sleeping geometry after the second sweep.
    const hz=30, start=period+gridStart-27
    for (let frame=0;frame<=(3*period+restStart+1-start)*hz;frame++) {
      const t=start+frame/hz, m=play(games,t)
      for (const [i,move] of m.moves.entries()) {
        const reach=.338*games.pack[i].coat.size, jaw=players[i].rig.jaw
        jaw.position.set(move.u+reach*Math.cos(move.heading),games.rock.deck+.09,move.v+reach*Math.sin(move.heading))
        jaw.rotation.y=-move.heading
      }
      arena.draw(m,players,false,[],t)
      if (m.sweep && !sweeping) gamesSeen++
      sweeping=!!m.sweep
      for (let i=0;i<9;i++) {
        const turn=m.game==='grid' && i===m.active && i<m.book.turns.length
        const held=turn && m.step>.14 && m.step<contact+.16
        const swept=m.sweep && i<m.book.turns.length
        if (turn && Math.abs(m.step-.2)<1e-5) {
          const grip=players[m.cast[i%2]].rig.jaw.position, pick=m.pickups![i]
          pickupGap=Math.max(pickupGap,Math.hypot(pick.u-grip.x,pick.v-grip.z))
          lifts++
        }
        // Watch both twig tips even when they share the hammock draw.
        // The four pale stones follow all other pebbles in the batch.
        for (let j=0;j<(i%2 ? 1 : 2);j++) {
          if (i%2) {
            stones.getMatrixAt(stones.count-(9-i)/2,matrix)
            point.setFromMatrixPosition(matrix)
          } else if (twigs.visible) {
            twigs.getMatrixAt(i+j,matrix)
            point.fromBufferAttribute(branch,0).applyMatrix4(matrix)
          } else {
            point.fromBufferAttribute(bed,bed.count-(10-i-j)*branch.count)
          }
          const previous=last[i%2 ? 10+(i-1)/2 : i+j]
          if (frame && !held && !swept) peak=Math.max(peak,previous.distanceTo(point))
          previous.copy(point)
        }
      }
    }
    console.info('Unattended pieces', {world,peak,pickupGap,lifts,gamesSeen})
    expect(gamesSeen).toBe(2)
    expect(lifts).toBe(games.books[0].turns.length+games.books[1].turns.length)
    expect(pickupGap).toBeLessThan(.01)
    expect(peak).toBeLessThanOrEqual(.01)
  } finally { arena.dispose(); materials.dispose() }
})
