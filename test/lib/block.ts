import type { CramFileBlock } from '../../src/cramFile/file.ts'

/** an uncompressed block holding `content`, as a codec sees one */
export function testBlock(
  content: Uint8Array,
  contentId = 0,
  contentType: CramFileBlock['contentType'] = 'EXTERNAL_DATA',
): CramFileBlock {
  return {
    compressionMethod: 'raw',
    contentType,
    contentId,
    compressedSize: content.length,
    uncompressedSize: content.length,
    contentPosition: 0,
    _size: content.length,
    _endPosition: content.length,
    content,
  }
}
