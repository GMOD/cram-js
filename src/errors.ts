/**
 * Base class of every error this library raises on its own account. Catching
 * this separates "the file, or how it was asked for, is the problem" from a
 * network or filehandle failure, which arrives as whatever the filehandle threw.
 *
 * All of these are re-exported from the package entry point, which is the only
 * way a consumer can reach them: `package.json`'s `exports` map has no subpaths,
 * so a deep import into `esm/errors.js` is blocked.
 */
export class CramError extends Error {
  override name = 'CramError'
}

/**
 * Error caused by encountering a part of the CRAM spec that has not yet been
 * implemented.
 */
export class CramUnimplementedError extends CramError {
  override name = 'CramUnimplementedError'
}

/** An error caused by malformed data.  */
export class CramMalformedError extends CramError {
  override name = 'CramMalformedError'
}

/**
 * An invalid argument was supplied to a cram-js method or object.
 */
export class CramArgumentError extends CramError {
  override name = 'CramArgumentError'
}

/** Read past the end of a block, indicating a truncated file. */
export class CramBufferOverrunError extends CramError {
  override name = 'CramBufferOverrunError'
  readonly code = 'CRAM_BUFFER_OVERRUN' as const
}

const errorClassesByName = new Map(
  [
    CramError,
    CramUnimplementedError,
    CramMalformedError,
    CramArgumentError,
    CramBufferOverrunError,
  ].map(ErrorClass => [new ErrorClass().name, ErrorClass]),
)

/**
 * Rebuild an error from the name and message it crossed a worker boundary
 * with, as its own class where it is one of ours. The name is a literal on each
 * class rather than `constructor.name`, which a minifier renames.
 */
export function reviveError(name: string, message: string) {
  const ErrorClass = errorClassesByName.get(name)
  if (ErrorClass) {
    return new ErrorClass(message)
  } else {
    const e = new Error(message)
    e.name = name
    return e
  }
}
