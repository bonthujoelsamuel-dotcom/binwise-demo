/*
 * serve.c — a tiny zero-dependency static file server for local development
 * and phone testing of BinWise (no Node.js / Python required).
 *
 * Usage:
 *   gcc tools/serve.c -O2 -o tools/serve          (macOS / Linux / MSYS2)
 *   gcc tools/serve.c -O2 -o tools/serve.exe -lws2_32   (Windows / MSYS2)
 *   ./tools/serve  [port] [docroot]
 *
 *   port   (default 8000)   TCP port to listen on
 *   docroot(default .)      directory to serve
 *
 * Example: ./tools/serve 8000 .   then open http://localhost:8000 on your phone
 * (your phone and computer must be on the same Wi-Fi; use the computer's LAN IP).
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>

#ifdef _WIN32
  #include <winsock2.h>
  #include <windows.h>
  #define CLOSESOCK closesocket
  #define snprintf _snprintf
  typedef int socklen_t;
#else
  #include <unistd.h>
  #include <sys/socket.h>
  #include <netinet/in.h>
  #include <arpa/inet.h>
  #include <errno.h>
  #define CLOSESOCK close
  typedef int SOCKET;
  #define INVALID_SOCKET (-1)
  #define SOCKET_ERROR (-1)
#endif

#define BUFSZ 65536
#define MAX_PATH_LEN 4096

static const char *mime_for(const char *path) {
    const char *dot = strrchr(path, '.');
    if (!dot) return "application/octet-stream";
    if (!strcmp(dot, ".html") || !strcmp(dot, ".htm")) return "text/html; charset=utf-8";
    if (!strcmp(dot, ".js"))    return "text/javascript; charset=utf-8";
    if (!strcmp(dot, ".mjs"))   return "text/javascript; charset=utf-8";
    if (!strcmp(dot, ".css"))   return "text/css; charset=utf-8";
    if (!strcmp(dot, ".json"))  return "application/json; charset=utf-8";
    if (!strcmp(dot, ".webmanifest")) return "application/manifest+json; charset=utf-8";
    if (!strcmp(dot, ".png"))   return "image/png";
    if (!strcmp(dot, ".jpg") || !strcmp(dot, ".jpeg")) return "image/jpeg";
    if (!strcmp(dot, ".svg"))   return "image/svg+xml";
    if (!strcmp(dot, ".ico"))   return "image/x-icon";
    if (!strcmp(dot, ".txt"))   return "text/plain; charset=utf-8";
    if (!strcmp(dot, ".md"))    return "text/markdown; charset=utf-8";
    if (!strcmp(dot, ".woff2")) return "font/woff2";
    if (!strcmp(dot, ".woff"))  return "font/woff";
    return "application/octet-stream";
}

static void send_all(SOCKET fd, const char *buf, size_t n) {
    size_t off = 0;
    while (off < n) {
        int w = (int)send(fd, buf + off, (int)(n - off), 0);
        if (w <= 0) return;
        off += (size_t)w;
    }
}

static void send_status(SOCKET fd, const char *status, const char *ctype,
                        long len, const char *body) {
    char hdr[1024];
    int h = snprintf(hdr, sizeof hdr,
        "HTTP/1.1 %s\r\n"
        "Content-Type: %s\r\n"
        "Content-Length: %ld\r\n"
        "Connection: close\r\n"
        "Cache-Control: no-cache\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        "\r\n",
        status, ctype, len);
    send_all(fd, hdr, (size_t)h);
    if (body && len > 0) send_all(fd, body, (size_t)len);
}

static void handle_client(SOCKET fd) {
    char req[8192];
    int got = 0;
    /* read request head */
    while (got < (int)sizeof req - 1) {
        int n = (int)recv(fd, req + got, (int)sizeof req - 1 - (size_t)got, 0);
        if (n <= 0) break;
        got += n;
        req[got] = '\0';
        if (strstr(req, "\r\n\r\n")) break;
    }
    req[got] = '\0';

    char method[16] = {0}, path[MAX_PATH_LEN] = {0};
    if (sscanf(req, "%15s %4095s", method, path) != 2) {
        CLOSESOCK(fd);
        return;
    }

    /* HEAD: same as GET without body */
    int want_body = 1;
    if (!strcmp(method, "HEAD")) want_body = 0;
    else if (strcmp(method, "GET")) {
        send_status(fd, "405 Method Not Allowed", "text/plain", 0, NULL);
        CLOSESOCK(fd);
        return;
    }

    /* decode %XX and strip query string */
    char decoded[MAX_PATH_LEN];
    int di = 0;
    for (int i = 0; path[i] && path[i] != '?' && di < MAX_PATH_LEN - 1; i++) {
        if (path[i] == '%' && isxdigit((unsigned char)path[i+1]) && isxdigit((unsigned char)path[i+2])) {
            char hex[3] = { path[i+1], path[i+2], 0 };
            decoded[di++] = (char)strtol(hex, NULL, 16);
            i += 2;
        } else {
            decoded[di++] = path[i];
        }
    }
    decoded[di] = '\0';

    /* normalize: reject any path escaping the docroot */
    if (strstr(decoded, "..")) {
        send_status(fd, "403 Forbidden", "text/plain", 0, NULL);
        CLOSESOCK(fd);
        return;
    }

    /* map '/' to index.html */
    char rel[MAX_PATH_LEN];
    if (!strcmp(decoded, "/") || !strcmp(decoded, "")) {
        snprintf(rel, sizeof rel, "index.html");
    } else {
        snprintf(rel, sizeof rel, "%s", decoded + 1);
    }

    FILE *f = fopen(rel, "rb");
    if (!f) {
        send_status(fd, "404 Not Found", "text/plain; charset=utf-8", 9, "not found");
        CLOSESOCK(fd);
        return;
    }

    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    fseek(f, 0, SEEK_SET);

    char *body = NULL;
    if (want_body) {
        body = (char *)malloc(sz > 0 ? (size_t)sz : 1);
        if (sz > 0 && fread(body, 1, (size_t)sz, f) != (size_t)sz) {
            free(body);
            fclose(f);
            send_status(fd, "500 Internal Server Error", "text/plain", 0, NULL);
            CLOSESOCK(fd);
            return;
        }
    }
    fclose(f);

    send_status(fd, "200 OK", mime_for(rel), sz, body);
    free(body);
    CLOSESOCK(fd);
}

int main(int argc, char **argv) {
    int port = 8000;
    if (argc > 1) port = atoi(argv[1]);
    if (port <= 0 || port > 65535) {
        fprintf(stderr, "bad port: %s\n", argv[1]);
        return 1;
    }

#ifdef _WIN32
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
        fprintf(stderr, "WSAStartup failed\n");
        return 1;
    }
#endif

    SOCKET srv = socket(AF_INET, SOCK_STREAM, 0);
    if (srv == INVALID_SOCKET) {
        fprintf(stderr, "socket() failed\n");
        return 1;
    }
    int one = 1;
    setsockopt(srv, SOL_SOCKET, SO_REUSEADDR, (const char *)&one, sizeof one);

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof addr);
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_ANY);
    addr.sin_port = htons((unsigned short)port);

    if (bind(srv, (struct sockaddr *)&addr, sizeof addr) != 0) {
        fprintf(stderr, "bind() failed on port %d (is it in use?)\n", port);
        return 1;
    }
    if (listen(srv, 16) != 0) {
        fprintf(stderr, "listen() failed\n");
        return 1;
    }

    printf("serving '.' on http://localhost:%d  (Ctrl+C to stop)\n", port);
    fflush(stdout);

    for (;;) {
        struct sockaddr_in cli;
        socklen_t cli_len = sizeof cli;
        SOCKET c = accept(srv, (struct sockaddr *)&cli, &cli_len);
        if (c == INVALID_SOCKET) continue;
        handle_client(c);
    }
    return 0;
}
