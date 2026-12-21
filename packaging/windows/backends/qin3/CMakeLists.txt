cmake_minimum_required(VERSION 3.20)
project(qin3_windows LANGUAGES CXX)

foreach(required IN ITEMS
        QIN3_SOURCE_DIR
        LIBOTE_SOURCE_DIR
        LIBOTE_BUILD_DIR
        RELIC_INCLUDE_DIR
        RELIC_LIBRARY
        NTL_INCLUDE_DIR
        NTL_LIBRARY
        BOOST_INCLUDE_DIR
        BITPOLYMUL_LIBRARY)
    if(NOT DEFINED ${required} OR "${${required}}" STREQUAL "")
        message(FATAL_ERROR "Missing required CMake variable: ${required}")
    endif()
endforeach()

file(TO_CMAKE_PATH "${QIN3_SOURCE_DIR}" QIN3_SOURCE_DIR)
file(TO_CMAKE_PATH "${LIBOTE_SOURCE_DIR}" LIBOTE_SOURCE_DIR)
file(TO_CMAKE_PATH "${LIBOTE_BUILD_DIR}" LIBOTE_BUILD_DIR)

set(QIN3_PSI_SOURCES
    "${QIN3_SOURCE_DIR}/libPSI/TPsiSender.cpp"
    "${QIN3_SOURCE_DIR}/libPSI/TPsiReceiver.cpp"
    "${QIN3_SOURCE_DIR}/libPSI/ShamirSSScheme.cpp")

add_library(qin3psi STATIC ${QIN3_PSI_SOURCES})
target_compile_features(qin3psi PUBLIC cxx_std_20)
target_include_directories(qin3psi PUBLIC
    "${QIN3_SOURCE_DIR}"
    "${QIN3_SOURCE_DIR}/libPSI"
    "${LIBOTE_SOURCE_DIR}"
    "${LIBOTE_SOURCE_DIR}/cryptoTools"
    "${LIBOTE_BUILD_DIR}"
    "${LIBOTE_BUILD_DIR}/cryptoTools"
    "${LIBOTE_BUILD_DIR}/libOTe"
    "${RELIC_INCLUDE_DIR}"
    "${NTL_INCLUDE_DIR}"
    "${BOOST_INCLUDE_DIR}")
target_compile_definitions(qin3psi PUBLIC
    NOMINMAX
    _CRT_SECURE_NO_WARNINGS
    WIN32_LEAN_AND_MEAN)

add_executable(frontend
    "${QIN3_SOURCE_DIR}/frontend/main.cpp"
    "${QIN3_SOURCE_DIR}/frontend/TpsiMain.cpp"
    "${CMAKE_CURRENT_LIST_DIR}/boost_throw_exception.cpp")
target_compile_features(frontend PRIVATE cxx_std_20)
target_include_directories(frontend PRIVATE
    "${QIN3_SOURCE_DIR}"
    "${QIN3_SOURCE_DIR}/frontend"
    "${QIN3_SOURCE_DIR}/libPSI"
    "${LIBOTE_SOURCE_DIR}"
    "${LIBOTE_SOURCE_DIR}/cryptoTools"
    "${LIBOTE_BUILD_DIR}"
    "${LIBOTE_BUILD_DIR}/cryptoTools"
    "${LIBOTE_BUILD_DIR}/libOTe"
    "${RELIC_INCLUDE_DIR}"
    "${NTL_INCLUDE_DIR}"
    "${BOOST_INCLUDE_DIR}")
target_compile_options(frontend PRIVATE /bigobj /EHsc /openmp /utf-8)
target_compile_options(qin3psi PRIVATE /bigobj /EHsc /openmp /utf-8)
target_link_libraries(frontend PRIVATE
    qin3psi
    "${LIBOTE_BUILD_DIR}/libOTe/libOTe.lib"
    "${LIBOTE_BUILD_DIR}/cryptoTools/cryptoTools/cryptoTools.lib"
    "${BITPOLYMUL_LIBRARY}"
    "${RELIC_LIBRARY}"
    "${NTL_LIBRARY}"
    ws2_32
    crypt32
    bcrypt)

if(DEFINED COPROTO_LIBRARY)
    target_link_libraries(frontend PRIVATE "${COPROTO_LIBRARY}")
endif()
if(DEFINED MACORO_LIBRARY)
    target_link_libraries(frontend PRIVATE "${MACORO_LIBRARY}")
endif()
foreach(boost_lib IN LISTS BOOST_LIBRARIES)
    target_link_libraries(frontend PRIVATE "${boost_lib}")
endforeach()

set_target_properties(frontend PROPERTIES
    OUTPUT_NAME "frontend"
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
