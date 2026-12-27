import { crc32 as zlibCrc32 } from 'node:zlib'

import { expect, test } from 'vitest'

import { crc32 } from '../src/crc32.ts'

const ascii = (text: string) => new TextEncoder().encode(text)

test('the standard check value', () => {
  expect(crc32(ascii('123456789'))).toBe(0xcbf43926)
})

test('empty input', () => {
  expect(crc32(new Uint8Array(0))).toBe(0)
})

test('agrees with zlib on every byte value, at an offset into its buffer', () => {
  const bytes = Uint8Array.from({ length: 1000 }, (_, i) => (i * 7) & 0xff)
  const view = bytes.subarray(3)
  expect(crc32(view)).toBe(zlibCrc32(view))
})
