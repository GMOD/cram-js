import Constants from './cramFile/constants.ts'
import CramFile from './cramFile/index.ts'
import { type DecodeOptions } from './cramFile/record.ts'
import { CramMalformedError } from './errors.ts'

import type { IndexOpts, Slice } from './craiIndex.ts'
import type CramContainer from './cramFile/container/index.ts'
import type { CramFileOptions } from './cramFile/file.ts'
import type CramRecord from './cramFile/record.ts'
import type { BaseOpts, ReadOpts } from './opts.ts'
import type { GenericFilehandle } from 'generic-filehandle2'

export interface CramFileSource {
  cramFilehandle?: GenericFilehandle
  cramUrl?: string
  cramPath?: string
}

function requireReadName(record: CramRecord): string {
  const name = record.readName
  if (name === undefined) {
    throw new CramMalformedError('readName undefined')
  }
  return name
}

const ENDS = Constants.BAM_FREAD1 | Constants.BAM_FREAD2
const NOT_PRIMARY = Constants.BAM_FSECONDARY | Constants.BAM_FSUPPLEMENTARY

// Which end of a pair an alignment is and where it starts, as one number
function endAt(end: number, start: number) {
  return start * 256 + end
}

function addToSet(sets: Map<string, Set<number>>, name: string, value: number) {
  const set = sets.get(name)
  if (set) {
    set.add(value)
  } else {
    sets.set(name, new Set([value]))
  }
}

/** where a slice is, as a `.crai` entry records it */
interface SliceLocation {
  containerStart: number
  sliceStart: number
  sliceBytes: number
  /** where the index says the slice's reads lie; see `CramContainer.getSlice` */
  seqId?: number
  start?: number
  span?: number
}

/**
 * `entries` with each slice once, under its first entry. The index lists a
 * multi-reference slice once per run of reads on one reference, so a slice that
 * alternates between references has several entries for the same one.
 */
function uniqueSlices(entries: Slice[]) {
  const slices = new Map<string, Slice>()
  for (const entry of entries) {
    const key = `${entry.containerStart}:${entry.sliceStart}:${entry.sliceBytes}`
    if (!slices.has(key)) {
      slices.set(key, entry)
    }
  }
  return [...slices.values()]
}

export interface CramIndexLike {
  getEntriesForRange: (
    seqId: number,
    start: number,
    end: number,
    opts?: IndexOpts,
  ) => Promise<Slice[]>
  hasDataForReferenceSequence: (
    seqId: number,
    opts?: IndexOpts,
  ) => Promise<boolean>
}

export type IndexedCramFileArgs<T extends CramRecord = CramRecord> = {
  index: CramIndexLike
} & (
  | { cram: CramFile<T> }
  | ({ cram?: undefined } & CramFileSource & CramFileOptions<T>)
)

export default class IndexedCramFile<T extends CramRecord = CramRecord> {
  public cram: CramFile<T>
  public index: CramIndexLike
  private refIds?: Map<string, number>

  /**
   * @param args.index an object supporting
   * `getEntriesForRange(seqId, start, end)`, normally a {@link CraiIndex}.
   *
   * @param args.cram a pre-constructed `CramFile`. If omitted, give one of
   * `cramFilehandle` / `cramUrl` / `cramPath` and any of
   * {@link CramFileOptions} — `fetchReferenceSequence`, the cache settings,
   * `useSliceWorkerPool`, and the rest — which are forwarded to the `CramFile`
   * this builds. Those options are documented on {@link CramFileOptions}
   * itself; they used to be re-documented here, next to a constructor that
   * re-listed them, and both copies drifted from the real set.
   */
  constructor(args: IndexedCramFileArgs<T>) {
    if (args.cram) {
      this.cram = args.cram
    } else {
      // Everything that is not the source is forwarded as a group rather than
      // field by field. The field-by-field version is what dropped
      // `useSliceWorkerPool` and `numSliceWorkers` in 13.1.0 — they were
      // documented, and unreachable through this class, which is the only entry
      // point most consumers use. `index` and `cram` come off so what reaches
      // CramFile is exactly its own options.
      const { cramUrl, cramPath, cramFilehandle, index, cram, ...options } =
        args
      this.cram = new CramFile({
        ...options,
        url: cramUrl,
        path: cramPath,
        filehandle: cramFilehandle,
      })
    }

    this.index = args.index
  }

  /**
   * Drops every decoded slice held by the feature cache. For a consumer that
   * knows it is finished with this file — a closed track — rather than waiting
   * out `cacheIdleTimeoutMs`.
   */
  clearFeatureCache() {
    this.cram.clearFeatureCache()
  }

  /**
   * @param refNameOrId the reference's `@SQ` `SN`, or its numeric ID. A name
   * that is not in the header has no records, as in `@gmod/bam` and
   * `@gmod/tabix`.
   * @param start start of the range of interest. 0-based half-open coordinates.
   * @param end end of the range of interest. 0-based half-open coordinates.
   */
  async getRecordsForRange(
    refNameOrId: string | number,
    start: number,
    end: number,
    opts: {
      viewAsPairs?: boolean
      pairAcrossChr?: boolean
      maxInsertSize?: number
      /**
       * Called as the slices covering the query are fetched and decoded, with
       * cumulative processed bytes and the total to fetch. Reported at slice
       * granularity (one tick per slice, including instant ticks for cached
       * slices) since slice byte sizes are known up front from the index. Lets
       * callers render a determinate progress bar.
       */
      onProgress?: (bytesDownloaded: number, totalBytes?: number) => void
    } & DecodeOptions &
      BaseOpts = {},
  ) {
    const viewAsPairs = opts.viewAsPairs ?? false
    const pairAcrossChr = opts.pairAcrossChr ?? false
    const maxInsertSize = opts.maxInsertSize ?? 200000
    const onProgress = opts.onProgress
    const signal = opts.signal
    signal?.throwIfAborted()
    const seq = await this.resolveRefId(refNameOrId, { signal })
    if (seq === undefined) {
      return []
    }

    // the .crai index downloads lazily here on first query; thread onProgress so
    // its download streams under the same bar, ahead of the slice data below
    const slices = uniqueSlices(
      await this.index.getEntriesForRange(seq, start, end, {
        onProgress,
        signal,
      }),
    )

    let totalBytes = 0
    for (const slice of slices) {
      totalBytes += slice.sliceBytes
    }
    let downloadedBytes = 0
    onProgress?.(0, totalBytes)

    // A CRAM packs several slices per container, so without this every slice of
    // a query re-read its container's header and compression header block: on
    // ce#1000, 149 slices across ~30 containers meant 456 of 1001 filehandle
    // reads were exact duplicates of another read in the same query.
    //
    // Scoped to this one query, so the containers are released with it: the map
    // has no bound, and a file-level one would grow with every region visited.
    const containers = new Map<number, CramContainer<T>>()

    const sliceResults = await Promise.all(
      slices.map(entry =>
        this.sliceFor(entry, containers)
          // opts is a superset of DecodeOptions; the slice resolves the
          // defaults per key so passing it straight through is safe
          .getRecordsOverlapping(seq, start, end, opts)
          .then(records => {
            downloadedBytes += entry.sliceBytes
            onProgress?.(downloadedBytes, totalBytes)
            return records
          }),
      ),
    )

    let ret: T[] = sliceResults.flat()
    if (viewAsPairs) {
      const readNameCounts = new Map<string, number>()
      // which of read1 and read2 a name's primary alignments held are
      const primaryEnds = new Map<string, number>()
      // the secondary alignments held, by name
      const secondaries = new Map<string, Set<number>>()
      const seenUniqueIds = new Set<number>()
      for (const read of ret) {
        const name = requireReadName(read)
        readNameCounts.set(name, (readNameCounts.get(name) ?? 0) + 1)
        const end = read.flags & ENDS
        const kind = read.flags & NOT_PRIMARY
        if (kind === 0) {
          primaryEnds.set(name, (primaryEnds.get(name) ?? 0) | end)
        } else if (kind === Constants.BAM_FSECONDARY) {
          addToSet(secondaries, name, endAt(end, read.start))
        }
        seenUniqueIds.add(read.uniqueId)
      }
      // A name can have several records and still lack a mate: a supplementary
      // alignment beside its own primary one, or beside the mate's. The mate is
      // the other end's primary alignment or, for a secondary alignment of a
      // pair that maps to several places, the secondary one at the mate
      // position. A read that does not say which end it is has a mate if another
      // record has its name.
      //
      // SYNC: ~/src/gmod/bam-js/src/bamFile.ts fetchPairs
      const isMateMissing = (name: string, mateEnd: number, read: T) =>
        (mateEnd === Constants.BAM_FREAD1 ||
          mateEnd === Constants.BAM_FREAD2) &&
        !((primaryEnds.get(name) ?? 0) & mateEnd) &&
        !(
          read.isSecondary() &&
          read.nextSequenceId === seq &&
          secondaries.get(name)?.has(endAt(mateEnd, read.nextStart))
        )
      // The mates to accept for a name with several records. Any record will do
      // for a name with one, but reads that all share a name would bring in each
      // other.
      const wanted = new Map<string, Set<number>>()
      const matePromises = []
      for (const cramRecord of ret) {
        const name = requireReadName(cramRecord)
        const alone = readNameCounts.get(name) === 1
        const mateEnd = ENDS - (cramRecord.flags & ENDS)
        if (
          (alone || isMateMissing(name, mateEnd, cramRecord)) &&
          cramRecord.hasNextPosition() &&
          (cramRecord.nextSequenceId === seq
            ? Math.abs(cramRecord.start - cramRecord.nextStart) < maxInsertSize
            : pairAcrossChr)
        ) {
          if (!alone) {
            addToSet(wanted, name, endAt(mateEnd, cramRecord.nextStart))
          }
          matePromises.push(
            this.index.getEntriesForRange(
              cramRecord.nextSequenceId,
              cramRecord.nextStart,
              cramRecord.nextStart + 1,
              { signal },
            ),
          )
        }
      }
      const mateBlocks = await Promise.all(matePromises)
      const mateFeatPromises = uniqueSlices(mateBlocks.flat()).map(c =>
        // `opts`, not just the signal: a mate slice decodes under the same
        // options as the rest of the query. `{ signal }` gave the mates tags a
        // caller had declined, and since `decodeTags` is part of the slice cache
        // key, decoded and cached a slice the pass above already had
        this.getRecordsInSlice(c, () => true, opts, containers).then(feats => {
          const mateRecs = []
          for (const feature of feats) {
            const name = requireReadName(feature)
            if (
              !seenUniqueIds.has(feature.uniqueId) &&
              (readNameCounts.get(name) === 1 ||
                wanted
                  .get(name)
                  ?.has(endAt(feature.flags & ENDS, feature.start)))
            ) {
              mateRecs.push(feature)
            }
          }
          return mateRecs
        }),
      )
      const newMateFeats = await Promise.all(mateFeatPromises)
      ret = ret.concat(newMateFeats.flat())
    }
    return ret
  }

  getRecordsInSlice(
    entry: SliceLocation,
    filterFunction: (r: T) => boolean,
    decodeOptions?: DecodeOptions & BaseOpts,
    /**
     * Containers already built for the query this call belongs to, so that
     * slices sharing a container share its header reads. Nothing evicts from
     * the map, so drop it with the query. Omitting it is correct, just one
     * container's worth of re-reading per slice.
     */
    containers?: Map<number, CramContainer<T>>,
  ) {
    return this.sliceFor(entry, containers).getRecords(
      filterFunction,
      decodeOptions,
    )
  }

  private sliceFor(
    {
      containerStart,
      sliceStart,
      sliceBytes,
      seqId,
      start,
      span,
    }: SliceLocation,
    containers?: Map<number, CramContainer<T>>,
  ) {
    let container = containers?.get(containerStart)
    if (!container) {
      container = this.cram.getContainerAtPosition(containerStart)
      containers?.set(containerStart, container)
    }
    return container.getSlice(
      sliceStart,
      sliceBytes,
      seqId === undefined || start === undefined || span === undefined
        ? undefined
        : { seqId, start, end: start + span },
    )
  }

  /**
   * Whether the index has any slice for the reference, given as its `@SQ` `SN`
   * or numeric ID. False for a name that is not in the header.
   */
  async hasDataForReferenceSequence(
    refNameOrId: string | number,
    opts?: IndexOpts,
  ) {
    const seqId = await this.resolveRefId(refNameOrId, { signal: opts?.signal })
    return (
      seqId !== undefined && this.index.hasDataForReferenceSequence(seqId, opts)
    )
  }

  private async resolveRefId(refNameOrId: string | number, opts?: ReadOpts) {
    if (typeof refNameOrId === 'number') {
      return refNameOrId
    }
    const refs = await this.cram.getReferenceInfo(opts)
    if (!this.refIds) {
      this.refIds = new Map()
      for (const [refId, { name }] of refs.entries()) {
        if (!this.refIds.has(name)) {
          this.refIds.set(name, refId)
        }
      }
    }
    return this.refIds.get(refNameOrId)
  }
}
