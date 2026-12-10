/**
 * Geometric growth for the columnar stores a slice decodes into.
 *
 * {@link ReadFeatureArena}, {@link TagColumn} and the quality column all fill
 * typed arrays whose final size is unknown until the slice is decoded.
 *
 * Doubling, then trimming, is the shape all three want: a slice decodes once and
 * is then held in the record cache, so the copies happen during the decode and
 * the slack is handed back at the end of it. See each column's `trim`.
 */

/** A copy of `column` holding `capacity` elements, of the same type. */
export function grow(column: Uint8Array, capacity: number): Uint8Array
export function grow(column: Uint16Array, capacity: number): Uint16Array
export function grow(column: Int32Array, capacity: number): Int32Array
export function grow(
  column: Uint8Array | Uint16Array | Int32Array,
  capacity: number,
): Uint8Array | Uint16Array | Int32Array {
  const out =
    column instanceof Uint8Array
      ? new Uint8Array(capacity)
      : column instanceof Uint16Array
        ? new Uint16Array(capacity)
        : new Int32Array(capacity)
  out.set(column)
  return out
}

/**
 * The next doubling of `current` that holds `needed` elements.
 *
 * `Math.max(current, 1)` because doubling zero never gets anywhere: a column
 * constructed empty — as `sliceTransfer` does when rebuilding one whose arrays
 * arrive from a worker — would otherwise spin here forever the first time
 * anything was appended to it.
 */
export function nextCapacity(current: number, needed: number) {
  let capacity = Math.max(current, 1) * 2
  while (capacity < needed) {
    capacity *= 2
  }
  return capacity
}
