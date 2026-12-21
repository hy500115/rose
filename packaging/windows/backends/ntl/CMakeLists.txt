cmake_minimum_required(VERSION 3.20)
project(windows_ntl LANGUAGES CXX)

if(NOT DEFINED NTL_SOURCE_DIR)
    message(FATAL_ERROR "Set NTL_SOURCE_DIR to an extracted WinNTL source tree")
endif()

file(TO_CMAKE_PATH "${NTL_SOURCE_DIR}" NTL_SOURCE_DIR)
file(GLOB NTL_SOURCES CONFIGURE_DEPENDS "${NTL_SOURCE_DIR}/src/*.cpp")
if(NOT NTL_SOURCES)
    message(FATAL_ERROR "No NTL sources found under ${NTL_SOURCE_DIR}/src")
endif()

add_library(ntl STATIC ${NTL_SOURCES})
target_include_directories(ntl PUBLIC "${NTL_SOURCE_DIR}/include")
target_compile_features(ntl PUBLIC cxx_std_11)
if(MSVC)
    target_compile_options(ntl PRIVATE /EHsc /bigobj /W0)
    target_compile_definitions(ntl PRIVATE _CRT_SECURE_NO_WARNINGS NOMINMAX)
    target_compile_options(ntl INTERFACE /bigobj)
endif()

set_target_properties(ntl PROPERTIES OUTPUT_NAME ntl)
