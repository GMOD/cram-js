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
