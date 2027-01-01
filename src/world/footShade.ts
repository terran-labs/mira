import { MeshBasicNodeMaterial } from 'three/webgpu'
import { uniform, vec3 } from 'three/tsl'
import { applyCurve } from './curve'
import { skyAccessLight } from './terrain/caves/skyAccessNodes'

// Painted shade left at daylight brightness would glow on dark rock.
export const shadeKeeps = () => 1 - .95 * Math.max(0, Math.min(1, skyAccessLight.night || 0))

/** The same curved, fogged vertex colors for footprints and tyres. */
export function footShade(mobile: boolean): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    name: 'Foot shade', vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
  })
  if (mobile) material.userData.leanFog = 'fx'
  applyCurve(material)
  material.colorNode = vec3(uniform(shadeKeeps()).onFrameUpdate(shadeKeeps))
  return material
}
