import path from 'path'
import { fileURLToPath } from 'url'

import TerserPlugin from 'terser-webpack-plugin'

// Get the equivalent of __dirname in ESM
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

export default {
  mode: 'production',
  entry: './esm/index.js',
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'cram-bundle.js',
    library: 'gmodCRAM',
    libraryTarget: 'window',
  },
  optimization: {
    minimizer: [
      // The inlined wasm is a string with characters above U+007F. A page that
      // does not declare UTF-8 reads this script in another charset, which
      // corrupts them and fails WebAssembly.instantiate, so escape them all.
      new TerserPlugin({ terserOptions: { output: { ascii_only: true } } }),
    ],
  },
  resolve: {
    fallback: {
      fs: false,
    },
  },
}
