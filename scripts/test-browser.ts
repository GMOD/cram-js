// Decodes a CRAM in real browsers with the built script-tag bundle and checks
// the records against the same decode in node. Node tests can't catch a wasm
// module a browser rejects, or a slice worker that never starts.
//
//   pnpm build && pnpm test:browser
//
// CI requires every browser. Elsewhere, one that won't launch is skipped, as it
// is not installed or lacks system libraries;
// `pnpm exec playwright install chromium firefox webkit` fetches them.
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

import { LocalFile } from 'generic-filehandle2'
import { chromium, firefox, webkit } from 'playwright'

import type * as Cram from '../src/index.ts'
import type { AddressInfo } from 'node:net'
import type { Browser, BrowserType } from 'playwright'

type CramLib = typeof Cram

const root = join(import.meta.dirname, '..')

// Its quality scores are a 32-way rANS block, which the wasm SIMD decoder
// handles.
const FIXTURE = 'ce#1000.3.1.x32.cram'

// Runs in the page as well as here, so it must not use anything from this file.
async function summarize(
  file: InstanceType<CramLib['IndexedCramFile']>,
): Promise<string[]> {
  const records = await file.getRecordsForRange(0, 0, 1_000_000_000)
  return records.map(r =>
    [
      r.readName,
      r.start,
      r.getCigarString(),
      r.getReadBases(),
      r.qualityScores?.join(','),
    ].join('\t'),
  )
}

async function decodeInNode() {
  const lib = (await import(join(root, 'esm/index.js'))) as CramLib
  const path = join(root, 'test/data', FIXTURE)
  return summarize(
    new lib.IndexedCramFile({
      cramFilehandle: new LocalFile(path),
      index: new lib.CraiIndex({ filehandle: new LocalFile(`${path}.crai`) }),
    }),
  )
}

// No charset is declared on purpose: the bundle must load on such a page.
const PAGE = '<html><script src="/dist/cram-bundle.js"></script></html>'

const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url ?? '/')
  if (path === '/') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE)
  } else if (existsSync(join(root, path))) {
    const body = readFileSync(join(root, path))
    const type = path.endsWith('.js')
      ? 'text/javascript'
      : 'application/octet-stream'
    const range = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? '')
    if (range) {
      const start = Number(range[1])
      const end = Math.min(Number(range[2]), body.length - 1)
      res
        .writeHead(206, {
          'content-type': type,
          'content-range': `bytes ${start}-${end}/${body.length}`,
        })
        .end(body.subarray(start, end + 1))
    } else {
      res.writeHead(200, { 'content-type': type }).end(body)
    }
  } else {
    res.writeHead(404).end()
  }
})

async function decodeInBrowser(
  browser: Browser,
  url: string,
  useSliceWorkerPool: boolean,
) {
  const page = await browser.newPage()
  try {
    let workers = 0
    page.on('worker', () => {
      workers++
    })
    await page.goto(url)
    const records = await page.evaluate<
      string[],
      { fixture: string; pool: boolean; fn: string }
    >(
      ({ fixture, pool, fn }) => {
        const lib = (globalThis as unknown as { gmodCRAM: CramLib }).gmodCRAM
        const cramUrl = `/test/data/${encodeURIComponent(fixture)}`
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        const run = new Function(`return ${fn}`)() as typeof summarize
        return run(
          new lib.IndexedCramFile({
            cramUrl,
            index: new lib.CraiIndex({ url: `${cramUrl}.crai` }),
            useSliceWorkerPool: pool,
          }),
        )
      },
      {
        fixture: FIXTURE,
        pool: useSliceWorkerPool,
        fn: summarize.toString(),
      },
    )
    return { records, workers }
  } finally {
    await page.close()
  }
}

const expected = await decodeInNode()
if (expected.length !== 1000) {
  throw new Error(`node decoded ${expected.length} records, expected 1000`)
}

await new Promise<void>(resolve => {
  server.listen(0, '127.0.0.1', resolve)
})
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`

async function check(type: BrowserType) {
  let browser: Browser
  try {
    browser = await type.launch()
  } catch (error) {
    if (process.env.CI) {
      console.error(`${type.name()}: FAILED to launch`, error)
      return false
    }
    console.log(`${type.name()}: skipped, it did not launch`)
    return undefined
  }
  let ok = true
  for (const pool of [true, false]) {
    const label = `${type.name()} ${browser.version()}, ${pool ? 'worker pool' : 'main thread'}`
    try {
      const { records, workers } = await decodeInBrowser(browser, url, pool)
      const same = records.join('\n') === expected.join('\n')
      // a pool that fails to start falls back to the main thread silently
      const ranWhereAsked = workers > 0 === pool
      ok &&= same && ranWhereAsked
      console.log(
        `${label}: ${records.length} records, ${same ? 'match node' : 'DIFFER from node'}, ${workers} workers${ranWhereAsked ? '' : ' (UNEXPECTED)'}`,
      )
    } catch (error) {
      ok = false
      console.error(`${label}: FAILED`, error)
    }
  }
  await browser.close()
  return ok
}

const results = await Promise.all([chromium, firefox, webkit].map(check))
server.close()
if (results.includes(false) || !results.includes(true)) {
  console.error('browser test failed, or no browser launched to run it')
  process.exitCode = 1
}
