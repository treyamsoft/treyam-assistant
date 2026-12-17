set(TREYAM_REPO_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../../../..")
set(TREYAM_GHOSTTY_JNILIBS "${TREYAM_REPO_ROOT}/apps/mobile/modules/treyam-terminal/android/src/main/jniLibs")

add_library(treyam-ghostty-vt SHARED IMPORTED)
set_target_properties(
  treyam-ghostty-vt
  PROPERTIES IMPORTED_LOCATION "${TREYAM_GHOSTTY_JNILIBS}/${ANDROID_ABI}/libghostty-vt.so"
)

target_include_directories(
  TreyamTerminal
  PRIVATE "${TREYAM_REPO_ROOT}/native/libghostty-vt/include"
)

target_link_libraries(TreyamTerminal treyam-ghostty-vt log)

# TreyamTerminal is linked into NitroUIRuntime as a STATIC archive without --whole-archive,
# so lld drops TreyamTerminalJni.cpp.o because its Java_* JNI exports are only resolved via dlsym.
target_sources(
  NitroUIRuntime
  PRIVATE "${CMAKE_CURRENT_LIST_DIR}/src/main/cpp/TreyamTerminalJni.cpp"
)
target_include_directories(
  NitroUIRuntime
  PRIVATE "${TREYAM_REPO_ROOT}/native/libghostty-vt/include"
)
target_link_libraries(NitroUIRuntime PRIVATE treyam-ghostty-vt log)
