# @gmod/cram

[![NPM version](https://img.shields.io/npm/v/@gmod/cram.svg?style=flat-square)](https://npmjs.org/package/@gmod/cram)
![Build Status](https://img.shields.io/github/actions/workflow/status/GMOD/cram-js/publish.yml?branch=main)

Read CRAM files in node or the browser.

- Handles CRAM 2.x and 3.x, `.crai` indexes, and every v3 and v3.1 codec,
  including fqzcomp and tok3.
- The codecs are the htscodecs C library that samtools uses, compiled to
  WebAssembly and inlined in the bundle, so there is no `.wasm` file to serve.
- Browsers need WebAssembly SIMD; see [Browser support](#browser-support).
- Golomb and Golomb-Rice, which only v2 files use, are not implemented.

```bash
npm install @gmod/cram @gmod/range-cache-filehandle @gmod/indexedfasta
```

## Quick start

```js
import { IndexedCramFile, CraiIndex } from '@gmod/cram'
import { IndexedFasta } from '@gmod/indexedfasta'
import { RemoteFileWithRangeCache } from '@gmod/range-cache-filehandle'

const remote = url => new RemoteFileWithRangeCache(url)

const fasta = new IndexedFasta({
  fasta: remote('https://example.com/reference.fa'),
  fai: remote('https://example.com/reference.fa.fai'),
})

const indexedFile = new IndexedCramFile({
  cramFilehandle: remote('https://example.com/file.cram'),
  index: new CraiIndex({
    filehandle: remote('https://example.com/file.cram.crai'),
  }),
  fetchReferenceSequence: (seqId, start, end, refName, opts) =>
    fasta.getSequence(refName, start, end, opts),
})

const records = await indexedFile.getRecordsForRange('chr1', 10000, 20000)

for (const record of records) {
  for (const { code, refPos, bases } of record.getMismatches()) {
    console.log(record.readName, String.fromCharCode(code), refPos, bases)
  }
}
```

[`@gmod/range-cache-filehandle`](https://github.com/GMOD/range-cache-filehandle)
merges the many small HTTP requests a query makes into fewer, and reuses bytes
across queries. `cramUrl` and `CraiIndex({ url })` also work, without that
cache. For local files, pass `cramPath`, `CraiIndex({ path })` and
`IndexedFasta({ path })`.

- Coordinates are 0-based half-open, as in `@gmod/bam`; add 1 for a 1-based
  format such as SAM's `POS`.
- Query a reference by its name in the file's header, such as `chr1`, `1` or
  `CHROMOSOME_I`. A name the file lacks returns `[]`.

## Mismatches

`record.getMismatches()` lists substitutions, insertions, deletions, reference
skips and clips, and `forEachMismatch` passes them to a callback instead. `code`
is a CIGAR char code (88 for `X`).

```js
import { RF_SUBST } from '@gmod/cram'

record.forEachMismatch(
  (code, refPos, length, bases, qual, refBaseCode, clipLength) => {
    if (code === RF_SUBST) {
      console.log(refPos, bases)
    }
  },
  { start: 10000, end: 20000 }, // optional window
)
```

Substitutions need the quick start's `fetchReferenceSequence`, and read `N`
without it. See [Mismatch](docs/api.md#mismatch) for the fields and window, and
[Reference sequence](docs/api.md#reference-sequence) for the callback.

## Records

```js
record.getReadBases() // 'ACGT…', the read sequence
record.getCigarString() // '50M2I48M'
record.getTag('NM') // one auxiliary tag
record.qualityScoreAt(0) // one base quality
record.isReverseComplemented() // the usual SAM flags
```

[docs/api.md](docs/api.md#cramrecord) lists every property and method.

## Header, reference names and cancellation

```js
await indexedFile.cram.getReferenceInfo() // [{ name, length, md5 }, ...]
await indexedFile.cram.getSamHeader() // parsed SAM header
await indexedFile.hasDataForReferenceSequence('chrY') // false if the file has no chrY

const controller = new AbortController()
await indexedFile.getRecordsForRange('chr1', 0, 1_000_000, {
  signal: controller.signal,
})
```

## Performance

In a browser, slices decode on a worker pool by default. Pass
`useSliceWorkerPool: false` to turn it off, or `numSliceWorkers` to set its size
([workers.md](docs/workers.md)). [optimizations.md](docs/optimizations.md)
explains where a query spends its time.

## Browser support

| Browser                  | Minimum version |
| ------------------------ | --------------- |
| Safari, on macOS and iOS | 16.4            |
| Chrome and Edge          | 91              |
| Firefox                  | 89              |

These are the first versions with WebAssembly SIMD, which the decoder requires
since v15. There is no fallback: an older browser rejects the wasm module, so
queries fail. For older browsers, stay on v14.

## Script tag

A standalone browser build puts the same exports on `window.gmodCRAM`, loading
its codec worker from the same directory and decoding in-process without it. The
[example directory](./example) has a working page.

```html
<script src="https://unpkg.com/@gmod/cram/dist/cram-bundle.js"></script>
```

## Docs

- [docs/api.md](docs/api.md): every option, property and method, including
  walking a record's raw read features
- [docs/dataflow.md](docs/dataflow.md): a query from index to records, with
  links to the design docs and ADRs
- [docs/optimizations.md](docs/optimizations.md): why the query path looks the
  way it does, with the measurement behind each choice
- [MIGRATION.md](MIGRATION.md): upgrading from old versions

## Academic use

Written with [NHGRI](http://genome.gov) funding as part of
[JBrowse](http://jbrowse.org). If you use this in a publication, please cite the
most recent JBrowse paper at [jbrowse.org](http://jbrowse.org).

## License

MIT
