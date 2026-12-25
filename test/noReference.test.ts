import { readFileSync } from 'node:fs'

import { expect, test } from 'vitest'

import { CraiIndex, CramFile, IndexedCramFile } from '../src/index.ts'
import { allRecords, dumpWholeFile } from './lib/dumpFile.ts'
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

const qualString = (q: Uint8Array | null | undefined) =>
  q && String.fromCharCode(...q.map(score => score + 33))

async function qualitiesByName(name: string) {
  const file = new CramFile({
    filehandle: testDataFile(name),
    useSliceWorkerPool: false,
  })
  return allRecords(await dumpWholeFile(file)).map(r => [
    r.readName,
    qualString(r.qualityScores),
  ])
}

// Written by `samtools view -C -O cram,version=2.1,no_ref=1`, which gives a
// mapped read a B or Q feature per base and no array of scores. The unmapped
// reads keep theirs in the QS block those features also read from.
test('CRAM 2.1 written without a reference keeps the qualities of mapped reads', async () => {
  expect(await qualitiesByName('c1#noref.2.1.cram')).toEqual([
    ['unmapped1', 'ABCDE'],
    ['plain', `!"#$%&'()*`],
    ['indel', '+,-./012345'],
    ['noQual', undefined],
    ['unmapped2', 'FGHI'],
    ['noSeq', undefined],
    ['clipped', '6789:;<'],
  ])
})

// 1003 stores scores in B, 1004 in Q and 1005 in q, for some bases of a read
// each; the .sam beside it is what the spec's authors expect
test.each(['1003_qual', '1004_qual', '1005_qual'])(
  '%s has the qualities of its expected SAM',
  async name => {
    const path = `hts-specs/cram/3.0/passed/${name}`
    const expected = readFileSync(`test/data/${path}.sam`, 'utf8')
      .split('\n')
      .filter(line => line && !line.startsWith('@'))
      .map(line => line.split('\t'))
      .map(fields => [fields[0], fields[10]])

    const actual = await qualitiesByName(`${path}.cram`)

    expect(
      actual.map(([readName, qual]) => [
        readName,
        // 255 throughout, or nothing stored, is SAM's '*'
        qual === undefined || qual?.startsWith(' ') ? '*' : qual,
      ]),
    ).toEqual(expected)
  },
)
