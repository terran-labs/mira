import * as T from 'three/webgpu'
import { Fn, float, mix, normalWorldGeometry, texture, uniform, vec2 } from 'three/tsl'
import type { PlanetRecipe } from '../../world/planetRecipes'
import { AlienSkyMesh } from '../../world/sky/AlienSkyMesh'
import { SkyEnvironmentMap } from '../../world/sky/SkyEnvironmentMap'
import { currentSkyParams } from '../../world/sky/skyParams'
import { betaM, betaR, horizonColors, sunDirection, sunE, twilightAmount, twilightTint, TWILIGHT_LEVEL } from '../../world/sky/skyMath'
import type { TerrainMaterial } from '../../world/terrain/material'
import type { createWaterSurface } from '../../world/water/surface'
import { SPACE_BASE_LIGHTING, type SpaceBaseLightingId } from './spaceBasesState'

type ShadowFilterInputs = { depthTexture: T.DepthTexture; shadowCoord: T.Node<'vec3'> }

function installRoadShadowFilter(shadow: T.DirectionalLightShadow, renderer: T.WebGPURenderer) {
  const mapSize = uniform(shadow.mapSize)
  const axis = uniform(new T.Vector3())
  const right = uniform(new T.Vector3())
  const up = uniform(new T.Vector3())
  const uvToDepth = uniform(0)
  // Three's ordinary PCF compares one receiver depth across its filter. At a
  // grazing angle the neighbouring texels belong to a different point on the
  // same slab. Compare each texel against the depth of the receiver plane there.
  const filter = Fn(({ depthTexture, shadowCoord }: ShadowFilterInputs) => {
    const normal = normalWorldGeometry
    const cosine = normal.dot(axis)
    const signedCosine = cosine.lessThan(0).select(cosine.min(-0.18), cosine.max(0.18))
    const gradient = vec2(normal.dot(right), normal.dot(up).negate()).mul(uvToDepth.div(signedCosine)).toVar()
    // Interpolate the four corrected comparisons around this fragment. Snapping
    // a fixed filter to the nearest texel squares off the thin handrail shadows.
    const grid = shadowCoord.xy.mul(mapSize).sub(0.5).toVar()
    const center = grid.floor().add(0.5).toVar()
    const weight = grid.fract().toVar()
    const sample = (x: number, y: number) => {
      // Sampling texel centres also aligns the comparison on backends that use
      // linear comparison filtering. Three handles the reversed-depth compare.
      const uv = center.add(vec2(x, y)).div(mapSize).toVar()
      const correction = gradient.dot(uv.sub(shadowCoord.xy))
      return float(texture<'float'>(depthTexture, uv).compare(shadowCoord.z.add(correction)))
    }
    return mix(
      mix(sample(0, 0), sample(1, 0), weight.x),
      mix(sample(0, 1), sample(1, 1), weight.x),
      weight.y,
    )
  })
  // LightShadow exposes filterNode in Three r187; the local type package omits it.
  Object.assign(shadow, { filterNode: filter })
  return (sun: T.Vector3, extent: number, depthRange: number) => {
    axis.value.copy(sun)
    right.value.crossVectors(shadow.camera.up, sun)
    if (right.value.lengthSq() < 1e-8) right.value.set(1, 0, 0)
    else right.value.normalize()
    up.value.crossVectors(sun, right.value)
    uvToDepth.value = extent / depthRange * (renderer.reversedDepthBuffer ? -1 : 1)
  }
}

export function createSpaceBasesLighting(
  scene: T.Scene,
  renderer: T.WebGPURenderer,
  ground: TerrainMaterial,
  water: ReturnType<typeof createWaterSurface>,
  compact: boolean,
  shadowsEnabled: boolean,
) {
  const sky = new AlienSkyMesh()
  sky.scale.setScalar(9000)
  const key = new T.DirectionalLight()
  const fill = new T.HemisphereLight()
  const fog = new T.FogExp2(SPACE_BASE_LIGHTING.day.fogColor, 0)
  const reflections = new SkyEnvironmentMap(scene, renderer, sky)
  const keyAxis = new T.Vector3(0.6, 0.5, -0.5).normalize()
  const siteSize = new T.Vector3()
  const lastVehiclePosition = new T.Vector3(Infinity, Infinity, Infinity)
  const lastVehicleOrientation = new T.Quaternion()
  let lastVehicleShadow = -Infinity

  renderer.shadowMap.enabled = shadowsEnabled
  key.castShadow = shadowsEnabled
  key.shadow.autoUpdate = false
  key.shadow.mapSize.setScalar(compact ? 1024 : 1536)
  key.shadow.intensity = 0.9
  const updateShadowPlane = installRoadShadowFilter(key.shadow, renderer)
  ground.setDetail(0.72)
  scene.fog = fog
  scene.add(sky, key, key.target, fill)

  function invalidateShadows(): void {
    if (shadowsEnabled) key.shadow.needsUpdate = true
  }

  function aimKey(): void {
    const shadowCamera = key.shadow.camera
    const radius = Math.max(45, siteSize.length() * 0.5)
    // Include the ground where bridges and pylons cast at low light, inside one local map.
    const spread = radius + Math.min(150, Math.max(26, siteSize.y * 0.45 / keyAxis.y))
    const distance = radius + 200
    key.position.copy(key.target.position).addScaledVector(keyAxis, distance)
    Object.assign(shadowCamera, {
      left: -spread, right: spread, bottom: -spread, top: spread,
      near: 2, far: distance + spread,
    })
    const extent = 2 * spread
    const depthRange = shadowCamera.far - shadowCamera.near
    const texel = extent / key.shadow.mapSize.x
    // Leave a small allowance for interpolated normals and depth quantisation.
    // The receiver-plane correction supplies the slope term per tap.
    key.shadow.normalBias = T.MathUtils.clamp(texel * 0.20, 0.035, 0.16)
    key.shadow.bias = -0.12 * texel / depthRange
    updateShadowPlane(keyAxis, extent, depthRange)
    shadowCamera.updateProjectionMatrix()
    invalidateShadows()
  }

  function fitSite(bounds: T.Box3): void {
    bounds.getCenter(key.target.position)
    bounds.getSize(siteSize)
    aimKey()
  }

  function apply(id: SpaceBaseLightingId, recipe: PlanetRecipe['values'], look: number): void {
    const preset = SPACE_BASE_LIGHTING[id]
    // An afternoon inspection light shows the bridge profile and retaining walls in the Day view.
    const hour = id === 'day' ? 15.1 : preset.hour
    const solar = sunDirection(hour, Number(recipe['sun.tilt'] ?? 30), Number(recipe['sun.azimuth'] ?? 0))
    const sun = new T.Vector3(...solar)
    const defaults = currentSkyParams()
    const atmosphere = {
      ...defaults,
      rayleighColor: [
        Number(recipe['sky.rayleighR'] ?? defaults.rayleighColor[0]),
        Number(recipe['sky.rayleighG'] ?? defaults.rayleighColor[1]),
        Number(recipe['sky.rayleighB'] ?? defaults.rayleighColor[2]),
      ] as [number, number, number],
      rayleigh: Number(recipe['sky.rayleigh'] ?? defaults.rayleigh),
      turbidity: Number(recipe['sky.turbidity'] ?? defaults.turbidity),
      mieCoefficient: Number(recipe['sky.mieCoefficient'] ?? defaults.mieCoefficient),
      mieDirectionalG: Number(recipe['sky.mieDirectionalG'] ?? defaults.mieDirectionalG),
      atmosphere: Number(recipe['world.atmosphere'] ?? 1),
      blueSunset: Number(recipe['sky.blueSunset'] ?? 0),
    }
    const night = id === 'night'
    sky.betaR.value.fromArray(betaR(atmosphere))
    sky.betaM.value.fromArray(betaM(atmosphere))
    sky.mieDirectionalG.value = atmosphere.mieDirectionalG
    sky.sunDirection.value.copy(sun)
    sky.sunE.value = sunE(sun.y)
    sky.twilightColor.value.fromArray(twilightTint(atmosphere)).multiplyScalar(twilightAmount(sun.y) * TWILIGHT_LEVEL)
    sky.nightColor.value.set(night ? 0.025 : 0, night ? 0.04 : 0, night ? 0.085 : 0)
    // The sky object survives a planet swap. A vacuum has no weather layer.
    const airless = atmosphere.atmosphere === 0
    sky.cloudCoverage.value = airless ? 0 : Number(recipe['weather.cloudCoverage'] ?? 0.4)
    sky.starBrightness.value = night ? 1 : airless ? 0.6 : 0
    sky.starFieldGain.value = night || airless ? 1 : 0

    keyAxis.copy(sun)
    if (night) keyAxis.negate()
    keyAxis.y = Math.max(keyAxis.y, night ? 0.38 : 0.23)
    keyAxis.normalize()
    key.color.setHex(preset.keyColor)
    key.intensity = preset.keyIntensity
    fill.color.setHex(preset.hemiSky)
    fill.groundColor.setHex(preset.hemiGround)
    fill.intensity = preset.hemiIntensity * (night ? 0.8 : 0.72)
    renderer.toneMappingExposure = preset.exposure

    fog.color.setHex(preset.fogColor)
    if (atmosphere.atmosphere > 0) {
      // Match the horizon in the distance while the nearby model and controls stay clear.
      const { mean } = horizonColors(solar, atmosphere)
      fog.color.lerp(new T.Color().setRGB(
        Math.min(1, mean[0]), Math.min(1, mean[1]), Math.min(1, mean[2]),
      ), 0.32)
    }
    if (look === 8) fog.color.lerp(new T.Color(0x78896b), 0.35)
    if (look === 9) fog.color.lerp(new T.Color(0xa8695b), 0.35)
    const density = Number(recipe['weather.fogDensity'] ?? preset.fogDensity)
    fog.density = atmosphere.atmosphere > 0 ? T.MathUtils.clamp(density * 1.65, 0.0005, 0.00115) : 0
    scene.userData.headlightLevel = night ? 1 : id === 'dusk' ? 0.65 : 0
    ground.setSun(sun, preset.daylight)
    water.setSun(keyAxis, key.color)
    aimKey()
    // A planet or lighting change can replace the sky without advancing the clock.
    reflections.update(0, 2, true)
  }

  function updateVehicleShadow(vehicle: T.Object3D, now: number): void {
    if (!shadowsEnabled || now - lastVehicleShadow < (compact ? 150 : 110)) return
    if (lastVehiclePosition.distanceToSquared(vehicle.position) < 0.16
        && Math.abs(lastVehicleOrientation.dot(vehicle.quaternion)) > 0.9985) return
    lastVehiclePosition.copy(vehicle.position)
    lastVehicleOrientation.copy(vehicle.quaternion)
    lastVehicleShadow = now
    invalidateShadows()
  }

  function dispose(): void {
    reflections.dispose()
    scene.fog = null
    scene.remove(sky, key, key.target, fill)
    key.dispose()
    sky.geometry.dispose()
    for (const material of Array.isArray(sky.material) ? sky.material : [sky.material]) material.dispose()
  }

  return { apply, fitSite, invalidateShadows, updateVehicleShadow, dispose }
}
