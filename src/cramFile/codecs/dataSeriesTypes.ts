import type { CramEncoding } from '../encoding.ts'

export type DataType = 'int' | 'byte' | 'byteArray'

export type NumericDataType = Exclude<DataType, 'byteArray'>

/**
 * The data type each core data series decodes to, per CRAMv3 §8.4.
 *
 * One table: the list of data series and the type of each, with
 * `DataSeriesEncodingKey` derived as `keyof typeof`. Kept as two — a
 * hand-written union of the same names beside a name-to-type map — a
 * series added to one and not the other is a silent gap.
 */
export const dataSeriesTypes = {
  BF: 'int',
  CF: 'int',
  RI: 'int',
  RL: 'int',
  AP: 'int',
  RG: 'int',
  MF: 'int',
  NS: 'int',
  NP: 'int',
  TS: 'int',
  NF: 'int',
  FN: 'int',
  FC: 'byte',
  FP: 'int',
  BS: 'byte',
  IN: 'byteArray',
  SC: 'byteArray',
  DL: 'int',
  BA: 'byte',
  BB: 'byteArray',
  RS: 'int',
  PD: 'int',
  HC: 'int',
  MQ: 'int',
  RN: 'byteArray',
  QS: 'byte',
  QQ: 'byteArray',
  TL: 'int',
  // TM: 'ignore',
  // TV: 'ignore',
} as const

export type DataSeriesTypes = typeof dataSeriesTypes

export type DataSeriesEncodingKey = keyof DataSeriesTypes

export function isDataSeriesKey(key: string): key is DataSeriesEncodingKey {
  return Object.hasOwn(dataSeriesTypes, key)
}

/** Data series whose codecs yield a Uint8Array rather than a number. */
export type ByteArraySeries = {
  [K in DataSeriesEncodingKey]: DataSeriesTypes[K] extends 'byteArray'
    ? K
    : never
}[DataSeriesEncodingKey]

export type NumericSeries = Exclude<DataSeriesEncodingKey, ByteArraySeries>

// keyed by string rather than DataSeriesEncodingKey because a file may also
// carry series this decoder never reads, such as the v2 TC and TN; a given
// file's compression header only includes the data series it actually uses
export type DataSeriesEncodingMap = Record<string, CramEncoding | undefined>
