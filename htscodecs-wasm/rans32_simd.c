/* htscodecs' SSE4 decoder for 32-way rANS, compiled to wasm SIMD through
 * emscripten's SSE intrinsics. rans4x16_simd.c dispatches to it.
 *
 * The vendored file only builds for x86_64 and includes <x86intrin.h>, which
 * emscripten lacks (x86-shim/ supplies it). The system headers come first so
 * they never see the x86_64 define.
 */
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <x86intrin.h>

#define HAVE_SSE4_1 1
#define HAVE_SSSE3 1
#define HAVE_POPCNT 1
#define __x86_64__ 1
#include "htscodecs/htscodecs/rANS_static32x16pr_sse4.c"
