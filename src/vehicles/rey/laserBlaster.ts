import * as T from 'three/webgpu'
import { mergeStatic } from '../skins/mergeStatic'
import { setRole } from '../skins/showroom'
import { RAKE } from './axialGrapple'
import { loft, piping, type Point, type Section } from './sculptGeometry'

export type BlasterMode = 'beam' | 'red'

/**
 * Tool space matches `axialGrapple.ts`: +X is up, -Y is forward along the bore,
 * and +Z faces Rey's right palm. Total length is 0.282 m (+0.064 rear priming cap
 * to -0.218 glowing emitter nozzle tip).
 */
export const BLASTER_BARREL_X = 0.056
export const BLASTER_MUZZLE = new T.Vector3(BLASTER_BARREL_X, -0.218, 0)
export const BLASTER_LENGTH = 0.282

const SHELL_CERAMIC = new T.Color(0xeee3d0)
const TRIM_SANDSTONE = new T.Color(0xd8c5ac)
const BEAM_BASE = new T.Color(0x38f2ff)
const BEAM_HOT = new T.Color(0xc8ffff)
const THUNDER_BASE = new T.Color(0xff5e1a)
const THUNDER_HOT = new T.Color(0xffc048)

function socket(parent: T.Group, name: string, point?: T.Vector3): T.Group {
  const group = new T.Group()
  group.name = name
  if (point) group.position.copy(point)
  parent.add(group)
  return group
}

/**
 * Compact, non-lethal procedural sci-fi Nerf laser blaster mounted in Rey's right-hand
 * palm socket (identical grip anchor & rake as the Gravity Slingshot in `axialGrapple.ts`).
 *
 * Features warm Dune Ceramic clamshell housing (#eee3d0 / #d8c5ac), chunky ergonomic sport
 * grip with rounded guard loop, open-cradle glowing plasma energy drum, rounded cooling fins,
 * playful safety-orange flared emitter ring + priming cap, and a single merged opaque draw.
 */
export function laserBlaster(palm: T.Group) {
  const body = socket(palm, 'rey-blaster')

  const shell = setRole(new T.MeshStandardMaterial({ color: 0xeee3d0, roughness: 0.34, metalness: 0.12 }), 'trim')
  const trim = setRole(new T.MeshStandardMaterial({ color: 0xd8c5ac, roughness: 0.38, metalness: 0.14 }), 'trim')
  const safety = setRole(new T.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.30, metalness: 0.10 }), 'trim')
  const frame = setRole(new T.MeshStandardMaterial({ color: 0x2b3948, roughness: 0.50, metalness: 0.36 }), 'frame')
  const core = setRole(new T.MeshStandardMaterial({
    color: 0x38f2ff,
    emissive: 0x38f2ff,
    emissiveIntensity: 1.45,
    roughness: 0.22,
    metalness: 0.08,
  }), 'glow')

  const add = (g: T.BufferGeometry, m: T.Material) => {
    const mesh = new T.Mesh(g, m)
    mesh.castShadow = true
    body.add(mesh)
  }

  // Barrel-axis circular lathe helper centered on (BLASTER_BARREL_X, y, 0).
  const ring = (m: T.Material, sides: number, roundness: number, ...profile: [number, number, number?][]) =>
    add(
      loft(
        profile.map(([y, rx, rz]) => [y, rx, rz ?? rx, 0, BLASTER_BARREL_X] as Section),
        sides,
        undefined,
        roundness,
      ),
      m,
    )

  // --- 1. Flared safety-orange Nerf emitter muzzle ring & glowing plasma lens (-0.218 .. -0.168) ---
  ring(core, 22, 1.0, [-0.218, 0], [-0.218, 0.017], [-0.212, 0.021])
  ring(frame, 22, 1.0, [-0.212, 0.021], [-0.215, 0.025], [-0.215, 0.029])
  ring(core, 22, 1.0, [-0.215, 0.029], [-0.216, 0.033], [-0.211, 0.035])
  ring(
    safety, 24, 0.92,
    [-0.211, 0.035], [-0.207, 0.041], [-0.194, 0.042], [-0.189, 0.036],
    [-0.183, 0.035], [-0.179, 0.039], [-0.171, 0.038], [-0.168, 0.032],
  )

  // --- 2. Forward warm Dune-Ceramic clamshell shroud (-0.168 .. -0.098) ---
  ring(
    shell, 20, 0.62,
    [-0.168, 0.032, 0.029], [-0.162, 0.035, 0.031],
    [-0.112, 0.039, 0.034], [-0.102, 0.038, 0.033], [-0.098, 0.031, 0.027],
  )
  // Chamfered sandstone-ceramic forward bumper collar & side cheek pads.
  ring(trim, 20, 0.64, [-0.105, 0.040, 0.035], [-0.098, 0.041, 0.036], [-0.094, 0.035, 0.031])
  for (const s of [-1, 1] as const) {
    // Sculpted side cheek plate with beveled edges.
    add(
      loft(
        [
          [-0.160, 0, 0, s * 0.030, BLASTER_BARREL_X],
          [-0.154, 0.020, 0.005, s * 0.032, BLASTER_BARREL_X],
          [-0.112, 0.024, 0.006, s * 0.034, BLASTER_BARREL_X],
          [-0.104, 0, 0, s * 0.031, BLASTER_BARREL_X],
        ],
        8,
        undefined,
        0.55,
      ),
      trim,
    )
    // Three glowing plasma charge pips on each cheek.
    for (const y of [-0.150, -0.134, -0.118]) {
      add(
        loft(
          [[-0.003, 0, 0], [-0.002, 0.011, 0.003], [0.002, 0.011, 0.003], [0.003, 0, 0]],
          6,
          undefined,
          0.45,
        )
          .rotateZ(-0.34)
          .translate(BLASTER_BARREL_X + 0.002, y, s * 0.035),
        core,
      )
    }
  }

  // --- 3. Vivid glowing plasma energy drum & open cradle (-0.096 .. -0.008) ---
  // Bulging rotary energy drum (wider along Z so it reads clearly as a playful plasma drum).
  add(
    loft(
      [
        [-0.096, 0, 0, 0, 0.054],
        [-0.092, 0.030, 0.039, 0, 0.054],
        [-0.084, 0.033, 0.043, 0, 0.054],
        [-0.020, 0.033, 0.043, 0, 0.054],
        [-0.012, 0.030, 0.039, 0, 0.054],
        [-0.008, 0, 0, 0, 0.054],
      ],
      24,
      undefined,
      0.92,
    ),
    core,
  )
  // Three machined retention rings wrapping the glowing drum.
  for (const [y, mat] of [[-0.078, frame], [-0.052, trim], [-0.026, frame]] as const) {
    add(
      loft(
        [
          [y - 0.004, 0.031, 0.041, 0, 0.054],
          [y - 0.0025, 0.035, 0.045, 0, 0.054],
          [y + 0.0025, 0.035, 0.045, 0, 0.054],
          [y + 0.004, 0.031, 0.041, 0, 0.054],
        ],
        24,
        undefined,
        0.92,
      ),
      mat,
    )
  }
  // Top ceramic bridge rail & lower belly cradle framing the glowing drum.
  add(
    loft(
      [
        [-0.106, 0, 0, 0, 0.089],
        [-0.100, 0.012, 0.025, 0, 0.089],
        [-0.004, 0.013, 0.026, 0, 0.089],
        [0.004, 0, 0, 0, 0.089],
      ],
      12,
      undefined,
      0.52,
    ),
    shell,
  )
  add(
    loft(
      [
        [-0.106, 0, 0, 0, 0.021],
        [-0.098, 0.013, 0.027, 0, 0.021],
        [-0.006, 0.014, 0.027, 0, 0.021],
        [0.002, 0, 0, 0, 0.021],
      ],
      12,
      undefined,
      0.56,
    ),
    trim,
  )

  // --- 4. Rear Dune-Ceramic housing & playful safety-orange Nerf priming knob (-0.010 .. +0.064) ---
  ring(
    shell, 20, 0.62,
    [-0.010, 0.034, 0.030], [-0.004, 0.039, 0.034],
    [0.026, 0.036, 0.031], [0.038, 0.028, 0.025],
  )
  ring(core, 18, 0.9, [0.038, 0.026], [0.040, 0.027], [0.044, 0.026])
  ring(
    safety, 18, 0.85,
    [0.044, 0.021], [0.049, 0.025], [0.058, 0.024], [0.062, 0.019], [0.064, 0],
  )

  // --- 5. Rounded playful top cooling fins & holographic bubble sight ---
  const finYs = [-0.144, -0.118, -0.090, -0.062]
  finYs.forEach((y, i) => {
    const height = 0.014 + (i % 2) * 0.003
    const finMat = i % 2 === 0 ? trim : safety
    add(
      loft(
        [
          [y - 0.008, 0, 0, 0, 0.092],
          [y - 0.006, height * 0.85, 0.015, 0, 0.095],
          [y, height, 0.016, 0, 0.097],
          [y + 0.006, height * 0.85, 0.015, 0, 0.095],
          [y + 0.008, 0, 0, 0, 0.092],
        ],
        10,
        undefined,
        0.65,
      ),
      finMat,
    )
  })
  // Compact rounded bubble-ring rear sight with glowing center bead.
  add(
    loft(
      [
        [0.004, 0, 0, 0, 0.099],
        [0.008, 0.014, 0.017, 0, 0.100],
        [0.024, 0.014, 0.017, 0, 0.100],
        [0.028, 0, 0, 0, 0.099],
      ],
      12,
      undefined,
      0.75,
    ),
    shell,
  )
  add(
    loft(
      [
        [0.006, 0, 0, 0, 0.101],
        [0.010, 0.006, 0.006, 0, 0.101],
        [0.022, 0.006, 0.006, 0, 0.101],
        [0.026, 0, 0, 0, 0.101],
      ],
      10,
      undefined,
      1.0,
    ),
    core,
  )

  // --- 6. Chunky ergonomic sport grip at PALM origin along RAKE (-Math.PI/4) ---
  // Matches `axialGrapple.ts` grip diameter and rake so Rey's curled `heldDigit` fingers wrap snugly.
  const grip: Section[] = [
    [-0.072, 0, 0],
    [-0.066, 0.021, 0.019],
    [-0.044, 0.018, 0.017],
    [0.0, 0.017, 0.016],
    [0.042, 0.019, 0.018],
    [0.060, 0.023, 0.021],
    [0.066, 0, 0],
  ]
  add(loft(grip, 12, undefined, 0.78).rotateZ(RAKE - Math.PI / 2), frame)

  // Chunky flared safety-orange sport pommel cap at the grip base.
  const pommel: Section[] = [
    [-0.088, 0, 0],
    [-0.084, 0.022, 0.020],
    [-0.074, 0.025, 0.022],
    [-0.066, 0.022, 0.019],
    [-0.063, 0, 0],
  ]
  add(loft(pommel, 12, undefined, 0.68).rotateZ(RAKE - Math.PI / 2), safety)

  // Warm ceramic ergonomic backstrap joining grip cleanly into the rear receiver.
  add(
    loft(
      [
        [-0.056, 0, 0, 0, -0.008],
        [-0.050, 0.012, 0.017, 0, -0.008],
        [0.044, 0.014, 0.021, 0, -0.006],
        [0.056, 0, 0, 0, -0.004],
      ],
      10,
      undefined,
      0.65,
    ).rotateZ(RAKE - Math.PI / 2),
    shell,
  )

  // Playful rounded sport knuckle-guard loop from pommel forward into belly cradle (non-lethal toy cue).
  const guardCurve: Point[] = [
    [-0.052, 0.048, 0],
    [-0.056, 0.005, 0],
    [-0.044, -0.042, 0],
    [-0.014, -0.074, 0],
    [0.016, -0.082, 0],
  ]
  add(piping(guardCurve, 0.0085, 8, 12), trim)

  mergeStatic(body)
  body.visible = false

  const muzzle = socket(body, 'rey-blaster-muzzle', BLASTER_MUZZLE)

  const scratch = new T.Color()
  let lastMode: BlasterMode = 'beam'
  let lastBoost = -1

  const setMode = (mode: BlasterMode, pulse = 0, charge = 0) => {
    const safePulse = Number.isFinite(pulse) ? T.MathUtils.clamp(pulse, 0, 1) : 0
    const safeCharge = Number.isFinite(charge) ? T.MathUtils.clamp(charge, 0, 1) : 0
    const boost = Math.round((safePulse * 100 + safeCharge * 50) * 10)
    if (mode === lastMode && boost === lastBoost) return
    lastMode = mode
    lastBoost = boost
    const base = mode === 'red' ? THUNDER_BASE : BEAM_BASE
    const hot = mode === 'red' ? THUNDER_HOT : BEAM_HOT
    const heat = Math.min(1, safePulse * 0.85 + safeCharge * 0.6)
    scratch.copy(base).lerp(hot, heat)
    core.color.copy(scratch)
    core.emissive.copy(scratch).multiplyScalar(1 + safePulse * 1.45 + safeCharge * 0.75)
  }

  const setShellColor = (armor: string) => {
    // Keep warm Dune Ceramic ivory/cream by default, blending gently with custom paints while
    // preserving the unmistakable playful safety-orange muzzle & sport-blaster identity.
    if (armor === '#f2e5cf' || armor === '#eee3d0') {
      shell.color.copy(SHELL_CERAMIC)
      trim.color.copy(TRIM_SANDSTONE)
    } else {
      shell.color.set(armor).lerp(SHELL_CERAMIC, 0.55)
      trim.color.copy(shell.color).lerp(TRIM_SANDSTONE, 0.65)
    }
  }

  const dispose = () => {
    body.traverse(part => {
      if (part instanceof T.Mesh) {
        part.geometry.dispose()
        if (Array.isArray(part.material)) part.material.forEach(m => m.dispose())
        else part.material.dispose()
      }
    })
  }

  return { body, muzzle, shell, trim, safety, core, setMode, setShellColor, dispose }
}
