import { CramUnimplementedError } from '../../errors.ts'
import BetaCodec from './beta.ts'
import ByteArrayLengthCodec from './byteArrayLength.ts'
import ByteArrayStopCodec from './byteArrayStop.ts'
import ExternalCodec from './external.ts'
import GammaCodec from './gamma.ts'
import HuffmanIntCodec from './huffman.ts'
import SubexpCodec from './subexp.ts'

import type { CramEncoding } from '../encoding.ts'
import type CramCodec from './_base.ts'
import type { DataType, NumericDataType } from './dataSeriesTypes.ts'

function unimplemented(encoding: CramEncoding, dataType: DataType) {
  return new CramUnimplementedError(
    `no codec implemented for codec ID ${encoding.codecId} decoding ${dataType}`,
  )
}

export function instantiateCodec(
  encoding: CramEncoding,
  dataType: 'byteArray',
): CramCodec<'byteArray'>
export function instantiateCodec(
  encoding: CramEncoding,
  dataType: NumericDataType,
): CramCodec<NumericDataType>
export function instantiateCodec(
  encoding: CramEncoding,
  dataType: DataType,
): CramCodec<'byteArray'> | CramCodec<NumericDataType> {
  if (dataType === 'byteArray') {
    if (encoding.codecId === 4) {
      return new ByteArrayLengthCodec(
        encoding.parameters,
        dataType,
        instantiateCodec,
      )
    } else if (encoding.codecId === 5) {
      return new ByteArrayStopCodec(encoding.parameters, dataType)
    } else {
      throw unimplemented(encoding, dataType)
    }
  } else if (encoding.codecId === 1) {
    return new ExternalCodec(encoding.parameters, dataType)
  } else if (encoding.codecId === 3) {
    return new HuffmanIntCodec(encoding.parameters, dataType)
  } else if (encoding.codecId === 6) {
    return new BetaCodec(encoding.parameters, dataType)
  } else if (encoding.codecId === 7) {
    return new SubexpCodec(encoding.parameters, dataType)
  } else if (encoding.codecId === 9) {
    return new GammaCodec(encoding.parameters, dataType)
  } else {
    throw unimplemented(encoding, dataType)
  }
}

export type CramCodecFactory = typeof instantiateCodec
