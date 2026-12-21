#ifndef EMP_NETWORK_IO_CHANNEL
#define EMP_NETWORK_IO_CHANNEL

#include <iostream>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <string>
#include "emp-tool/io/io_channel.h"
using std::string;

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#ifndef TCP_NODELAY
#define TCP_NODELAY 1
#endif
#else
#include <unistd.h>
#include <arpa/inet.h>
#include <sys/types.h>
#include <netinet/tcp.h>
#include <netinet/in.h>
#include <sys/socket.h>
#endif

namespace emp {

class NetIO: public IOChannel<NetIO> { public:
#ifdef _WIN32
	using socket_t = SOCKET;
	static constexpr socket_t invalid_socket = INVALID_SOCKET;

	static void ensure_winsock() {
		static const bool ready = []() {
			WSADATA data;
			WSAStartup(MAKEWORD(2, 2), &data);
			return true;
		}();
		(void)ready;
	}

	static bool loopback_only() {
		const char* value = std::getenv("PSI2P_BIND_LOOPBACK");
		return value && value[0] == '1';
	}

	static void close_socket(socket_t sock) {
		if (sock != invalid_socket)
			closesocket(sock);
	}
#else
	using socket_t = int;
	static constexpr socket_t invalid_socket = -1;

	static void ensure_winsock() {}

	static bool loopback_only() {
		const char* value = std::getenv("PSI2P_BIND_LOOPBACK");
		return value && value[0] == '1';
	}

	static void close_socket(socket_t sock) {
		if (sock >= 0)
			close(sock);
	}

	static void sleep_us(unsigned usec) {
		usleep(usec);
	}
#endif

	bool is_server;
	socket_t mysocket = invalid_socket;
	socket_t consocket = invalid_socket;
	string addr;
	int port;

	NetIO(const char * address, int port, bool quiet = false) {
		ensure_winsock();
		this->port = port & 0xFFFF;
		is_server = (address == nullptr);
		if (address == nullptr) {
			struct sockaddr_in dest;
			struct sockaddr_in serv;
			int socksize = sizeof(struct sockaddr_in);
			memset(&serv, 0, sizeof(serv));
			serv.sin_family = AF_INET;
			serv.sin_addr.s_addr = htonl(
				loopback_only() ? INADDR_LOOPBACK : INADDR_ANY);
			serv.sin_port = htons(port);
			mysocket = socket(AF_INET, SOCK_STREAM, 0);
			if (mysocket == invalid_socket) {
				perror("error: socket");
				exit(1);
			}
			int reuse = 1;
			setsockopt(mysocket, SOL_SOCKET, SO_REUSEADDR,
				(const char*)&reuse, sizeof(reuse));
			if (bind(mysocket, (struct sockaddr *)&serv, sizeof(struct sockaddr)) < 0) {
				perror("error: bind");
				exit(1);
			}
			if (listen(mysocket, 1) < 0) {
				perror("error: listen");
				exit(1);
			}
			consocket = accept(mysocket, (struct sockaddr *)&dest, &socksize);
			close_socket(mysocket);
			mysocket = invalid_socket;
		}
		else {
			addr = string(address);
			struct sockaddr_in dest;
			memset(&dest, 0, sizeof(dest));
			dest.sin_family = AF_INET;
			dest.sin_addr.s_addr = inet_addr(address);
			dest.sin_port = htons(port);

			while (1) {
				consocket = socket(AF_INET, SOCK_STREAM, 0);
				if (connect(consocket, (struct sockaddr *)&dest,
						sizeof(struct sockaddr)) == 0)
					break;
				close_socket(consocket);
				consocket = invalid_socket;
#ifdef _WIN32
				Sleep(1);
#else
				usleep(1000);
#endif
			}
		}
		set_nodelay();
		if (!quiet)
			std::cout << "connected\n";
	}

	void sync() {
		int tmp = 0;
		if (is_server) {
			send_data_internal(&tmp, 1);
			recv_data_internal(&tmp, 1);
		} else {
			recv_data_internal(&tmp, 1);
			send_data_internal(&tmp, 1);
			flush();
		}
	}

	~NetIO() {
		flush();
		close_socket(consocket);
	}

	void set_nodelay() {
		const int one = 1;
		setsockopt(consocket, IPPROTO_TCP, TCP_NODELAY,
			(const char*)&one, sizeof(one));
	}

	void set_delay() {
		const int zero = 0;
		setsockopt(consocket, IPPROTO_TCP, TCP_NODELAY,
			(const char*)&zero, sizeof(zero));
	}

	void flush() {}

	void send_data_internal(const void * data, int len) {
		int sent = 0;
		while (sent < len) {
			int res = send(consocket, (const char*)data + sent,
				len - sent, 0);
			if (res > 0) {
				sent += res;
			} else {
				fprintf(stderr, "error: net_send_data %d\n", res);
				exit(1);
			}
		}
	}

	void recv_data_internal(void * data, int len) {
		int received = 0;
		while (received < len) {
			int res = recv(consocket, (char*)data + received,
				len - received, 0);
			if (res > 0) {
				received += res;
			} else {
				fprintf(stderr, "error: net_recv_data %d\n", res);
				exit(1);
			}
		}
	}
};

}

#endif  // NETWORK_IO_CHANNEL
