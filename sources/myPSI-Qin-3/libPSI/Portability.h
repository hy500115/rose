#pragma once

// Compatibility layer for the POSIX socket code inherited from the Linux
// prototype. It translates API names and types without changing the protocol.

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#ifndef close
#define close closesocket
#endif

typedef WSAPOLLFD pollfd;
#ifndef poll
#define poll WSAPoll
#endif
#else
#include <arpa/inet.h>
#include <netdb.h>
#include <netinet/in.h>
#include <sys/poll.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/types.h>
#include <unistd.h>
#endif
