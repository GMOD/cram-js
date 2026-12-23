#!/bin/bash
set -e

# Reproducible builds: suppress timestamps in emscripten/closure output
export SOURCE_DATE_EPOCH=0

echo "Building htscodecs WASM module..."

# Source emscripten environment if available (local development)
if [ -f ~/emsdk/emsdk_env.sh ]; then
    source ~/emsdk/emsdk_env.sh
fi

# Verify emcc is available
if ! command -v emcc &> /dev/null; then
    echo "Error: emcc not found. Please install Emscripten SDK."
    exit 1
fi

# A different emscripten emits different (equivalent) JS, so a build under any
# version but the pinned one rewrites src/wasm/htscodecs.js for nothing.
EXPECTED_EMCC_VERSION="$(cat "$(dirname "$0")/emscripten-version")"
EMCC_VERSION="$(emcc --version 2>/dev/null | head -1 | sed -E 's/.* ([0-9]+\.[0-9]+\.[0-9]+) .*/\1/')"
if [ "$EMCC_VERSION" != "$EXPECTED_EMCC_VERSION" ]; then
    echo "Error: emcc $EMCC_VERSION found, but this build is pinned to $EXPECTED_EMCC_VERSION (see htscodecs-wasm/emscripten-version)."
    echo "Install it with: ~/emsdk/emsdk install $EXPECTED_EMCC_VERSION && ~/emsdk/emsdk activate $EXPECTED_EMCC_VERSION"
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

# Verify htscodecs source exists
if [ ! -d "htscodecs/htscodecs" ]; then
    echo "Error: htscodecs source not found. Run ./update-htscodecs.sh first."
    exit 1
fi

# Verify libdeflate source exists
if [ ! -d "libdeflate/lib" ]; then
    echo "Error: libdeflate source not found. Run ./update-libdeflate.sh first."
    exit 1
fi

echo "Compiling with Emscripten..."

# Copy our config.h and version.h to the htscodecs directory
cp "$SCRIPT_DIR/config.h" htscodecs/htscodecs/
cp "$SCRIPT_DIR/version.h" htscodecs/htscodecs/

# Source files we need. The two *_simd.c files wrap vendored sources to decode
# 32-way rANS blocks with wasm SIMD.
SOURCES=(
    "htscodecs/htscodecs/arith_dynamic.c"
    "htscodecs/htscodecs/fqzcomp_qual.c"
    "htscodecs/htscodecs/htscodecs.c"
    "htscodecs/htscodecs/pack.c"
    "htscodecs/htscodecs/rANS_static.c"
    "htscodecs/htscodecs/rANS_static32x16pr.c"
    "htscodecs/htscodecs/rle.c"
    "htscodecs/htscodecs/tokenise_name3.c"
    "htscodecs/htscodecs/utils.c"
    "rans4x16_simd.c"
    "rans32_simd.c"
    "bz2_wrapper.c"
    "zlib_wrapper.c"
    "itf8_batch.c"
    # libdeflate, decompression side only — the compressor and its
    # matchfinders are dead weight here.
    "libdeflate/lib/deflate_decompress.c"
    "libdeflate/lib/gzip_decompress.c"
    "libdeflate/lib/zlib_decompress.c"
    "libdeflate/lib/adler32.c"
    "libdeflate/lib/crc32.c"
    "libdeflate/lib/utils.c"
)

# Functions to export
EXPORTS=(
    "_rans_uncompress"
    "_rans_uncompress_4x16"
    "_arith_uncompress"
    "_fqz_decompress"
    "_tok3_decode_names"
    "_bz2_uncompress"
    "_zlib_uncompress"
    "_batch_itf8_decode"
    "_malloc"
    "_free"
)

EXPORT_STR=$(printf "'%s'," "${EXPORTS[@]}")
EXPORT_STR="[${EXPORT_STR%,}]"

# Common emcc flags (without ENVIRONMENT, set per-build)
COMMON_FLAGS=(
    -O3
    -flto
    -s WASM=1
    -s MODULARIZE=1
    -s EXPORT_NAME='createHtsCodecsModule'
    -s EXPORTED_FUNCTIONS="$EXPORT_STR"
    -s EXPORTED_RUNTIME_METHODS='["getValue","HEAPU8","HEAP32"]'
    -s ALLOW_MEMORY_GROWTH=1
    -s INITIAL_MEMORY=16MB
    -s MAXIMUM_MEMORY=2GB
    -s SINGLE_FILE=1
    -s USE_BZIP2=1
    -s FILESYSTEM=0
    -s TEXTDECODER=2
    -s SUPPORT_LONGJMP=0
    --closure 1
    -I htscodecs
    -I htscodecs/htscodecs
    -I libdeflate
    -I x86-shim
    -DHAVE_BUILTIN_PREFETCH
    -DNDEBUG
    # Wasm SIMD needs Safari 16.4, Chrome 91 or Firefox 89; an older engine
    # rejects the whole module. -msse4.2 enables emscripten's SSE intrinsics.
    # Do not keep -msimd128 without rans32_simd.c: auto-vectorizing the scalar
    # 32-way order-0 decoder makes it almost 2x slower.
    -msimd128
    -msse4.2
)

# Build ESM module. Lands as plain .js in src/wasm — tsc with allowJs
# re-emits it as ESM (esm/) and CJS (dist/) so downstream consumers and
# bundlers see standard extensions.
echo "Building ESM (.js) version..."
# ENVIRONMENT excludes 'node' on purpose: with SINGLE_FILE=1 the wasm is
# inlined as base64, so emscripten's node init (dynamic import of
# node:module/node:fs/node:path/node:url to locate the .wasm on disk) is
# dead weight — and webpack 5 chokes on the node: URI scheme. Modern Node
# satisfies the 'web' init path (globalThis.atob + WebAssembly), so the
# bundle still runs under Node.
emcc "${COMMON_FLAGS[@]}" -s EXPORT_ES6=1 -s ENVIRONMENT='web,worker' "${SOURCES[@]}" -o htscodecs.esm.js

# Strip `import.meta.url` — emscripten emits it for module-relative URL
# resolution, but SINGLE_FILE=1 inlines the wasm as base64, so the URL
# is dead code (its only consumer is `new URL(".", l)` inside an empty
# try/catch). Replacing with "" keeps the source valid in CJS-emitted
# output too, so tsc with allowJs can re-emit both esm/ and dist/ cleanly.
#
# Written through a temp file rather than `sed -i`, which is not portable: GNU
# sed takes no argument after -i, BSD sed (macOS) requires one, and no spelling
# satisfies both. Unfixed it failed only off CI, with `sed: 1: "htscodecs.esm.js":
# extra characters at the end of h command` -- so `pnpm build` was broken for
# every macOS contributor while CI stayed green.
sed 's/import\.meta\.url/""/g' htscodecs.esm.js > htscodecs.esm.js.tmp
mv htscodecs.esm.js.tmp htscodecs.esm.js

mkdir -p ../src/wasm
cp htscodecs.esm.js ../src/wasm/htscodecs.js

echo "Build complete; copied to src/wasm/htscodecs.js"
