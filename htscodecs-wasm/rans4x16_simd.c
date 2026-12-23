/* htscodecs' rANS 4x16 entry points, with 32-way blocks sent to the SIMD
 * decoders in rans32_simd.c.
 *
 * Upstream picks a decoder by cpuid on x86 and falls back to the scalar one
 * everywhere else, so the scalar names are redirected here.
 */
#define rans_uncompress_O0_32x16 rans_uncompress_O0_32x16_sse4
#define rans_uncompress_O1_32x16 rans_uncompress_O1_32x16_sse4
#include "htscodecs/htscodecs/rANS_static4x16pr.c"
