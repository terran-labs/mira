import { Mesh, SkinnedMesh, Sphere, Vector3, type Group } from 'three/webgpu'
import type { Game } from '../../core/Game'
import { curveFactor, curveOffset } from '../curve'
import { COURT_REACH, type ChimeSite } from './sites'

const court = new Sphere(), bend = new Vector3()

/** Test the whole court against the camera of this pass, including the sun.
 * The detached skins already have world-space bones. Use the seat or drum's
 * placement, which follows the wrapping world and any lift of the ground. */
export function bindCourtView(game: Game, site: ChimeSite, group: Group, at: Pick<ChimeSite, 'x' | 'y' | 'z'>) {
  const offset = new Vector3(site.x - at.x, site.y + 1.5 - at.y, site.z - at.z)
  const intersects: Mesh['intersectsFrustum'] = frustum => {
    if (game.worldInView === false || game.isApplyingQuality) return true
    const centre = court.center.copy(group.position).add(offset)
    curveOffset(centre.x, centre.y, centre.z, bend)
    // The 20 m court covers the caller's 11.3 m seat and 3.3 m walk, the
    // raised crests, jumping ash and vault. Allow for spread above the sphere.
    court.radius = COURT_REACH * (1 + Math.max(0, centre.y + COURT_REACH) * curveFactor())
    centre.add(bend)
    return frustum.intersectsSphere(court)
  }
  for (const mesh of group.children) {
    if (!(mesh instanceof Mesh)) continue
    // The batch's separate warm-up skins must draw from any direction.
    if (mesh instanceof SkinnedMesh && mesh.userData.articulatedFauna === undefined) continue
    mesh.intersectsFrustum = intersects
    mesh.userData.curvedBounds = true
    mesh.frustumCulled = true
  }
}
