/**
 * How the view takes a portal crossing (#1075). The crossing itself is always exact: the vehicle
 * and its camera go through one rigid turn (portalMath.portalTurn) and nothing is reset. This is
 * what is laid over that, for the owner to choose between on beta.
 *
 *  - through: the view simply follows the vehicle through the opening. Where the far side can be
 *    seen through the opening the picture is whole from one side to the other.
 *  - seat: as through, and the view swings in behind and eases into the driver's seat on the way in,
 *    through bodywork that clears for it, and back out on the far side (ChaseCamera.approach).
 *  - warp: as through, with a brief blur out from the middle of the picture as the vehicle and then
 *    the lens go through: a surge of the frame's own motion blur (PostChain.surge), so there is none
 *    where the level has no motion blur.
 *  - plain: nothing laid over it. The view goes to the far side with the vehicle, as every view does
 *    where the level draws no far side.
 */
import { defineParam } from '../../../shared/params'
import { hasCreatorAccess } from '../../vehicles/available'

/**
 * The far side of a portal seen through it (PortalView.ts): the picture's longer side in pixels
 * (it has the screen's shape), 0 for none. One more draw of the scene while a linked portal is in view, so the quality level
 * owns it (PRESET_TABLE in core/quality.ts).
 */
export const portalViewSize = defineParam<number>({
  id: 'portal.viewSize',
  label: 'Portal see-through picture, px (0 gas only)',
  group: 'Portals',
  scope: 'client',
  default: 768,
  min: 0,
  max: 2048,
  step: 64,
  get hidden() { return !hasCreatorAccess() },
})

/** Seconds before a crossing that the time warp begins to come up. */
export const PORTAL_WARP_LEAD = 0.4

export const portalWarpBlur = defineParam<number>({
  id: 'portal.warpBlur',
  label: 'Time warp blur at a crossing',
  group: 'Portals',
  scope: 'client',
  default: 1,
  min: 0,
  max: 2,
  step: 0.1,
  get hidden() { return !hasCreatorAccess() },
})

export const PORTAL_LOOK = { through: 0, seat: 1, warp: 2, plain: 3 } as const

export const portalCrossingLook = defineParam<number>({
  id: 'portal.crossingLook',
  label: 'Portal crossing view: 0 through, 1 into the seat, 2 time warp, 3 plain',
  group: 'Portals',
  scope: 'client',
  default: PORTAL_LOOK.through,
  min: 0,
  max: 3,
  step: 1,
  choices: [0, 1, 2, 3],
  get hidden() { return !hasCreatorAccess() },
})
