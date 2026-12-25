import { expect, test } from 'vitest'

import CraiIndex from '../src/craiIndex.ts'
import { IndexedCramFile } from '../src/index.ts'
import { testDataFile } from './lib/util.ts'

// Two multi-reference slices whose reads alternate between references A and B
// and unplaced, so `samtools index` lists the first slice 12 times and the
// second 6. `twin` is two records alike in every field. The index is not named
// interleaved.cram.crai because samtools' own region queries miss reads in a
// file like this, so samtoolsAgreement.test.ts cannot use it.
function openInterleaved() {
  return new IndexedCramFile({
    cramFilehandle: testDataFile('interleaved.cram'),
    index: new CraiIndex({ filehandle: testDataFile('interleaved.crai') }),
    useSliceWorkerPool: false,
  })
}

type QueryOpts = Parameters<IndexedCramFile['getRecordsForRange']>[3]

async function query(
  ref: string | number,
  start: number,
  end: number,
  opts?: QueryOpts,
) {
  const records = await openInterleaved().getRecordsForRange(
    ref,
    start,
    end,
    opts,
  )
  return records.map(r => `${r.readName}:${r.sequenceId}:${r.start}`)
}

test('a slice the index lists several times is returned once', async () => {
  expect(await query('A', 0, 1000)).toEqual([
    'a1:0:0',
    'near:0:4',
    'far:0:6',
    'twin:0:7',
    'twin:0:7',
    'across:0:11',
    'a2:0:299',
    'far:0:300',
    'a3:0:302',
  ])
  expect(await query('B', 0, 1000)).toEqual([
    'b1:1:1',
    'near:1:5',
    'b2:1:7',
    'b3:1:14',
    'b4:1:299',
    'across:1:301',
    'b5:1:302',
  ])
  expect(await query(-1, -1, 1)).toEqual(['u1:-1:-1', 'u2:-1:-1'])
})

test('viewAsPairs still looks for a mate when the slice is listed several times', async () => {
  const pairs = await query('A', 5, 8, { viewAsPairs: true })
  expect(pairs.filter(r => r.startsWith('far'))).toEqual([
    'far:0:6',
    'far:0:300',
  ])

  const across = await query('A', 11, 12, {
    viewAsPairs: true,
    pairAcrossChr: true,
  })
  expect(across.filter(r => /^(near|across)/.test(r)).sort()).toEqual([
    'across:0:11',
    'across:1:301',
    'near:0:4',
    'near:1:5',
  ])
})

test('progress counts a slice listed several times once', async () => {
  const ticks: (number | undefined)[][] = []
  const cram = openInterleaved()
  // the index's own download reports through the same callback, so load it first
  await cram.hasDataForReferenceSequence(0)
  await cram.getRecordsForRange(0, 0, 1000, {
    onProgress: (bytes, total) => ticks.push([bytes, total]),
  })
  expect(ticks).toEqual([
    [0, 697],
    [415, 697],
    [697, 697],
  ])
})
