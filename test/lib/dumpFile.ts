import type CramContainer from '../../src/cramFile/container/index.ts'
import type CramFile from '../../src/cramFile/file.ts'
import type { CramFileBlock } from '../../src/cramFile/file.ts'

async function dumpSlice(container: CramContainer, sliceOffset: number) {
  const slice = container.getSlice(sliceOffset, 0)
  const header = await slice.getHeader()
  const features = await slice.getAllRecords()
  return { header, features }
}

type SliceDump = Awaited<ReturnType<typeof dumpSlice>>

async function dumpContainerById(file: CramFile, containerId: number) {
  const container = await file.getContainerById(containerId)
  const containerHeader = await container!.getHeader()
  let blockPosition: number
  let { numBlocks } = containerHeader
  // if this is not the first container, and the container has records in it,
  // there should be a compression header as the next block.
  const hasCompressionHeader = containerId > 0 && !!containerHeader.numRecords
  const compressionScheme = hasCompressionHeader
    ? await container!.getCompressionScheme()
    : undefined
  if (hasCompressionHeader) {
    const compressionHeader = await container!.getCompressionHeaderBlock()
    blockPosition = compressionHeader!._endPosition
    numBlocks -= 1
  } else {
    blockPosition = containerHeader._endPosition
  }
  const data: (
    | typeof containerHeader
    | SliceDump
    | { samHeader: Awaited<ReturnType<CramFile['getSamHeader']>> }
    | { block: CramFileBlock }
  )[] = [containerHeader]
  for (let blockNum = 0; blockNum < numBlocks; blockNum += 1) {
    let block = await file.readBlock(blockPosition)
    if (
      block.contentType === 'MAPPED_SLICE_HEADER' ||
      block.contentType === 'UNMAPPED_SLICE_HEADER'
    ) {
      const slice = await dumpSlice(
        container!,
        blockPosition - container!.filePosition - containerHeader._size,
      )
      data.push(slice)
      // Skip the data blocks that belong to this slice
      // The slice header's numBlocks tells us how many data blocks follow
      const numSliceBlocks = slice.header.parsedContent.numBlocks
      for (let i = 0; i < numSliceBlocks; i++) {
        blockPosition = block._endPosition
        block = await file.readBlock(blockPosition)
      }
      blockNum += numSliceBlocks
    } else if (block.contentType === 'FILE_HEADER') {
      // use the getSamHeader
      data.push({ samHeader: await file.getSamHeader() })
    } else {
      data.push({ block })
    }
    blockPosition = block._endPosition
  }

  return hasCompressionHeader
    ? { containerHeader, compressionScheme, data }
    : { containerHeader, data }
}

type ContainerDump = Awaited<ReturnType<typeof dumpContainerById>>

async function dumpWholeFile(file: CramFile) {
  const containerCount = await file.containerCount()
  const containerDumps = await Promise.all(
    [...new Array(containerCount).keys()].map(i => dumpContainerById(file, i)),
  )
  const dump: [
    Awaited<ReturnType<CramFile['getDefinition']>>,
    ...ContainerDump[],
  ] = [await file.getDefinition(), ...containerDumps]
  return dump
}

type FileDump = Awaited<ReturnType<typeof dumpWholeFile>>

function containers(dump: FileDump) {
  const [, ...rest] = dump
  return rest
}

/**
 * The records of one slice of one container in a dump, counting the file
 * definition as item 0 and each container's header as item 0 of its data, as
 * the dump lays them out.
 */
function sliceRecords(dump: FileDump, container: number, slice: number) {
  const item = containers(dump)[container - 1]?.data[slice]
  if (item && 'features' in item) {
    return item.features
  } else {
    throw new Error(`no slice at item ${slice} of container ${container}`)
  }
}

/** Every record in a dump, in file order. */
function allRecords(dump: FileDump) {
  return containers(dump).flatMap(c =>
    c.data.flatMap(d => ('features' in d ? d.features : [])),
  )
}

export { allRecords, dumpWholeFile, sliceRecords }
