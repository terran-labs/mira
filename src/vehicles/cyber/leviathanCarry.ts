import { Matrix4 } from 'three/webgpu'

/** Exact affine carry mapping Standard-frame `Shared_*` nodes into Leviathan 6x6's stretched frame (+X right, +Y up, -Z forward). */
const LEVIATHAN_KA = (3.02 + 4.0) / (2.80 + 2.84)
const LEVIATHAN_KB = 3.02 - 2.80 * LEVIATHAN_KA
export const LEVIATHAN_CARRY = new Matrix4()
  .makeTranslation(0, 0, -LEVIATHAN_KB)
  .multiply(new Matrix4().makeScale(1.23, 1.145, LEVIATHAN_KA))
