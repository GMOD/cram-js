/* Stands in for the compiler's <x86intrin.h>, which emscripten lacks. */
#pragma once
#include <nmmintrin.h>
#define _mm_popcnt_u32 __builtin_popcount
