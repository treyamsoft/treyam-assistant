cmake_minimum_required(VERSION 3.22.1)

project(treyamhighlights LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(TREYAM_HIGHLIGHTS_ROOT "${CMAKE_SOURCE_DIR}/..")

add_library(
  treyamhighlights SHARED
  src/main/cpp/cpp-adapter.cpp
  "${TREYAM_HIGHLIGHTS_ROOT}/cpp/HybridTreyamHighlights.cpp"
  "${TREYAM_HIGHLIGHTS_ROOT}/cpp/Utf16ToUtf8.cpp"
  "${TREYAM_HIGHLIGHTS_ROOT}/cpp/treyam_highlights.c"
  "${TREYAM_HIGHLIGHTS_ROOT}/Vendor/highlights/highlights.c"
  "${TREYAM_HIGHLIGHTS_ROOT}/Vendor/wasm2c/wasm-rt-impl.c"
  "${TREYAM_HIGHLIGHTS_ROOT}/Vendor/wasm2c/wasm-rt-mem-impl.c"
)

include(${CMAKE_SOURCE_DIR}/../nitrogen/generated/android/treyamhighlights+autolinking.cmake)

target_include_directories(
  treyamhighlights
  PRIVATE "${TREYAM_HIGHLIGHTS_ROOT}/cpp" "${TREYAM_HIGHLIGHTS_ROOT}/Vendor"
          "${TREYAM_HIGHLIGHTS_ROOT}/Vendor/highlights" "${TREYAM_HIGHLIGHTS_ROOT}/Vendor/wasm2c"
)

# Plain malloc memory with explicit bounds checks: no guard-page signal
# handlers competing with ART's.
target_compile_definitions(
  treyamhighlights PRIVATE WASM_RT_USE_MMAP=0 WASM_RT_MEMCHECK_BOUNDS_CHECK=1
                       WASM_RT_SKIP_SIGNAL_RECOVERY=1
)

# The lexers are generated code; keep them fast in debug builds too.
target_compile_options(treyamhighlights PRIVATE -O2)

target_link_options(
  treyamhighlights PRIVATE "-Wl,-z,common-page-size=16384" "-Wl,-z,max-page-size=16384"
)
