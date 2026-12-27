import { createHash } from 'node:crypto'

import { expect, test } from 'vitest'

import { md5 } from '../src/md5.ts'

const ascii = (text: string) => new TextEncoder().encode(text)

// RFC 1321 appendix A.5
test.each([
  ['', 'd41d8cd98f00b204e9800998ecf8427e'],
  ['a', '0cc175b9c0f1b6a831c399e269772661'],
  ['abc', '900150983cd24fb0d6963f7d28e17f72'],
  ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
  ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
  [
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
    'd174ab98d277d9f5a5611c2c9f419d9f',
  ],
  [
    '12345678901234567890123456789012345678901234567890123456789012345678901234567890',
    '57edf4a22be3c955ac49da2e2107b67a',
  ],
])('RFC 1321 vector %j', (text, digest) => {
  expect(md5(ascii(text))).toBe(digest)
})

// 55 is the last length whose padding fits its own block; 64 leaves no
// remainder. The last is past the 2^24 bits that a length in fewer bytes holds.
test.each([55, 56, 63, 64, 65, 119, 120, 128, 3_000_001])(
  'agrees with node on %i bytes, at an offset into the buffer',
  length => {
    const bytes = Uint8Array.from({ length: length + 3 }, (_, i) => i * 7)
    const view = bytes.subarray(3)
    expect(md5(view)).toBe(createHash('md5').update(view).digest('hex'))
  },
)
