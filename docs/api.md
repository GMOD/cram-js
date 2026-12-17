# API reference

Every coordinate in this API is 0-based half-open. The [README](../README.md)
has a quick start.

- [`IndexedCramFile`](#indexedcramfile): open a file and query a region
- [`CramFile`](#cramfile): the header and reference names
- [`CraiIndex`](#craiindex)
- [`CramRecord`](#cramrecord): one alignment
- [`Mismatch`](#mismatch): one difference from the reference
- [Read features](#read-features): the raw CRAM encoding
- [Other exports](#other-exports)
- [Errors](#errors)

## `IndexedCramFile`

```js
import { RemoteFileWithRangeCache } from '@gmod/range-cache-filehandle'

const url = 'https://example.com/file.cram'
const indexedFile = new IndexedCramFile({
  cramFilehandle: new RemoteFileWithRangeCache(url),
  index: new CraiIndex({
    filehandle: new RemoteFileWithRangeCache(`${url}.crai`),
  }),
  fetchReferenceSequence: (seqId, start, end, refName, opts) =>
    fasta.getSequence(refName, start, end, opts),
})
```

### Options

| Option                   | Default                       | Description                                                                                       |
| ------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------- |
| `cramUrl`                |                               | URL of the CRAM file                                                                              |
| `cramPath`               |                               | local path of the CRAM file                                                                       |
| `cramFilehandle`         |                               | a [generic-filehandle2](https://github.com/GMOD/generic-filehandle2) handle                       |
| `index`                  |                               | required: a `CraiIndex`, or an object with `getEntriesForRange` and `hasDataForReferenceSequence` |
| `cram`                   |                               | an existing `CramFile`, in place of the three options above                                       |
| `fetchReferenceSequence` |                               | returns reference bases; see [Reference sequence](#reference-sequence)                            |
| `checkSequenceMD5`       | `false`                       | verify each slice's reference MD5 against the bases the callback returns                          |
| `validateChecksums`      | `false`                       | check the CRC32 of every block and container                                                      |
| `maxCacheBytes`          | 1 GB                          | bytes of decoded slices to keep; see [Cache](#cache)                                              |
| `cacheIdleTimeoutMs`     | 3 minutes                     | drop a slice nothing has read for this long; `0` disables                                         |
| `cacheBudget`            |                               | a budget shared with other files, so `maxCacheBytes` bounds their total                           |
| `useSliceWorkerPool`     | `true`                        | decode slices on a worker pool in a browser; see [workers.md](workers.md)                         |
| `numSliceWorkers`        | `min(hardwareConcurrency, 4)` | size of the worker pool                                                                           |
| `recordClass`            | `CramRecord`                  | a `CramRecord` subclass to return from queries; see [recordClass](#recordclass)                   |

Pass one of `cramUrl`, `cramPath` and `cramFilehandle`. For a remote file, we
recommend a `cramFilehandle` from
[`@gmod/range-cache-filehandle`](https://github.com/GMOD/range-cache-filehandle),
which merges nearby reads into one request and caches the bytes. `cramUrl` opens
a plain `RemoteFile`, which sends each read as a separate request.

### Methods

| Method                                           | Returns                 | Description                                                     |
| ------------------------------------------------ | ----------------------- | --------------------------------------------------------------- |
| `getRecordsForRange(refName, start, end, opts?)` | `Promise<CramRecord[]>` | records overlapping the range; `[]` for a name the file lacks   |
| `hasDataForReferenceSequence(refName, opts?)`    | `Promise<boolean>`      | whether the index has any slice for the reference               |
| `clearFeatureCache()`                            |                         | drop every decoded slice now, for a consumer done with the file |
| `cram`                                           | `CramFile`              | the underlying [`CramFile`](#cramfile)                          |

`refName` is the name in the file's header, such as `chr1`. `getRecordsForRange`
and `hasDataForReferenceSequence` also accept the numeric reference id; see
[Reference ids](#reference-ids).

`getRecordsForRange` options:

| Option          | Default  | Description                                                              |
| --------------- | -------- | ------------------------------------------------------------------------ |
| `signal`        |          | an `AbortSignal`; see [Cancelling a query](#cancelling-a-query)          |
| `onProgress`    |          | `(bytesDownloaded, totalBytes) => void`, called as each slice is fetched |
| `decodeTags`    | `true`   | `false` skips decoding auxiliary tags, and `tags` is then empty          |
| `viewAsPairs`   | `false`  | also fetch the mate of each read whose mate lies outside the range       |
| `pairAcrossChr` | `false`  | with `viewAsPairs`, also fetch mates on other references                 |
| `maxInsertSize` | `200000` | with `viewAsPairs`, skip mates on the same reference farther than this   |

### Reference sequence

CRAM stores each read as its differences from the reference, so decoding a
read's bases takes the reference sequence. `fetchReferenceSequence` receives
`(seqId, start, end, refName, { signal })` and returns the `end - start` bases
of that range.

- A longer string throws, and a non-empty shorter one is padded with `N`.
- Return `undefined` or `''` when the reference is unavailable, such as a name
  the FASTA lacks.
- `refName` is `undefined` only for a file with no `@SQ` lines.

The range is the slice's span clamped to the `@SQ` length, not the query's, so a
remote source sees requests of megabase size. With `checkSequenceMD5`, anything
but exactly that many bases, `undefined` included, throws `CramArgumentError`.

Without the callback:

- Records have positions, CIGAR strings, and the type and length of each
  difference, but no bases, and the mismatch methods give each substitution the
  base `N`.
- A file written with `embed_ref=1` decodes fully.
- A file written with `no_ref` decodes fully too: it stores every base, and
  reads against `N` wherever the callback has no sequence.

### Reference ids

CRAM numbers each reference by the position of its `@SQ` line in the header, and
`record.sequenceId` holds that number.
`cram.getReferenceName(record.sequenceId)` returns the name.

Unplaced reads have a `sequenceId` and `start` of `-1` and no name, so you query
them by number, starting at `-1`:

```js
await indexedFile.getRecordsForRange(-1, -1, end)
```

An unmapped read placed at its mate's position has the mate's `sequenceId` and
`start`, so `getRecordsForRange` returns it for a range that covers that
position.

### Cancelling a query

```js
const controller = new AbortController()
const records = indexedFile.getRecordsForRange('chr1', 1000, 2000, {
  signal: controller.signal,
})
controller.abort() // `records` rejects with an AbortError
```

On abort, the query stops decoding and rejects. A filehandle that supports
signals, such as `RemoteFile`, also cancels its request in flight.

Concurrent queries share slice decodes and the header read, and the library
cancels a shared read only when every query waiting on it has aborted, so
aborting one query leaves the others running, and a query without a signal keeps
a shared decode running for all of them. Pass the signal on every query; the
library also passes it to `fetchReferenceSequence`
([ADR 0003](adr/0003-abortsignal-on-the-read-path.md)).

### Cache

The library keeps decoded slices so that a later query over the same region
skips the decode. `maxCacheBytes` bounds the bytes the cache keeps, not peak
memory, because slices that a query is still using do not count toward it. Size
it to hold several queries, because a cache smaller than one query's slices
evicts each slice before the next query can reuse it.
[memory.md](memory.md#the-slice-cache) has the details.

The library checks `maxCacheBytes` only when a decode finishes, so while the
file sits idle it frees memory only when `cacheIdleTimeoutMs` expires.

### `recordClass`

Queries return instances of this `CramRecord` subclass instead of `CramRecord`,
so a consumer can add methods to the record instead of wrapping it. The library
constructs it as `new MyFeature(slice, index)`, the same arguments the record's
`slice` and `index` properties hold. `@gmod/bam` takes the same option.

```js
class MyFeature extends CramRecord {
  get name() {
    return this.readName
  }
}
new IndexedCramFile({ ...options, recordClass: MyFeature })
```

## `CramFile`

`indexedFile.cram`, or `new CramFile({ url, path, filehandle })` to read a
header without an index. Each method takes an optional `{ signal }`.

| Method                 | Returns                                      | Description                                 |
| ---------------------- | -------------------------------------------- | ------------------------------------------- |
| `getReferenceInfo()`   | `Promise<{ name, length, md5? }[]>`          | the `@SQ` lines, in header order            |
| `getReferenceName(id)` | `Promise<string \| undefined>`               | the name for a numeric reference id         |
| `getReferenceId(name)` | `Promise<number>`                            | the numeric id for a name; throws if absent |
| `getSamHeader()`       | `Promise<{ tag, data: { tag, value }[] }[]>` | the parsed SAM header                       |
| `getHeaderText()`      | `Promise<string \| undefined>`               | the SAM header text                         |

## `CraiIndex`

`new CraiIndex({ url })`, or `{ path }` or `{ filehandle }`. Both methods take a
numeric reference id and an optional `{ signal }`.

| Method                                  | Returns            | Description                            |
| --------------------------------------- | ------------------ | -------------------------------------- |
| `getEntriesForRange(seqId, start, end)` | `Promise<Slice[]>` | the `.crai` entries for the range      |
| `hasDataForReferenceSequence(seqId)`    | `Promise<boolean>` | whether the index has any slice for it |

## `CramRecord`

### Properties

| Property                      | Type                              | Description                                                                         |
| ----------------------------- | --------------------------------- | ----------------------------------------------------------------------------------- |
| `readName`                    | `string`                          | read name                                                                           |
| `sequenceId`                  | `number`                          | numeric reference id; `-1` for an unplaced read                                     |
| `start`                       | `number`                          | 0-based start; `-1` for an unplaced read                                            |
| `end`                         | `number`                          | 0-based exclusive end, at least `start + 1`                                         |
| `lengthOnRef`                 | `number \| undefined`             | reference bases the alignment covers; `undefined` when unmapped                     |
| `mappingQuality`              | `number \| undefined`             | mapping quality                                                                     |
| `flags`                       | `number`                          | SAM flags; see [Flag methods](#flag-methods)                                        |
| `cramFlags`                   | `number`                          | CRAM compression flags; see the CRAM-specific [flag methods](#flag-methods)         |
| `readLength`                  | `number`                          | read length in bases                                                                |
| `readGroupId`                 | `number`                          | index of the read's `@RG` line; `-1` for none                                       |
| `uniqueId`                    | `number`                          | an id unique to the record within the file                                          |
| `nextSequenceId`, `nextStart` | `number`                          | position of the next segment (SAM `RNEXT`, `PNEXT`); test `hasNextPosition()` first |
| `templateLength`              | `number \| undefined`             | template length (SAM `TLEN`), computed when the mate is in the same slice           |
| `templateSize`                | `number \| undefined`             | template length as the file stores it, when the mate is elsewhere                   |
| `qualityScores`               | `Uint8Array \| null \| undefined` | base qualities; `null` for `*`, `undefined` when the file has none                  |
| `tags`                        | `object`                          | every auxiliary tag; `getTag(name)` is faster for one                               |
| `readFeatures`                | `ReadFeature[] \| undefined`      | the raw CRAM encoding; see [Read features](#read-features)                          |
| `slice`, `index`              | `DecodedSlice`, `number`          | the decoded slice the record reads from, and its position in it                     |

`qualityScores` and `readFeatures` build a new array on every access, so read
them into a local variable instead of accessing them in a loop.

### Methods

| Method                             | Returns                  | Description                                                     |
| ---------------------------------- | ------------------------ | --------------------------------------------------------------- |
| `getReadBases()`                   | `string \| undefined`    | the read sequence; `undefined` for a record with no bases       |
| `getCigarString()`                 | `string`                 | CIGAR, such as `50M2I48M`; `*` for an unmapped read             |
| `getMismatches(opts?)`             | `Mismatch[]`             | each difference from the reference; see [`Mismatch`](#mismatch) |
| `getTag(name)`                     | tag value or `undefined` | one auxiliary tag                                               |
| `qualityScoreAt(pos)`              | `number`                 | quality at a 0-based read position; `-1` when the file has none |
| `getLeadingClipLength()`           | `number`                 | bases clipped at the start of the alignment, H and S together   |
| `getTrailingClipLength()`          | `number`                 | bases clipped at the end of the alignment, S and H together     |
| `getPairOrientation()`             | `string \| undefined`    | `F1R2`-style orientation; `undefined` for an unpaired read      |
| `forEachCigarOp(callback)`         |                          | the CIGAR, one operation at a time                              |
| `forEachMismatch(callback, opts?)` |                          | the differences, one at a time                                  |
| `toJSON()`                         | object                   | the record as a plain object                                    |

`getReadBases()` and the base fields of the mismatch methods need the reference
bases, from `fetchReferenceSequence` or embedded in the file. The CIGAR methods
do not.

`getPairOrientation()` names the mate whose 5' end is leftmost first, and both
mates of a pair give the same string. Opposite-strand mates on one reference
starting closer than `readLength` are led by the forward one, so the pair of a
fragment shorter than its reads is `F1R2` or `F2R1`; the leftmost start leads
every other pair, read1 a tie or an unknown mate, and the lower sequence id a
pair on two references. `templateLength` is not read. It is the rule
`@gmod/bam`'s `pair_orientation` follows.

`getMismatches` and `forEachMismatch` take `{ start, end, origin }`, all
optional:

- `start` and `end` are a reference range that limits the result to the
  differences touching it.
- Positions are reported relative to `origin`, which defaults to 0, so
  `origin: record.start` gives positions relative to the read. `start` and `end`
  stay reference coordinates either way.

### Without allocating

`forEachCigarOp` and `forEachMismatch` call your function once per operation or
difference instead of building an array or string, for consumers that walk many
records.

```js
record.forEachCigarOp((op, length) => {
  // op is CIGAR_MATCH, CIGAR_INS, CIGAR_DEL, ... (SAM's numbering),
  // so (length << 4) | op is BAM's packed form
})

record.forEachMismatch(
  (code, refPos, length, bases, qual, refBaseCode, clipLength) => {},
  { start, end },
)
```

The storage behind tags, qualities and read features is one array per slice, and
these properties read it directly:

| Property                                                   | Contents                                             |
| ---------------------------------------------------------- | ---------------------------------------------------- |
| `qualityColumn`, `qualityStart`                            | every quality in the slice, and this record's offset |
| `tagColumn`, `tagStart`, `tagCount`                        | every tag in the slice, and this record's slots      |
| `readFeatureArena`, `readFeatureStart`, `readFeatureCount` | every read feature in the slice, and this record's   |

Reading `readFeatureArena` instead of `readFeatures` measured 3.7x faster on a
long-read slice.

[memory.md](memory.md) explains the layout, and the ADRs
[0006](adr/0006-cigar-as-a-callback-walk.md) and
[0008](adr/0008-emit-into-the-consumers-callback.md) record the measurements
behind the callbacks.

### Flag methods

Each returns a `boolean`.

| Method                        | True when                                            |
| ----------------------------- | ---------------------------------------------------- |
| `isPaired()`                  | the read is paired                                   |
| `isProperlyPaired()`          | both segments mapped as a proper pair                |
| `isSegmentUnmapped()`         | this read did not map                                |
| `isMateUnmapped()`            | the mate did not map                                 |
| `isReverseComplemented()`     | the read mapped to the reverse strand                |
| `isMateReverseComplemented()` | the mate mapped to the reverse strand                |
| `isRead1()`, `isRead2()`      | the read is the first or second segment              |
| `isSecondary()`               | the alignment is secondary                           |
| `isSupplementary()`           | the alignment is supplementary                       |
| `isFailedQc()`                | the read failed quality control                      |
| `isDuplicate()`               | the read is a PCR or optical duplicate               |
| `hasNextPosition()`           | the file records the next segment's position         |
| `isDetached()`                | CRAM: the record stores its mate information itself  |
| `hasMateDownStream()`         | CRAM: the mate is later in the same slice            |
| `isPreservingQualityScores()` | CRAM: the file kept per-base qualities for this read |
| `isUnknownBases()`            | CRAM: the file stored no bases for this read         |

## `Mismatch`

`getMismatches()` returns these, and `forEachMismatch` passes the same fields as
arguments, in this order.

| Field         | Description                                                                           |
| ------------- | ------------------------------------------------------------------------------------- |
| `code`        | char code of `X` substitution, `I` insertion, `D` deletion, `N` skip, `S` or `H` clip |
| `refPos`      | 0-based reference position                                                            |
| `length`      | reference bases covered: 1 for `X`, the length for `D` and `N`, else 0                |
| `bases`       | the substituted or inserted bases                                                     |
| `qual`        | quality of a substituted base, or `-1`                                                |
| `refBaseCode` | char code of the reference base a substitution replaces, or `0` when unknown          |
| `clipLength`  | read bases consumed by an insertion or clip, else 0                                   |

The package exports `RF_SUBST`, `RF_INSERTION` and the other `RF_*` constants to
compare against `code`. Without a reference, each `X` reports `bases` of `N` and
`refBaseCode` of `0`.

## Read features

A CRAM record stores a list of _read features_ instead of an aligned sequence:
the read's differences from the reference, plus quality (`q`, `Q`) and padding
(`P`) entries. `record.readFeatures` returns the list, and `getReadBases()`,
`getCigarString()` and `getMismatches()` are reconstructed from it.

### What `getMismatches()` covers

`getMismatches()` already reports every feature that represents a difference
from the reference: substitutions, insertions (under either encoding),
deletions, reference skips, and soft and hard clips (see
[`Mismatch`](#mismatch)).

`B` and `b` store bases verbatim rather than as substitutions, and
`getMismatches()` still reports each of their bases that disagrees with the
reference as a substitution. That comparison needs a reference, so with no
`fetchReferenceSequence` it reports nothing at all for them.

The mismatch functions deliberately leave out two kinds of feature, because
neither is a difference:

| Code     | Contents                                           |
| -------- | -------------------------------------------------- |
| `q`, `Q` | quality scores, with no alignment information      |
| `P`      | padding, which consumes neither read nor reference |

### Walking the list

Each of these has caused a bug in a consumer that walked the features:

- `i` and `I` are both insertions, and they store their payload differently.
- A run of `i` features is _one_ insertion, not several.
- `b` holds a run of bases that align as CIGAR matches, but they are not all
  matches. htslib writes `b` only when encoding with no reference
  (`samtools view --output-fmt-option no_ref`, and every CRAM `samtools depad`
  writes), so the writer computed no substitutions and the run covers real ones.
  Diff it against a reference yourself, as `getMismatches()` does.
- `q` and `Q` hold only quality. Their `refPos` isn't an alignment position, so
  a positional walk has to skip them. `RF_POSITIONAL[code]` is 0 for exactly
  those two.
- An `X` feature's `data` is an index into the container's substitution matrix,
  not a base.

### Fields

Each entry in `record.readFeatures` (CRAM spec §10.2) has:

- `code` — feature type, one of `bqBXIDiQNSPH`
- `pos` — read position (0-based)
- `refPos` — reference position (0-based); for `q` and `Q` it is derived from a
  read position the reference never reaches, and can point backwards into an
  insertion
- `data` — the payload, which differs per code (see below)
- `ref` / `sub` — reference and substituted base, for code `X` only, set only
  when `fetchReferenceSequence` is configured

#### `data` by feature code

| Code(s)            | `data`                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `I`, `S`, `b`, `i` | the inserted, clipped or verbatim bases, as a string. That includes `i`, which is a single-base insertion and does store its base |
| `D`, `N`, `H`, `P` | the deleted, skipped, clipped or padded length, as a number                                                                       |
| `Q`                | the quality score                                                                                                                 |
| `q`                | an array of quality scores                                                                                                        |
| `B`                | `[base, quality]`                                                                                                                 |
| `X`                | an index into the container's substitution matrix, **not** a base                                                                 |

## Other exports

### Constants

| Export                                                                                                                                                                      | Description                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `CIGAR_MATCH`, `CIGAR_INS`, `CIGAR_DEL`, `CIGAR_REF_SKIP`, `CIGAR_SOFT_CLIP`, `CIGAR_HARD_CLIP`, `CIGAR_PAD`, `CIGAR_EQUAL`, `CIGAR_DIFF`                                   | the `op` values `forEachCigarOp` passes, numbered 0 to 8 as in BAM                                               |
| `CIGAR_OP_CHARS`                                                                                                                                                            | `'MIDNSHP=X'`, so `CIGAR_OP_CHARS[op]` is the op's letter                                                        |
| `RF_SUBST`, `RF_INSERTION`, `RF_DELETION`, `RF_REF_SKIP`, `RF_SOFT_CLIP`, `RF_HARD_CLIP`, `RF_PADDING`, `RF_INSERT_BASE`, `RF_BASES`, `RF_BASE_QUAL`, `RF_QUAL`, `RF_QUALS` | read-feature codes, as the char code of each CRAM code letter; see [Read features](#read-features)               |
| `RF_POSITIONAL`                                                                                                                                                             | a table indexed by read-feature code: 1 where the feature's `refPos` is an alignment position, 0 for `q` and `Q` |
| `TAG_NUMBER`, `TAG_CHAR`, `TAG_STRING`, `TAG_ARRAY`                                                                                                                         | the kinds of value a `TagColumn` stores                                                                          |
| `NEXT_UNKNOWN`                                                                                                                                                              | the `nextSequenceId` of a record whose file does not locate the next segment                                     |
| `DEFAULT_MAX_CACHE_BYTES`, `DEFAULT_CACHE_IDLE_TIMEOUT_MS`                                                                                                                  | the defaults of `maxCacheBytes` and `cacheIdleTimeoutMs`                                                         |

### Classes and functions

| Export                            | Description                                                                                         |
| --------------------------------- | --------------------------------------------------------------------------------------------------- |
| `DecodedSlice`                    | the columns of one decoded slice; see [memory.md](memory.md)                                        |
| `ReadFeatureArena`                | the read-feature columns of a slice, which `readFeatureArena` returns                               |
| `TagColumn`                       | the tag columns of a slice, which `tagColumn` returns                                               |
| `arenaFromReadFeatures(features)` | builds a one-record `ReadFeatureArena` from `ReadFeature` objects, for synthesized records          |
| `getSharedSliceWorkerPool(n?)`    | the shared worker pool, created on first use; resolves to `undefined` where workers are unavailable |
| `createSliceWorkerPool(n?, url?)` | a separate pool of `n` workers; rejects where workers are unavailable                               |
| `destroySharedSliceWorkerPool()`  | terminates the shared pool's workers                                                                |

### Types

| Export                                | Description                                                           |
| ------------------------------------- | --------------------------------------------------------------------- |
| `SeqFetch`                            | the type of `fetchReferenceSequence`                                  |
| `ReferenceInfo`                       | one entry of `getReferenceInfo()`                                     |
| `BaseOpts`, `ReadOpts`, `IndexOpts`   | the options objects that take `signal`; `ReadOpts` takes nothing else |
| `MismatchCallback`, `MismatchOptions` | the callback and options of `forEachMismatch`                         |
| `CigarCallback`                       | the callback of `forEachCigarOp`                                      |
| `TagValue`                            | a tag's value: a string, a number, an array of numbers or `undefined` |
| `RefRegion`                           | a stretch of reference bases, as `{ start, end, seq }`                |
| `Slice`                               | one `.crai` entry, as `getEntriesForRange` returns it                 |
| `CramRecordClass`                     | the type of `recordClass`                                             |
| `CramSliceWorkerPool`                 | the type of a worker pool                                             |

## Errors

Every error the library raises extends `CramError`. A network or filehandle
failure arrives as whatever the filehandle threw.

| Class                    | Raised for                                      |
| ------------------------ | ----------------------------------------------- |
| `CramMalformedError`     | malformed file data                             |
| `CramBufferOverrunError` | a read past the end of a block, from truncation |
| `CramUnimplementedError` | a part of the spec this library does not handle |
| `CramArgumentError`      | an invalid argument                             |
