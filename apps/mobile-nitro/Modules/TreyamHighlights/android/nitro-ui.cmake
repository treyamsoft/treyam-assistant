set(TreyamH_LEXER "${CMAKE_CURRENT_LIST_DIR}/../lexer")

add_library(TreyamHighlightsLexer STATIC
  "${TreyamH_LEXER}/treyam_highlights.c"
  "${TreyamH_LEXER}/Vendor/highlights/highlights.c"
  "${TreyamH_LEXER}/Vendor/wasm2c/wasm-rt-impl.c"
  "${TreyamH_LEXER}/Vendor/wasm2c/wasm-rt-mem-impl.c"
)

set_target_properties(TreyamHighlightsLexer PROPERTIES
  C_STANDARD 99
  C_EXTENSIONS ON
)

target_include_directories(TreyamHighlightsLexer
  PUBLIC "${TreyamH_LEXER}/include"
  PRIVATE
    "${TreyamH_LEXER}"
    "${TreyamH_LEXER}/Vendor"
    "${TreyamH_LEXER}/Vendor/highlights"
    "${TreyamH_LEXER}/Vendor/wasm2c"
)

# Plain malloc memory with explicit bounds checks: no guard-page signal handlers competing with ART.
target_compile_definitions(TreyamHighlightsLexer PRIVATE
  WASM_RT_USE_MMAP=0
  WASM_RT_MEMCHECK_BOUNDS_CHECK=1
  WASM_RT_SKIP_SIGNAL_RECOVERY=1
)

# Generated lexers are several times slower unoptimized, so Debug builds use -O2 too.
target_compile_options(TreyamHighlightsLexer PRIVATE -O2)

target_link_libraries(TreyamHighlights TreyamHighlightsLexer)
