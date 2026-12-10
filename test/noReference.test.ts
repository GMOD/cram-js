import { readFileSync } from 'node:fs'

import { expect, test } from 'vitest'

import { CraiIndex, IndexedCramFile } from '../src/index.ts'
import { testDataFile } from './lib/util.ts'

test('a CRAM written without a reference returns its bases with no fetchReferenceSequence', async () => {
  const name = 'ce#1000.noref.cram'
  const cram = new IndexedCramFile({
    cramFilehandle: testDataFile(name),
    index: new CraiIndex({ filehandle: testDataFile(`${name}.crai`) }),
    useSliceWorkerPool: false,
  })
  const expected = readFileSync('test/data/ce#1000.tmp.cram.sam_', 'utf8')
    .split('\n')
    .filter(line => line && !line.startsWith('@'))
    .map(line => line.split('\t')[9])

  const records = await cram.getRecordsForRange(0, 0, Infinity)

  expect(records.map(r => r.getReadBases())).toEqual(expected)
})
