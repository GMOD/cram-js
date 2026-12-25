import { CramBufferOverrunError } from '../errors.ts'
import { grow, nextCapacity } from './growableColumn.ts'
import { RF_BASE_QUAL, RF_QUAL, RF_QUALS } from './readFeatureArena.ts'

import type { Cursor } from './codecs/_base.ts'
import type ReadFeatureArena from './readFeatureArena.ts'

const INITIAL_BYTES = 65536

/** the score htslib gives a base the file has none for, when others have one */
const DEFAULT_SCORE = 30

/** how a file spells "no score" */
const NO_SCORE = 255

/**
 * The quality scores of every record in one slice, laid end to end, so that a
 * record needs only an offset into it rather than a `Uint8Array` of its own.
 *
 * A retained subarray view costs ~104 bytes in V8, more than the ~100 quality
 * bytes a short read points at — measured at 15% of everything a decoded
 * short-read slice retains, against 0.8% for long reads. This is the same trade
 * the read-feature arena makes, on the term that dominates the other end of the
 * read-length range. Records still expose the scores as
 * `CramRecord.qualityScores`, which builds the view on demand; nothing retains
 * one.
 */
export interface QualityColumn {
  /** shared by every record in the slice; replaced when a growable column grows */
  bytes: Uint8Array
  /** bytes in use, for a growable column */
  length: number
  /**
   * Set when `bytes` is the external QS block itself, which already holds the
   * scores end to end in record order — a record's scores are then read by
   * advancing the block cursor, with no copy and no second buffer. Undefined
   * when they have to be decoded value by value into a column of our own, which
   * {@link readFeatureQualityScores} can switch a column to part way through.
   */
  cursor: Cursor | undefined
}

/**
 * A column over the QS block's own bytes. Nothing is copied — unless the block
 * is a *view into a larger buffer*, where sharing costs more than the copy.
 *
 * A decompressed block owns its buffer exactly, so the usual path copies
 * nothing. But a `raw` block is a subarray of the slice's whole payload read
 * (`parseBlockFromBuffer`), and this column outlives the decode inside every
 * cached record — so a megabyte-scale slice would stay reachable for the sake of
 * its quality scores. Copying them out is the smaller number by definition: they
 * are one block, and the alternative retains all of them.
 */
export function externalQualityColumn(
  bytes: Uint8Array,
  cursor: Cursor,
): QualityColumn {
  const owned =
    bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice()
  return { bytes: owned, length: owned.length, cursor }
}

/** A column decoded into, for QS encodings that are not a plain external block. */
export function growableQualityColumn(): QualityColumn {
  return { bytes: new Uint8Array(INITIAL_BYTES), length: 0, cursor: undefined }
}

/**
 * Take one record's `readLength` quality scores into `column`, returning the
 * offset they start at.
 */
export function readQualityScores(
  column: QualityColumn,
  readLength: number,
  decodeQS: () => number,
) {
  const { cursor } = column
  if (cursor !== undefined) {
    const start = cursor.bytePosition
    const end = start + readLength
    if (end > column.bytes.length) {
      throw new CramBufferOverrunError(
        'attempted to read beyond end of block. this file seems truncated.',
      )
    }
    cursor.bytePosition = end
    return start
  }

  const start = extend(column, readLength)
  const { bytes } = column
  for (let i = start; i < start + readLength; i++) {
    bytes[i] = decodeQS()
  }
  return start
}

/** Add `count` scores to a growable column, returning the offset they start at. */
function extend(column: QualityColumn, count: number) {
  const start = column.length
  const end = start + count
  if (end > column.bytes.length) {
    column.bytes = grow(column.bytes, nextCapacity(column.bytes.length, end))
  }
  column.length = end
  return start
}

/**
 * Take the scores of a record that stores them in its read features (B, Q and
 * q) rather than as an array, returning the offset they start at, or -1 when it
 * has none. CRAM 2.1 written with `no_ref` stores every mapped read this way.
 *
 * `featureStart` and `payloadStart` are where the record's features and their
 * payloads begin in `arena`, whose last record it is.
 */
export function readFeatureQualityScores(
  column: QualityColumn,
  readLength: number,
  arena: ReadFeatureArena,
  featureStart: number,
  payloadStart: number,
) {
  const { codes, pos, num, payloadBytes } = arena
  const newRow = () => new Uint8Array(readLength).fill(DEFAULT_SCORE)
  let scores: Uint8Array | undefined
  let hasScore = false
  let payloadOffset = payloadStart
  for (let i = featureStart; i < arena.length; i++) {
    const code = codes[i]!
    const payloadLength = arena.payloadLengthAt(i)
    if (code === RF_BASE_QUAL || code === RF_QUAL) {
      scores ??= newRow()
      scores[pos[i]!] = num[i]!
      hasScore ||= num[i] !== NO_SCORE
    } else if (code === RF_QUALS) {
      scores ??= newRow()
      for (let j = 0; j < payloadLength; j++) {
        const score = payloadBytes[payloadOffset + j]!
        scores[pos[i]! + j] = score
        hasScore ||= score !== NO_SCORE
      }
    }
    payloadOffset += payloadLength
  }

  // a read with no qualities still gets a feature per base from `no_ref`, all
  // of them 255
  if (scores === undefined || !hasScore) {
    return -1
  }

  const { cursor } = column
  if (cursor !== undefined) {
    // The QS block has no room for a row in read order. Scores already handed
    // out sit before the cursor, so a copy up to there keeps their offsets, and
    // later records are decoded onto the end of it.
    column.length = cursor.bytePosition
    column.bytes = column.bytes.slice(0, column.length)
    column.cursor = undefined
  }
  const start = extend(column, readLength)
  column.bytes.set(scores, start)
  return start
}

/**
 * Release the capacity a growable column over-allocated. Replaces `bytes`, so
 * records pointed at the old array have to be re-pointed afterwards.
 */
export function trimQualityColumn(column: QualityColumn) {
  if (column.cursor === undefined && column.length < column.bytes.length) {
    column.bytes = column.bytes.slice(0, column.length)
  }
}
