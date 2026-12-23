import { readFileSync, readdirSync } from 'node:fs'

import { expect, test } from 'vitest'

import {
  arith_uncompress,
  r4x16_uncompress,
  rans_uncompress,
  tok3_uncompress,
} from '../src/htscodecs-wasm.ts'
import { CramFile } from '../src/index.ts'
import { dumpWholeFile, sliceRecords } from './lib/dumpFile.ts'
import { testDataFile } from './lib/util.ts'

// htscodecs' own reference blocks, which update-htscodecs.sh vendors with the
// source. Each is <input name>.<encoder order>; in r4x16, order 4 and 5 are
// 32-way rANS, the blocks the wasm SIMD decoders handle. CRAMs in test/data are
// nearly all 4-way.
const tests = 'htscodecs-wasm/htscodecs/tests'

function inputName(file: string) {
  return file.slice(0, file.lastIndexOf('.'))
}

// what upstream's *.test scripts feed the encoder: u32 is binary and used as is,
// the rest are column one with no newlines
function encoderInput(name: string) {
  if (name === 'u32') {
    return readFileSync(`${tests}/dat/u32`)
  }
  const text = readFileSync(`${tests}/dat/${name}`, 'latin1')
  return Buffer.from(
    text
      .split('\n')
      .map(line => line.split('\t')[0])
      .join(''),
    'latin1',
  )
}

for (const [dir, decode] of [
  ['r4x8', rans_uncompress],
  ['r4x16', r4x16_uncompress],
  ['arith', arith_uncompress],
] as const) {
  test.each(readdirSync(`${tests}/dat/${dir}`))(
    `${dir} reference block %s`,
    async file => {
      const block = readFileSync(`${tests}/dat/${dir}/${file}`)
      const decoded = Buffer.from(await decode(block))
      expect(decoded.equals(encoderInput(inputName(file)))).toBe(true)
    },
  )
}

test('the reference blocks include 32-way rANS of both orders', () => {
  const orders = new Set(
    readdirSync(`${tests}/dat/r4x16`)
      .filter(f => readFileSync(`${tests}/dat/r4x16/${f}`)[0]! & 4)
      .map(f => readFileSync(`${tests}/dat/r4x16/${f}`)[0]! & 1),
  )
  expect(orders).toEqual(new Set([0, 1]))
})

test.each(readdirSync(`${tests}/names/tok3`))(
  'tok3 reference block %s',
  async file => {
    const block = readFileSync(`${tests}/names/tok3/${file}`)
    const decoded = Buffer.from(await tok3_uncompress(block))
    const names = readFileSync(`${tests}/names/${inputName(file)}`, 'latin1')
    expect(decoded.toString('latin1').replaceAll('\0', '\n')).toBe(names)
  },
)

// samtools view -O cram,version=3.1,no_ref 'ce#1000.tmp.cram.sam_'
test('a CRAM whose qualities are 32-way rANS decodes to its source SAM', async () => {
  const file = new CramFile({
    filehandle: testDataFile('ce#1000.3.1.x32.cram'),
  })
  const records = sliceRecords(await dumpWholeFile(file), 2, 1)
  const sam = readFileSync('test/data/ce#1000.tmp.cram.sam_', 'latin1')
    .split('\n')
    .filter(line => line && !line.startsWith('@'))
    .map(line => line.split('\t'))
  expect(records.length).toBe(1000)
  expect(
    records.map(r => [
      r.readName,
      r.getReadBases(),
      Buffer.from(r.qualityScores!.map(q => q + 33)).toString('latin1'),
    ]),
  ).toEqual(sam.map(f => [f[0], f[9], f[10]]))
})
