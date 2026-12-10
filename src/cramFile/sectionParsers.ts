import { CramMalformedError, CramUnimplementedError } from '../errors.ts'
import BufferReader from './bufferReader.ts'
import { decodeUtf8, readNullTerminatedStringFromBuffer } from './util.ts'

import type { DataSeriesEncodingMap } from './codecs/dataSeriesTypes.ts'
import type { CramEncoding } from './encoding.ts'

const COMPRESSION_METHODS = [
  'raw',
  'gzip',
  'bzip2',
  'lzma',
  'rans',
  'rans4x16',
  'arith',
  'fqzcomp',
  'tok3',
] as const

const CONTENT_TYPES = [
  'FILE_HEADER',
  'COMPRESSION_HEADER',
  'MAPPED_SLICE_HEADER',
  'UNMAPPED_SLICE_HEADER', // CRAM v1 only, so malformed in any file read here
  'EXTERNAL_DATA',
  'CORE_DATA',
] as const

// The record counter in slice headers and container header 1 is LTF8 from
// CRAM v3 on, ITF8 in v2.
function readRecordCounter(r: BufferReader, majorVersion: number) {
  return majorVersion >= 3 ? r.ltf8() : r.itf8()
}

export function cramFileDefinition() {
  return {
    parser: (b: Uint8Array, startOffset = 0) => {
      const r = new BufferReader(b, startOffset)
      const magic = decodeUtf8(r.bytes(4))
      const majorVersion = r.u8()
      const minorVersion = r.u8()
      // 20-byte null-padded field
      const fileId = readNullTerminatedStringFromBuffer(r.bytes(20))
      return {
        value: {
          magic,
          majorVersion,
          minorVersion,
          fileId,
        },
        offset: r.bytePosition,
      }
    },
    maxLength: 26,
  }
}

export function cramBlockHeader() {
  const parser = (buffer: Uint8Array, startOffset = 0) => {
    const r = new BufferReader(buffer, startOffset)

    const d = r.u8()
    const compressionMethod = COMPRESSION_METHODS[d]
    if (!compressionMethod) {
      throw new CramUnimplementedError(
        `compression method number ${d} not implemented`,
      )
    }

    const c = r.u8()
    const contentType = CONTENT_TYPES[c]
    if (!contentType) {
      throw new CramMalformedError(`invalid block content type id ${c}`)
    }

    const contentId = r.itf8()
    const compressedSize = r.itf8()
    const uncompressedSize = r.itf8()
    return {
      offset: r.bytePosition,
      value: {
        uncompressedSize,
        compressedSize,
        contentId,
        contentType,
        compressionMethod,
      },
    }
  }
  return { parser, maxLength: 17 }
}

export function cramBlockCrc32() {
  return {
    parser: (buffer: Uint8Array, offset: number) => {
      const r = new BufferReader(buffer, offset)
      const crc32 = r.u32()
      return {
        offset: r.bytePosition,
        value: {
          crc32,
        },
      }
    },
    maxLength: 4,
  }
}

export type CramTagDictionary = string[][]

function makeTagSet(
  buffer: Uint8Array,
  stringStart: number,
  stringEnd: number,
) {
  const str = decodeUtf8(buffer.subarray(stringStart, stringEnd))
  const tags = []
  for (let i = 0; i < str.length; i += 3) {
    tags.push(str.slice(i, i + 3))
  }
  return tags
}

/** the TD preservation-map entry: null-separated runs of three-character tag ids */
function readTagDictionary(r: BufferReader) {
  const size = r.itf8()
  const subbuf = r.bytes(size)

  const tagSets = []
  let stringStart = 0
  let i = 0
  for (; i < subbuf.length; i++) {
    if (!subbuf[i]) {
      tagSets.push(makeTagSet(subbuf, stringStart, i))
      stringStart = i + 1
    }
  }
  if (i > stringStart) {
    tagSets.push(makeTagSet(subbuf, stringStart, i))
  }

  return { size, ents: tagSets }
}

const PRESERVATION_FLAGS = ['MI', 'UI', 'PI', 'RN', 'AP', 'RR'] as const

type PreservationFlag = (typeof PRESERVATION_FLAGS)[number]

function isPreservationFlag(key: string): key is PreservationFlag {
  return PRESERVATION_FLAGS.some(flag => flag === key)
}

export type CramPreservationMap = Partial<Record<PreservationFlag, boolean>> & {
  SM: [number, number, number, number, number]
  TD: CramTagDictionary
}

// A map's size counts every byte after its own ITF8, the count included. htslib
// rejects a header whose maps disagree with their sizes (cram_decode.c), which
// catches a corrupted header before its codecs misread every slice.
function checkMapSize(
  name: string,
  mapSize: number,
  mapStart: number,
  r: BufferReader,
) {
  const consumed = r.bytePosition - mapStart
  if (consumed !== mapSize) {
    throw new CramMalformedError(
      `${name} map declares ${mapSize} bytes but holds ${consumed}`,
    )
  }
}

function cramPreservationMap() {
  return {
    parser: (buffer: Uint8Array, offset: number) => {
      const r = new BufferReader(buffer, offset)
      const mapSize = r.itf8()
      const mapStart = r.bytePosition
      const mapCount = r.itf8()
      const flags: Partial<Record<PreservationFlag, boolean>> = {}
      let SM: CramPreservationMap['SM'] | undefined
      let TD: CramTagDictionary | undefined
      for (let i = 0; i < mapCount; i++) {
        const key = r.ascii(2)
        if (isPreservationFlag(key)) {
          flags[key] = r.bool()
        } else if (key === 'SM') {
          SM = [r.u8(), r.u8(), r.u8(), r.u8(), r.u8()]
        } else if (key === 'TD') {
          TD = readTagDictionary(r).ents
        } else {
          throw new CramMalformedError(`unknown preservation map key ${key}`)
        }
      }
      checkMapSize('preservation', mapSize, mapStart, r)
      if (SM === undefined || TD === undefined) {
        throw new CramMalformedError(
          `preservation map is missing its ${SM === undefined ? 'SM' : 'TD'} entry`,
        )
      }
      const value: CramPreservationMap = { ...flags, SM, TD }
      return { value, offset: r.bytePosition }
    },
  }
}

export interface MappedSliceHeader {
  refSeqId: number
  /** 0-based; the file stores it 1-based and the parser shifts it */
  refSeqStart: number
  refSeqSpan: number
  numRecords: number
  recordCounter: number
  numBlocks: number
  numContentIds: number
  contentIds: number[]
  refBaseBlockId: number
  md5: number[]
}

// assembles a section parser for the mapped slice header, with slight
// variations depending on the major version of the cram file
function cramMappedSliceHeader(majorVersion: number) {
  let maxLength = 0
  maxLength += 5 * 4 // EL0
  maxLength += 9 // EL1
  maxLength += 5 * 3 // EL2 ITF8s
  maxLength += 16 // MD5

  return {
    parser: (buffer: Uint8Array, offset: number) => {
      const r = new BufferReader(buffer, offset)
      const refSeqId = r.itf8()
      const refSeqStart = r.itf8()
      const refSeqSpan = r.itf8()
      const numRecords = r.itf8()
      const recordCounter = readRecordCounter(r, majorVersion)
      const numBlocks = r.itf8()
      const numContentIds = r.itf8()
      const contentIds = readItf8s(r, numContentIds)
      const refBaseBlockId = r.itf8()
      const md5 = [...r.bytes(16)]

      return {
        value: {
          md5,
          numBlocks,
          numRecords,
          numContentIds,
          refSeqSpan,
          refSeqId,
          // the file stores this 1-based; nothing downstream of this parse is.
          // Seeds cursors.lastAlignmentStart, so shifting it here is what makes
          // every record's AP-delta chain come out 0-based. On an unmapped or
          // multi-ref slice the stored value is a 0 placeholder rather than a
          // coordinate, and the -1 it becomes is still the right seed: the
          // chain is a pure sum, so a uniform shift of the seed shifts every
          // record start by exactly one.
          refSeqStart: refSeqStart - 1,
          recordCounter,
          refBaseBlockId,
          contentIds,
        },
        offset: r.bytePosition,
      }
    },
    maxLength: (numContentIds: number) => maxLength + numContentIds * 5,
  }
}

function readItf8s(r: BufferReader, count: number) {
  const values: number[] = []
  for (let i = 0; i < count; i++) {
    values.push(r.itf8())
  }
  return values
}

function cramEncodingSub(r: BufferReader): CramEncoding {
  const codecId = r.itf8()
  const parametersBytes = r.itf8()

  if (codecId === 0) {
    return { codecId, parametersBytes, parameters: {} }
  } else if (codecId === 1) {
    return {
      codecId,
      parametersBytes,
      parameters: { blockContentId: r.itf8() },
    }
  } else if (codecId === 2) {
    return {
      codecId,
      parametersBytes,
      parameters: { offset: r.itf8(), M: r.itf8() },
    }
  } else if (codecId === 3) {
    const numCodes = r.itf8()
    const symbols = readItf8s(r, numCodes)
    const numLengths = r.itf8()
    const bitLengths = readItf8s(r, numLengths)
    return {
      codecId,
      parametersBytes,
      parameters: { numCodes, symbols, numLengths, bitLengths },
    }
  } else if (codecId === 4) {
    return {
      codecId,
      parametersBytes,
      parameters: {
        lengthsEncoding: cramEncodingSub(r),
        valuesEncoding: cramEncodingSub(r),
      },
    }
  } else if (codecId === 5) {
    return {
      codecId,
      parametersBytes,
      parameters: { stopByte: r.u8(), blockContentId: r.itf8() },
    }
  } else if (codecId === 6) {
    return {
      codecId,
      parametersBytes,
      parameters: { offset: r.itf8(), length: r.itf8() },
    }
  } else if (codecId === 7) {
    return {
      codecId,
      parametersBytes,
      parameters: { offset: r.itf8(), K: r.itf8() },
    }
  } else if (codecId === 8) {
    return {
      codecId,
      parametersBytes,
      parameters: { offset: r.itf8(), log2m: r.itf8() },
    }
  } else if (codecId === 9) {
    return { codecId, parametersBytes, parameters: { offset: r.itf8() } }
  } else {
    throw new CramUnimplementedError(`unknown codec id ${codecId}`)
  }
}

/**
 * One of the compression header's encoding maps: a byte size, a count, and
 * that many key/encoding pairs, each key read by `readKey`.
 */
function readEncodingMap(
  r: BufferReader,
  name: string,
  readKey: (r: BufferReader) => string,
) {
  const mapSize = r.itf8()
  const mapStart = r.bytePosition
  const mapCount = r.itf8()
  const entries: [string, CramEncoding][] = []
  for (let i = 0; i < mapCount; i++) {
    entries.push([readKey(r), cramEncodingSub(r)])
  }
  checkMapSize(name, mapSize, mapStart, r)
  return entries
}

/** the three-character tag id packed into one itf8 */
function readTagKey(r: BufferReader) {
  const k0 = r.itf8()
  return String.fromCharCode((k0 >> 16) & 0xff, (k0 >> 8) & 0xff, k0 & 0xff)
}

function cramCompressionHeader() {
  return {
    parser: (buffer: Uint8Array, offset: number) => {
      const { value: preservation, offset: dataSeriesOffset } =
        cramPreservationMap().parser(buffer, offset)
      const r = new BufferReader(buffer, dataSeriesOffset)

      const dataSeriesEncoding: DataSeriesEncodingMap = Object.fromEntries(
        readEncodingMap(r, 'data series encoding', r => r.ascii(2)),
      )
      const tagEncoding: Record<string, CramEncoding> = Object.fromEntries(
        readEncodingMap(r, 'tag encoding', readTagKey),
      )

      return {
        value: { dataSeriesEncoding, preservation, tagEncoding },
        offset: r.bytePosition,
      }
    },
  }
}

function cramContainerHeader1(majorVersion: number) {
  let maxLength = 4
  maxLength += 5 * 4
  maxLength += 9
  maxLength += 9
  maxLength += 5 + 5
  return {
    maxLength,
    parser: (buffer: Uint8Array, offset: number) => {
      const r = new BufferReader(buffer, offset)

      // byte size of the container data (blocks)
      const length = r.i32()

      // reference sequence identifier:
      // -1 for unmapped reads,
      // -2 for multiple reference sequences
      const refSeqId = r.itf8()
      const refSeqStart = r.itf8()
      const alignmentSpan = r.itf8()
      const numRecords = r.itf8()
      const recordCounter = readRecordCounter(r, majorVersion)
      const numBases = r.ltf8()
      const numBlocks = r.itf8()
      const numLandmarks = r.itf8()
      return {
        value: {
          length,
          refSeqId,
          // 1-based in the file, 0-based from here on — see the slice header
          refSeqStart: refSeqStart - 1,
          alignmentSpan,
          numBlocks,
          numLandmarks,
          numBases,
          recordCounter,
          numRecords,
        },
        offset: r.bytePosition,
      }
    },
  }
}

function cramContainerHeader2(majorVersion: number) {
  return {
    parser: (buffer: Uint8Array, offset: number) => {
      const r = new BufferReader(buffer, offset)
      const numLandmarks = r.itf8()
      const landmarks = []
      for (let i = 0; i < numLandmarks; i++) {
        landmarks.push(r.itf8())
      }

      const crc32 = majorVersion >= 3 ? r.u32() : undefined
      return {
        value: {
          ...(crc32 === undefined ? {} : { crc32 }),
          numLandmarks,
          landmarks,
        },
        offset: r.bytePosition,
      }
    },
    maxLength: (numLandmarks: number) => 5 + 5 * numLandmarks + 4,
  }
}

export type CompressionMethod =
  | 'raw'
  | 'gzip'
  | 'bzip2'
  | 'lzma'
  | 'rans'
  | 'rans4x16'
  | 'arith'
  | 'fqzcomp'
  | 'tok3'

export interface BlockHeader {
  compressionMethod: CompressionMethod
  contentType:
    | 'FILE_HEADER'
    | 'COMPRESSION_HEADER'
    | 'MAPPED_SLICE_HEADER'
    | 'UNMAPPED_SLICE_HEADER' // CRAM v1 only
    | 'EXTERNAL_DATA'
    | 'CORE_DATA'
  contentId: number
  compressedSize: number
  uncompressedSize: number
}

export interface CramCompressionHeader {
  preservation: CramPreservationMap
  dataSeriesEncoding: DataSeriesEncodingMap
  tagEncoding: Record<string, CramEncoding>
  _size: number
  _endPosition: number
}

// The parsers are pure functions of (buffer, offset), so a set can be shared
// by every container and slice in a file. Without this each slice header read
// rebuilt all eleven parsers and their closures.
const sectionParserCache = new Map<
  number,
  ReturnType<typeof buildSectionParsers>
>()

export function getSectionParsers(majorVersion: number) {
  let parsers = sectionParserCache.get(majorVersion)
  if (parsers === undefined) {
    parsers = buildSectionParsers(majorVersion)
    sectionParserCache.set(majorVersion, parsers)
  }
  return parsers
}

function buildSectionParsers(majorVersion: number) {
  return {
    cramFileDefinition: cramFileDefinition(),
    cramBlockHeader: cramBlockHeader(),
    cramBlockCrc32: cramBlockCrc32(),
    cramCompressionHeader: cramCompressionHeader(),
    cramMappedSliceHeader: cramMappedSliceHeader(majorVersion),
    cramContainerHeader1: cramContainerHeader1(majorVersion),
    cramContainerHeader2: cramContainerHeader2(majorVersion),
  }
}
