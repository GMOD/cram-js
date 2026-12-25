import { expect, test } from 'vitest'

import CraiIndex from '../src/craiIndex.ts'
import { IndexedCramFile } from '../src/index.ts'
import { testDataFile } from './lib/util.ts'

import type { CramRecord } from '../src/index.ts'

// r4 sits on CHROMOSOME_I at 1200 with its mate on CHROMOSOME_V at 501
function openNameFixture() {
  return new IndexedCramFile({
    cramFilehandle: testDataFile('hts-specs/cram/3.0/passed/1000_name.cram'),
    index: new CraiIndex({
      filehandle: testDataFile('hts-specs-1000_name.cram.crai'),
    }),
    useSliceWorkerPool: false,
  })
}

test('pairAcrossChr fetches a mate on another reference whatever its coordinate', async () => {
  const cram = openNameFixture()
  for (const maxInsertSize of [200_000, 500]) {
    const records = await cram.getRecordsForRange(0, 1199, 1200, {
      viewAsPairs: true,
      pairAcrossChr: true,
      maxInsertSize,
    })
    expect(
      records.filter(r => r.readName === 'r4').map(r => r.sequenceId),
    ).toEqual([0, 1])
  }
})

// Four pairs, one slice per end, named after Object.prototype members:
// `samtools view -C --output-fmt-option seqs_per_slice=4 proto_names.sam`
test('viewAsPairs finds the mates of reads named like Object builtins', async () => {
  const cram = new IndexedCramFile({
    cramFilehandle: testDataFile('proto_names.cram'),
    index: new CraiIndex({
      filehandle: testDataFile('proto_names.cram.crai'),
    }),
    useSliceWorkerPool: false,
  })
  const records = await cram.getRecordsForRange(0, 999, 1000, {
    viewAsPairs: true,
  })
  expect(records.map(r => `${r.readName}:${r.start}`).sort()).toEqual([
    '__proto__:149999',
    '__proto__:999',
    'constructor:149999',
    'constructor:999',
    'plain:149999',
    'plain:999',
    'toString:149999',
    'toString:999',
  ])
})

// supplementary_pairs.cram, three slices written with `samtools view -C
// --output-fmt-option no_ref=1 --output-fmt-option seqs_per_slice=6`:
//
// - `own` is a read1 at 1000 with its supplementary alignment at 1100, and its
//   mate at 50000
// - `mates` is a read2 at 1300 with its mate's supplementary alignment at 1200,
//   and its mate at 60000
// - `both` is a whole pair at 1400 and 1500
// - `multi` maps to three places: a primary pair at 70000 and 70100, and pairs
//   of secondaries, each the other's mate, at 2000 and 2100 and at 3000 and 3100
async function supplementaryPairs(start: number, end: number) {
  const cram = new IndexedCramFile({
    cramFilehandle: testDataFile('supplementary_pairs.cram'),
    index: new CraiIndex({
      filehandle: testDataFile('supplementary_pairs.cram.crai'),
    }),
    useSliceWorkerPool: false,
  })
  const inRange = await cram.getRecordsForRange('chr1', start, end)
  const paired = await cram.getRecordsForRange('chr1', start, end, {
    viewAsPairs: true,
  })
  const format = (r: CramRecord) => `${r.readName}:${r.flags}:${r.start}`
  expect(paired.slice(0, inRange.length).map(format)).toEqual(
    inRange.map(format),
  )
  return paired.slice(inRange.length).map(format)
}

test('viewAsPairs finds the mate of a read with a supplementary alignment', async () => {
  expect(await supplementaryPairs(1000, 1600)).toEqual([
    'own:145:50000',
    'mates:97:60000',
  ])
})

test('viewAsPairs takes a secondary alignment as the mate of a secondary', async () => {
  expect(await supplementaryPairs(2000, 2200)).toEqual([])
  // one end of each secondary pair, which are not each other's mate
  expect(await supplementaryPairs(2050, 3050)).toEqual([
    'multi:355:2000',
    'multi:403:3100',
  ])
})

// Every read of archived.cram is a read1 named `test`, so none has a mate there
test('viewAsPairs does not take reads that share a name as mates', async () => {
  const cram = new IndexedCramFile({
    cramFilehandle: testDataFile('igv-js-bug/archived.cram'),
    index: new CraiIndex({
      filehandle: testDataFile('igv-js-bug/archived.cram.crai'),
    }),
    useSliceWorkerPool: false,
  })
  const query = [8, 113_264_857, 113_265_857] as const
  const inRange = await cram.getRecordsForRange(...query)
  expect(inRange.length).toBeGreaterThan(1)
  expect(
    await cram.getRecordsForRange(...query, { viewAsPairs: true }),
  ).toHaveLength(inRange.length)
})
