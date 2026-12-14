// Disposable #491 phase-1 guest agent.
// Listens on AF_VSOCK 1024 (API relay to 127.0.0.1:3001) and 1025 (clock control).
// The relay does not add headers or tokens; the app keeps sending its install token.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/vm_sockets.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/reboot.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/types.h>
#include <linux/reboot.h>
#include <sys/wait.h>
#include <unistd.h>
#include <time.h>
#include <unistd.h>

#define API_PORT 3001
#define VSOCK_API_PORT 1024
#define VSOCK_CLOCK_PORT 1025
#define ENV_MAX_BYTES (512 * 1024)

static int listen_vsock(unsigned int port) {
    int fd = socket(AF_VSOCK, SOCK_STREAM, 0);
    if (fd < 0) {
        perror("socket(AF_VSOCK)");
        return -1;
    }
    int one = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    struct sockaddr_vm addr;
    memset(&addr, 0, sizeof(addr));
    addr.svm_family = AF_VSOCK;
    addr.svm_cid = VMADDR_CID_ANY;
    addr.svm_port = port;
    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
        perror("bind(AF_VSOCK)");
        close(fd);
        return -1;
    }
    if (listen(fd, 32) < 0) {
        perror("listen(AF_VSOCK)");
        close(fd);
        return -1;
    }
    return fd;
}

static void relay_one(int client) {
    int upstream = socket(AF_INET, SOCK_STREAM, 0);
    if (upstream < 0) {
        close(client);
        return;
    }
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons(API_PORT);
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (connect(upstream, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
        close(client);
        close(upstream);
        return;
    }
    struct pollfd fds[2];
    fds[0].fd = client;
    fds[0].events = POLLIN;
    fds[1].fd = upstream;
    fds[1].events = POLLIN;
    char buf[65536];
    for (;;) {
        int ready = poll(fds, 2, -1);
        if (ready < 0) {
            if (errno == EINTR) continue;
            break;
        }
        for (int i = 0; i < 2; i++) {
            if (!(fds[i].revents & (POLLIN | POLLHUP | POLLERR))) continue;
            ssize_t n = read(fds[i].fd, buf, sizeof(buf));
            if (n <= 0) goto done;
            int other = 1 - i;
            ssize_t off = 0;
            while (off < n) {
                ssize_t w = write(fds[other].fd, buf + off, (size_t)(n - off));
                if (w <= 0) goto done;
                off += w;
            }
        }
    }
done:
    close(client);
    close(upstream);
}

static void serve_proxy(int listener) {
    for (;;) {
        int client = accept(listener, NULL, NULL);
        if (client < 0) {
            if (errno == EINTR) continue;
            break;
        }
        pid_t pid = fork();
        if (pid == 0) {
            close(listener);
            relay_one(client);
            _exit(0);
        }
        close(client);
        while (waitpid(-1, NULL, WNOHANG) > 0) {
        }
    }
}

/* Read one line, without consuming the bytes that follow it. Commands are short. */
static ssize_t read_line(int fd, char *buffer, size_t size) {
    size_t used = 0;
    while (used + 1 < size) {
        char character;
        ssize_t n = read(fd, &character, 1);
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (n == 0) break;
        if (character == '\n') break;
        buffer[used++] = character;
    }
    buffer[used] = '\0';
    return (ssize_t)used;
}

/* Write the environment owner-only, and the marker the boot oneshot waits on. The file lives on the
 * /run tmpfs, so the keys never reach the rootfs image on the Mac's disk; /opt/turno-env is a
 * symlink to it for the services that read the old path. */
static int take_environment(const char *path, const char *buffer, size_t used) {
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0600);
    if (fd < 0) return 0;
    size_t off = 0;
    int ok = 1;
    while (off < used) {
        ssize_t w = write(fd, buffer + off, used - off);
        if (w <= 0) {
            ok = 0;
            break;
        }
        off += (size_t)w;
    }
    close(fd);
    if (!ok) return 0;
    int marker = open("/run/turno-env.ready", O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (marker >= 0) close(marker);
    return 1;
}

static void serve_clock(int listener) {
    for (;;) {
        /*
         * ONLY THE HOST. This port sets the clock, writes the environment and powers the guest off.
         * The agents' commands run inside this guest; with vsock loopback a process here could
         * reach the port through the local CID, so a peer that is not the host gets nothing.
         */
        struct sockaddr_vm peer;
        socklen_t peer_len = sizeof(peer);
        memset(&peer, 0, sizeof(peer));
        int client = accept(listener, (struct sockaddr *)&peer, &peer_len);
        if (client < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (peer.svm_family != AF_VSOCK || peer.svm_cid != VMADDR_CID_HOST) {
            close(client);
            continue;
        }
        /*
         * A DEADLINE PER CONNECTION. This loop serves one client at a time, so a peer that announces
         * "ENV 1000" and sends less, or never ends its line, would hold the port forever: no clock,
         * no environment, no power-off (Sentinel B1, 06/12). Every read gives up after 5 s and the
         * request is answered as an error.
         */
        struct timeval deadline = {5, 0};
        setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &deadline, sizeof(deadline));
        char request[128];
        if (read_line(client, request, sizeof(request)) > 0) {
            char response[160];
            long long epoch = 0;
            long length = 0;
            int count = 0;
            if (sscanf(request, "ENV %ld", &length) == 1 && length > 0 &&
                length <= ENV_MAX_BYTES) {
                char *buffer = malloc((size_t)length + 1);
                size_t got = 0;
                if (buffer) {
                    while (got < (size_t)length) {
                        ssize_t n = read(client, buffer + got, (size_t)length - got);
                        if (n < 0) {
                            if (errno == EINTR) continue;
                            break;
                        }
                        if (n == 0) break;
                        got += (size_t)n;
                    }
                    buffer[got] = '\0';
                    /*
                     * ONE ENVIRONMENT PER BOOT. /run is a fresh tmpfs each boot; a marker already
                     * there means the host sent the environment once and the services have read it.
                     * A second write could replace the identity or the keys under a running server,
                     * so answer the refusal and leave the file alone.
                     */
                    int already = access("/run/turno-env.ready", F_OK) == 0;
                    int ok = got == (size_t)length && !already &&
                             take_environment("/run/turno-env", buffer, got);
                    snprintf(response, sizeof(response), ok ? "OK\n" : "ERR env\n");
                    free(buffer);
                } else {
                    snprintf(response, sizeof(response), "ERR env\n");
                }
            } else if (sscanf(request, "SET %lld %n", &epoch, &count) == 1 && epoch > 0) {
                struct timespec ts;
                ts.tv_sec = (time_t)epoch;
                ts.tv_nsec = 0;
                int rc = clock_settime(CLOCK_REALTIME, &ts);
                int saved = errno;
                time_t now = time(NULL);
                if (rc == 0) {
                    snprintf(response, sizeof(response), "OK %lld\n", (long long)now);
                } else {
                    snprintf(response, sizeof(response), "ERR clock_settime %d %lld\n",
                             saved, (long long)now);
                }
            } else if (strncmp(request, "SHUTDOWN", 8) == 0) {
                /* The M3 supervisor asks the guest to power off through this line. */
                sync();
                if (reboot(LINUX_REBOOT_CMD_POWER_OFF) != 0) {
                    snprintf(response, sizeof(response), "ERR reboot %d\n", errno);
                }
            } else if (strcmp(request, "GET") == 0 || strcmp(request, "GET\r") == 0) {
                /* Only GET itself. `sscanf("GET %n")` returned 0 for any line, so every malformed
                 * request was answered with the time and never with an error (Sentinel B-05). */
                snprintf(response, sizeof(response), "TIME %lld\n",
                         (long long)time(NULL));
            } else {
                snprintf(response, sizeof(response), "ERR bad-request\n");
            }
            size_t len = strlen(response);
            ssize_t off = 0;
            while (off < (ssize_t)len) {
                ssize_t w = write(client, response + off, len - (size_t)off);
                if (w <= 0) break;
                off += w;
            }
        }
        close(client);
    }
}


int main(int argc, char **argv) {
    signal(SIGCHLD, SIG_IGN);
    if (argc > 1 && strcmp(argv[1], "--api") == 0) {
        /* The phase-1 relay: vsock 1024 -> the API on 127.0.0.1:3001. One child per connection,
           and a connection that finds the API not up yet is closed instead of ending the relay. */
        int api = listen_vsock(VSOCK_API_PORT);
        if (api < 0) {
            fprintf(stderr, "guest agent: cannot listen for the API\n");
            return 1;
        }
        serve_proxy(api);
        return 0;
    }
    /* The clock/control
       port 1025, including the SHUTDOWN the M3 supervisor sends. */
    int clock = listen_vsock(VSOCK_CLOCK_PORT);
    if (clock < 0) {
        fprintf(stderr, "guest agent: cannot listen on vsock\n");
        return 1;
    }
    serve_clock(clock);
    return 0;
}
