import CramFile from './cramFile/index.ts'
import { type DecodeOptions } from './cramFile/record.ts'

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

    return sliceResults.flat()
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
