/**
 * Futuristic sci-fi cymatics resonance architecture (#1095, #1702):
 * - `resonanceStones`: the Chime Sanctuary's crisp-beveled harmonic pylons, twin-prong frequency
 *   emitter forks, overhead faceted waveguide vault, and flush ground conduit circuit tying all
 *   four cymatics tables together.
 * - `satelliteLabRig`: every near-sanctuary cymatics array's flush ground conduit spine, twin
 *   cantilevered emitter masts (seated inside the outer plates' existing Rapier cylinder bounds),
 *   and overhead harmonic waveguide bridge with downward frequency-emitter pods.
 *
 * Every mesh wears the drums' own shared material (`look.plate`, UV = STONE_UV) with indexed
 * geometry and `receiveShadow = true`, adding ZERO extra shaders/pipelines (#1477).
 */
import * as T from 'three/webgpu'
import { nearestImage } from '../../../shared/wrap'
import { retire } from '../../core/retire'
import type { SliceStep } from '../../core/sliced'
import { STONE_UV, createPlateDraw } from './look'
import { PLATE_HALF, TABLE_HEIGHT, type ChimeSite } from './sites'

type Piece = { centre: T.Vector3; turn: T.Quaternion; radius: number; height: number }
const up = new T.Vector3(0, 1, 0)

/** Dark obsidian-slate sci-fi chassis, warm brushed resonant gold coils, and luminous frequency plasma emitters. */
const CHASSIS = new T.Color(0x181c26)
const BRASS = new T.Color(0xe6a84c), BRASS_LIGHT = new T.Color(0xff8e2b)
const EMIT_BASE = new T.Color(0x143040)
const EMIT_CYAN = new T.Color(0x24e8ff), EMIT_GOLD = new T.Color(0xffa828)

/** `shape` once for each row, as one indexed geometry with the drums' exact attributes. */
function* baked(shape: T.BufferGeometry, rows: readonly T.Matrix4[]): Generator<SliceStep, T.BufferGeometry> {
  const from = shape.getAttribute('position'), normals = shape.getAttribute('normal'), index = shape.getIndex()
  const n = from.count, corners = index?.count ?? n, total = n * rows.length
  const position = new Float32Array(total * 3), normal = new Float32Array(total * 3), order: number[] = []
  const v = new T.Vector3(), turn = new T.Matrix3()
  for (const [r, matrix] of rows.entries()) {
    if (r % 8 === 0) yield
    turn.getNormalMatrix(matrix)
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(from, i).applyMatrix4(matrix).toArray(position, (r * n + i) * 3)
      v.fromBufferAttribute(normals, i).applyMatrix3(turn).normalize().toArray(normal, (r * n + i) * 3)
    }
    for (let i = 0; i < corners; i++) order.push(r * n + (index ? index.getX(i) : i))
  }
  yield
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.BufferAttribute(position, 3))
  geometry.setAttribute('normal', new T.BufferAttribute(normal, 3))
  geometry.setAttribute('uv', new T.BufferAttribute(new Float32Array(total * 2).fill(STONE_UV), 2))
  geometry.setIndex(order)
  geometry.computeBoundingSphere()
  return geometry
}

function archOf(site: ChimeSite) {
  const { stones } = site.sanctuary!
  const left = stones[0], right = stones[stones.length / 2]
  return (t: number, drop: number) => new T.Vector3().lerpVectors(left, right, t)
    .addScaledVector(up, 5.55 + 3.35 * Math.sin(t * Math.PI) - drop)
}

function span(a: T.Vector3, b: T.Vector3, radius: number): Piece {
  const axis = b.clone().sub(a), height = axis.length()
  return {
    centre: a.clone().lerp(b, 0.5),
    turn: new T.Quaternion().setFromUnitVectors(up, height > 1e-6 ? axis.normalize() : up),
    height: Math.max(height, 1e-4),
    radius,
  }
}

function flatSpan(a: T.Vector3, b: T.Vector3, width: number, thick: number, pivot: T.Vector3): T.Matrix4 {
  const axis = b.clone().sub(a), length = Math.max(axis.length(), 1e-4)
  const mid = a.clone().lerp(b, 0.5).sub(pivot)
  const yAxis = axis.clone().normalize()
  // Build an explicit basis so `width` is always horizontal and `thick` is always vertical.
  const xAxis = new T.Vector3().crossVectors(up, yAxis)
  if (xAxis.lengthSq() < 1e-6) xAxis.set(1, 0, 0)
  else xAxis.normalize()
  const zAxis = new T.Vector3().crossVectors(xAxis, yAxis).normalize()
  const basis = new T.Matrix4().makeBasis(
    xAxis.multiplyScalar(width),
    yAxis.multiplyScalar(length),
    zAxis.multiplyScalar(thick),
  )
  basis.setPosition(mid)
  return basis
}

// Both passes use these exact segments. Collision needs no mesh or material.
function* vault(site: ChimeSite) {
  const arch = archOf(site)
  for (let i = 0; i < 16; i++) yield span(arch(i / 16 - 0.003, 0), arch((i + 1) / 16 + 0.003, 0), 0.49)
}

export function stoneSolids(site: ChimeSite, solid: (piece: Piece) => void) {
  const turn = new T.Quaternion().setFromAxisAngle(up, site.yaw)
  for (const p of site.sanctuary!.stones) {
    const centre = new T.Vector3(p.x, p.y + (p.height - 2) / 2, p.z)
    solid({ centre, turn, radius: p.radius, height: p.height + 2 })
  }
  for (const piece of vault(site)) solid(piece)
}

export interface ChimeRig {
  group: T.Group
  meshes: T.Mesh[]
  update(eye: T.Vector3, size: number, seconds: number, pulse: number, dt: number, tint?: number): void
  dispose(): void
}

export type ChimeCourt = ChimeRig

function makeEmitterUpdate(
  site: { x: number; z: number },
  group: T.Group,
  brassLook: ReturnType<typeof createPlateDraw>,
  emitLook: ReturnType<typeof createPlateDraw>,
) {
  let level = 0
  let smoothTint = 0.22
  return (eye: T.Vector3, size: number, seconds: number, pulse: number, dt: number, tint = 0.22) => {
    group.position.x = nearestImage(site.x, eye.x, size)
    group.position.z = nearestImage(site.z, eye.z, size)
    group.visible = group.position.distanceToSquared(eye) < 420 ** 2
    const alpha = 1 - Math.exp(-6 * Math.max(0, dt))
    level += (pulse - level) * alpha
    smoothTint += (tint - smoothTint) * alpha
    const shimmer = 0.12 * Math.sin(seconds * 9.5)
    const brassGlow = 0.24 + level * (0.72 + shimmer)
    brassLook.shine.x = BRASS_LIGHT.r * brassGlow
    brassLook.shine.y = BRASS_LIGHT.g * brassGlow
    brassLook.shine.z = BRASS_LIGHT.b * brassGlow

    const emitGlow = 0.65 + level * (1.15 + shimmer * 1.4)
    const er = EMIT_CYAN.r + (EMIT_GOLD.r - EMIT_CYAN.r) * smoothTint
    const eg = EMIT_CYAN.g + (EMIT_GOLD.g - EMIT_CYAN.g) * smoothTint
    const eb = EMIT_CYAN.b + (EMIT_GOLD.b - EMIT_CYAN.b) * smoothTint
    emitLook.shine.x = er * emitGlow
    emitLook.shine.y = eg * emitGlow
    emitLook.shine.z = eb * emitGlow
  }
}

/**
 * The Chime Sanctuary cymatics observatory (`material` is `look.plate` with planet curvature).
 * Uses 3 baked meshes (chassis, brass coils, plasma emitters) on the single shared plate shader.
 */
export function* resonanceStones(site: ChimeSite, material: T.Material): Generator<SliceStep, ChimeCourt> {
  const { stones } = site.sanctuary!
  const group = new T.Group()
  group.name = 'Chime Sanctuary'
  const chassis: T.Matrix4[] = [], brass: T.Matrix4[] = [], emitter: T.Matrix4[] = []
  const pivot = new T.Vector3(site.x, site.y, site.z)
  const yaw = new T.Quaternion().setFromAxisAngle(up, site.yaw)
  const push = (list: T.Matrix4[], { centre, turn, radius, height }: Piece) => {
    list.push(new T.Matrix4().compose(centre.clone().sub(pivot), turn, new T.Vector3(radius, height, radius)))
  }
  const beam = (list: T.Matrix4[], a: T.Vector3, b: T.Vector3, radius: number) => push(list, span(a, b, radius))

  // 1. Crisp-beveled sci-fi resonance pylons & twin-prong harmonic emitter forks.
  for (const p of stones) {
    const h = p.height, r = p.radius
    const at = (x: number, y: number, z = 0) => new T.Vector3(x, y, z).applyQuaternion(yaw).add(p)
    const seg = (list: T.Matrix4[], bottom: number, top: number, radius: number, x = 0, z = 0) =>
      beam(list, at(x, bottom, z), at(x, top, z), radius)

    // Stepped chamfered mechanical foundation collar.
    seg(chassis, -2.0, 0.36, r * 1.0)
    seg(chassis, 0.36, 0.46, r * 0.92)
    seg(emitter, 0.46, 0.55, r * 0.94)
    seg(chassis, 0.55, 0.72, r * 0.88)
    const split = p.fork ? h * 0.44 : h * 0.82
    seg(chassis, 0.72, split - 0.16, r * 0.76)
    // Induction coil rings and armored collar at split deck.
    seg(brass, split - 0.28, split - 0.19, r * 0.84)
    seg(chassis, split - 0.16, split + 0.14, r * 0.94)
    seg(emitter, split + 0.14, split + 0.22, r * 0.88)

    if (p.fork) {
      // Twin precision resonator prongs cradling a central vertical plasma waveguide core.
      for (const side of [-1, 1]) {
        const x = side * 0.56
        seg(chassis, split + 0.14, h - 0.12, 0.32, x)
        seg(chassis, h - 0.12, h + 0.06, 0.24, x)
        // Inner vertical plasma emitter strips facing each other across the fork gap.
        seg(emitter, split + 0.34, h - 0.32, 0.075, side * 0.24)
        for (const d of [0.22, 0.46, 0.76]) seg(brass, h - d, h - d + 0.075, 0.355, x)
      }
      // Central harmonic stabilizer bar and suspended plasma wave core between the forks.
      beam(chassis, at(-0.56, split + 0.28), at(0.56, split + 0.28), 0.11)
      seg(emitter, split + 0.42, h - 0.52, 0.11, 0)
      seg(brass, h - 0.60, h - 0.48, 0.15, 0)
    } else {
      // Tapered acoustic telemetry spire with upper brass induction coils & glowing plasma beacon cap.
      seg(chassis, split + 0.20, h - 0.35, r * 0.62)
      seg(brass, h - 0.55, h - 0.43, r * 0.68)
      seg(emitter, h - 0.35, h - 0.12, r * 0.48)
      seg(chassis, h - 0.12, h + 0.05, r * 0.56)
    }
  }

  // 2. Faceted sci-fi overhead harmonic waveguide vault arch.
  for (const piece of vault(site)) push(chassis, piece)
  const arch = archOf(site)
  for (let i = 0; i < 16; i++) {
    const a = i / 16, b = (i + 1) / 16
    // Glowing cyan acoustic waveguide spine beneath the vault + warm brass coupler ribs.
    beam(emitter, arch(a, 0.46), arch(b, 0.46), 0.09)
    beam(brass, arch(a, 0), arch(a + 0.008, 0), 0.53)
    if (i % 2 === 1) beam(emitter, arch(a, -0.44), arch(a + 0.015, -0.44), 0.28)
  }

  // 3. Flush armored ground conduit channels linking the central master table to outer plates & pylons.
  const master = site.plates[site.plates.length - 1]
  if (master) {
    const mAt = new T.Vector3(master.x, master.y + 0.04, master.z)
    // Radial conduits to the 3 outer drums.
    for (let i = 0; i < site.plates.length - 1; i++) {
      const target = site.plates[i]
      const tAt = new T.Vector3(target.x, target.y + 0.04, target.z)
      const dir = tAt.clone().sub(mAt)
      const dist = dir.length()
      if (dist > master.radius + target.radius + 0.4) {
        dir.normalize()
        const start = mAt.clone().addScaledVector(dir, master.radius * 0.96)
        const end = tAt.clone().addScaledVector(dir, -target.radius * 0.96)
        chassis.push(flatSpan(start, end, 0.28, 0.055, pivot))
        emitter.push(flatSpan(start.clone().addScaledVector(up, 0.032), end.clone().addScaledVector(up, 0.032), 0.085, 0.03, pivot))
      }
    }
    // Perimeter low-profile containment ring framing the central master resonator (flush 0.06 m, driveable).
    const ringSegs = 24, ringR = master.radius + 0.34
    for (let i = 0; i < ringSegs; i++) {
      const a0 = (i / ringSegs) * Math.PI * 2, a1 = ((i + 1) / ringSegs) * Math.PI * 2
      const p0 = new T.Vector3(master.x + Math.cos(a0) * ringR, master.y + 0.045, master.z + Math.sin(a0) * ringR)
      const p1 = new T.Vector3(master.x + Math.cos(a1) * ringR, master.y + 0.045, master.z + Math.sin(a1) * ringR)
      chassis.push(flatSpan(p0, p1, 0.16, 0.05, pivot))
      if (i % 2 === 0) {
        emitter.push(flatSpan(p0.clone().addScaledVector(up, 0.03), p1.clone().addScaledVector(up, 0.03), 0.055, 0.025, pivot))
      } else {
        brass.push(flatSpan(p0.clone().addScaledVector(up, 0.028), p1.clone().addScaledVector(up, 0.028), 0.065, 0.024, pivot))
      }
    }
  }

  const shape = new T.CylinderGeometry(1, 1, 1, 8)
  const facets = shape.toNonIndexed()
  facets.computeVertexNormals()
  const drawn = (name: string, geometry: T.BufferGeometry, colour: T.Color, roughness: number, metalness: number) => {
    const mesh = new T.Mesh(geometry, material), look = createPlateDraw()
    mesh.name = name
    look.skin.set(colour.r, colour.g, colour.b, roughness)
    look.shine.set(0, 0, 0, metalness)
    mesh.userData.chime = look
    mesh.receiveShadow = true
    group.add(mesh)
    return { mesh, look }
  }
  const stone = drawn('chime-court-stone', yield* baked(facets, chassis), CHASSIS, 0.38, 0.28)
  const brassMesh = drawn('chime-court-brass', yield* baked(shape, brass), BRASS, 0.26, 0.38)
  const emitMesh = drawn('chime-court-emitter', yield* baked(shape, emitter), EMIT_BASE, 0.18, 0.12)
  stone.mesh.castShadow = true
  facets.dispose()
  shape.dispose()
  const meshes = [stone.mesh, brassMesh.mesh, emitMesh.mesh]
  group.position.copy(pivot)
  return {
    group, meshes,
    update: makeEmitterUpdate(site, group, brassMesh.look, emitMesh.look),
    dispose() {
      group.removeFromParent()
      for (const mesh of meshes) {
        retire(mesh)
        mesh.geometry.dispose()
      }
    },
  }
}

/**
 * Futuristic sci-fi cymatics field-station rig for every satellite array near the Sanctuary (#1702):
 * - Flush armored ground conduit spine linking all 4 tables into one unified laboratory bench
 * - Twin crisp-beveled cantilevered emitter masts rising from the back edge of the outer plates
 *   (strictly inside each plate's existing PLATE_HALF Rapier collider so zero extra colliders are needed)
 * - Overhead acoustic waveguide bridge spanning the 4 tables with downward-pointing glowing emitter pods.
 */
export function* satelliteLabRig(site: ChimeSite, material: T.Material): Generator<SliceStep, ChimeRig> {
  const group = new T.Group()
  group.name = 'Chime Cymatics Array'
  const chassis: T.Matrix4[] = [], brass: T.Matrix4[] = [], emitter: T.Matrix4[] = []
  const pivot = new T.Vector3(site.x, site.y, site.z)
  const push = (list: T.Matrix4[], { centre, turn, radius, height }: Piece) => {
    list.push(new T.Matrix4().compose(centre.clone().sub(pivot), turn, new T.Vector3(radius, height, radius)))
  }
  const beam = (list: T.Matrix4[], a: T.Vector3, b: T.Vector3, radius: number) => push(list, span(a, b, radius))

  const plates = site.plates
  if (plates.length >= 2) {
    // Facing vector (toward road/sanctuary) and back direction for cantilevered masts.
    const fx = Math.sin(site.yaw), fz = Math.cos(site.yaw)
    const backX = -fx, backZ = -fz
    const topY = Math.max(...plates.map(p => p.y)) + 3.65

    // 1. Flush armored ground conduit spine linking each consecutive table.
    for (let i = 0; i < plates.length - 1; i++) {
      const a = new T.Vector3(plates[i].x, plates[i].y + 0.045, plates[i].z)
      const b = new T.Vector3(plates[i + 1].x, plates[i + 1].y + 0.045, plates[i + 1].z)
      chassis.push(flatSpan(a, b, 0.30, 0.055, pivot))
      emitter.push(flatSpan(a.clone().addScaledVector(up, 0.032), b.clone().addScaledVector(up, 0.032), 0.09, 0.03, pivot))
    }

    // 2. Twin cantilevered emitter masts mounted inside the outer plates' existing collider footprints.
    const first = plates[0], last = plates[plates.length - 1]
    const mastRadius = 0.24
    const backOffset = PLATE_HALF * 0.72
    const bridgeEnds: T.Vector3[] = []
    for (const endPlate of [first, last]) {
      const mx = endPlate.x + backX * backOffset, mz = endPlate.z + backZ * backOffset
      const baseY = endPlate.y + TABLE_HEIGHT - 0.08
      const elbow = new T.Vector3(mx, topY - 0.38, mz)
      const crown = new T.Vector3(endPlate.x, topY, endPlate.z)
      bridgeEnds.push(crown)
      // Vertical beveled mast rising from the back of the pedestal collar.
      beam(chassis, new T.Vector3(mx, baseY, mz), elbow, mastRadius)
      // Glowing telemetry spine running up the mast + brass induction rings.
      beam(emitter, new T.Vector3(mx + fx * 0.16, baseY + 0.35, mz + fz * 0.16), new T.Vector3(mx + fx * 0.16, topY - 0.65, mz + fz * 0.16), 0.06)
      beam(brass, new T.Vector3(mx, baseY + 0.18, mz), new T.Vector3(mx, baseY + 0.30, mz), mastRadius * 1.18)
      beam(brass, new T.Vector3(mx, topY - 0.78, mz), new T.Vector3(mx, topY - 0.66, mz), mastRadius * 1.15)
      // Cantilevered angled upper arm reaching cleanly over the plate centreline.
      beam(chassis, elbow, crown, 0.20)
      beam(brass, elbow.clone().lerp(crown, 0.15), elbow.clone().lerp(crown, 0.25), 0.23)
    }

    // 3. Sleek overhead harmonic waveguide bridge spanning all 4 tables + 4 downward emitter pods.
    if (bridgeEnds.length === 2) {
      const [c0, c1] = bridgeEnds
      beam(chassis, c0, c1, 0.16)
      beam(emitter, c0.clone().addScaledVector(up, -0.14), c1.clone().addScaledVector(up, -0.14), 0.065)
      beam(brass, c0.clone().addScaledVector(up, 0.15), c1.clone().addScaledVector(up, 0.15), 0.05)
      // Downward-aimed acoustic frequency emitter pod centered over each Chladni plate.
      for (const pl of plates) {
        const podTop = new T.Vector3(pl.x, topY + 0.06, pl.z)
        const podMid = new T.Vector3(pl.x, topY - 0.36, pl.z)
        const podTip = new T.Vector3(pl.x, topY - 0.56, pl.z)
        beam(chassis, podTop, podMid, 0.24)
        beam(brass, new T.Vector3(pl.x, topY - 0.22, pl.z), new T.Vector3(pl.x, topY - 0.30, pl.z), 0.27)
        beam(emitter, podMid, podTip, 0.16)
      }
    }
  }

  const shape = new T.CylinderGeometry(1, 1, 1, 8)
  const facets = shape.toNonIndexed()
  facets.computeVertexNormals()
  const drawn = (name: string, geometry: T.BufferGeometry, colour: T.Color, roughness: number, metalness: number) => {
    const mesh = new T.Mesh(geometry, material), look = createPlateDraw()
    mesh.name = name
    look.skin.set(colour.r, colour.g, colour.b, roughness)
    look.shine.set(0, 0, 0, metalness)
    mesh.userData.chime = look
    mesh.receiveShadow = true
    group.add(mesh)
    return { mesh, look }
  }
  const rigChassis = drawn('chime-array-chassis', yield* baked(facets, chassis), CHASSIS, 0.38, 0.28)
  const rigBrass = drawn('chime-array-brass', yield* baked(shape, brass), BRASS, 0.26, 0.38)
  const rigEmit = drawn('chime-array-emitter', yield* baked(shape, emitter), EMIT_BASE, 0.18, 0.12)
  rigChassis.mesh.castShadow = true
  facets.dispose()
  shape.dispose()
  const meshes = [rigChassis.mesh, rigBrass.mesh, rigEmit.mesh]
  group.position.copy(pivot)
  return {
    group, meshes,
    update: makeEmitterUpdate(site, group, rigBrass.look, rigEmit.look),
    dispose() {
      group.removeFromParent()
      for (const mesh of meshes) {
        retire(mesh)
        mesh.geometry.dispose()
      }
    },
  }
}
