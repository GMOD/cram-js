import { expect, test } from 'vitest'

import CraiIndex from '../src/craiIndex.ts'
import { IndexedCramFile } from '../src/index.ts'
import { testDataFile } from './lib/util.ts'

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
