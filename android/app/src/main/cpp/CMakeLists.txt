# llama.cpp and the few functions that core/Engine.kt calls. Built by android/engine.sh, not by Gradle: it takes minutes, and
# changes seldom.
cmake_minimum_required(VERSION 3.22)
project(engine CXX C)

set(CMAKE_CXX_STANDARD 17)
set(BUILD_SHARED_LIBS ON)
# One library for each generation of processors; the best one for the phone is chosen when the app runs.
set(GGML_BACKEND_DL ON CACHE BOOL "" FORCE)
set(GGML_CPU_ALL_VARIANTS ON CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(LLAMA_OPENSSL OFF CACHE BOOL "" FORCE)
foreach(part COMMON TESTS TOOLS EXAMPLES SERVER APP UI)
    set(LLAMA_BUILD_${part} OFF CACHE BOOL "" FORCE)
endforeach()
add_subdirectory(${LLAMA_SOURCES} llama EXCLUDE_FROM_ALL)

add_library(engine SHARED engine.cpp)
target_link_libraries(engine llama ggml log)
