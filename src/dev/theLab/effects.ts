import { Scene } from 'three/webgpu'
import { Emitters } from '../../fx/Emitters'
import type { VentOptions } from '../../fx/Emitters'
import { fireStyle, flameBody, flameHeight, flameTurbulence, particleBudget, windX, windZ } from '../../fx/params'
import { waterSplashLook } from '../../world/water/spray'
import type { Exhibit } from './types'

const ventControls = [fireStyle.def.id, particleBudget.def.id, windX.def.id, windZ.def.id]

function vent(label: string, options: VentOptions, parameters = ventControls): Exhibit {
  return {
    id: `vent-${options.kind}`,
    label,
    category: 'FX',
    parameters,
    build() {
      const object = new Scene()
      const emitters = new Emitters(object)
      emitters.addVent({ x: 0, y: -options.height * 0.4, z: 0 }, options)
      emitters.update(0)
      return {
        object,
        radius: Math.max(options.height * 0.75, options.radius * 3),
        update: dt => emitters.update(dt),
        dispose: () => emitters.dispose(),
      }
    },
  }
}

export const exhibits: Exhibit[] = [
  vent('Vent flame', { kind: 'flame', radius: 2.2, height: 10, intensity: 1 }, [
    ...ventControls, flameHeight.def.id, flameTurbulence.def.id, flameBody.def.id,
  ]),
  vent('Vent embers', { kind: 'embers', radius: 1, height: 10, intensity: 1 }, [
    ...ventControls, flameHeight.def.id,
  ]),
  vent('Vent smoke', { kind: 'smoke', radius: 2.2, height: 16, intensity: 1 }),
  {
    id: 'water-splashes',
    label: 'Water splashes (3 looks)',
    category: 'FX',
    parameters: [waterSplashLook.def.id],
    build() {
      return { object: new Scene(), radius: 12 }
    },
  },
]
