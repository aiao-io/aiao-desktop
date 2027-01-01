// Mica 的远程终端程序（ADESK-US-229，D-40）：开一个伪终端，在里面运行网关给出的命令。
//
//   mica-shell 行 列 程序 [参数…]
//   mica-shell mount 映像 文件夹     新建一个空的卷，挂在这个文件夹上，访达里不显示
//   mica-shell unmount 文件夹
//
// 标准输入输出是终端的原始字节。描述符 3 是控制通道，每行一个「行 列」改窗口大小；它关闭就表示网关要结束终端，
// 或网关自己没了。无论怎样结束，都把这个终端会话里剩下的进程一起结束，不留在后台。
// 参数 `TTY=` 会补上伪终端的路径：沙盒只放行这一个终端设备，路径要开了才知道。
// 参数 `MARK=` 会补上一个只用这一次的服务名，沙盒只对它放行。沙盒跟着进程走，脱离了终端也脱不掉，
// 所以按「能不能找这个服务」就能认出这个沙盒里的每一个进程。没有沙盒时只认会话里的。
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <signal.h>
#include <spawn.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/select.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>
#include <util.h>

#define DISK_IMAGES "/usr/bin/hdiutil"
enum { CONTROL = 3, CHUNK = 65536, EXIT_USAGE = 64, EXIT_SYSTEM = 71 };

struct buffer {
  char bytes[CHUNK];
  size_t start, end;
};

/* libsystem_sandbox 里的函数，没有公开的头文件；Chromium 也这样声明。 */
int sandbox_check(pid_t pid, const char *operation, int type, ...);
enum { GLOBAL_NAME = 2, NO_REPORT = 0x40000000 };

extern char **environ;
static int wake[2];
static char mark[64];

static void on_child(int signal_number) {
  (void)signal_number;
  int saved = errno;
  (void)write(wake[1], "", 1);
  errno = saved;
}

static bool parse_size(const char *rows, const char *columns, struct winsize *size) {
  long row = strtol(rows, NULL, 10), column = strtol(columns, NULL, 10);
  if (row < 1 || row > 1000 || column < 1 || column > 1000) return false;
  *size = (struct winsize){.ws_row = (unsigned short)row, .ws_col = (unsigned short)column};
  return true;
}

static void nonblocking(int descriptor) {
  fcntl(descriptor, F_SETFL, fcntl(descriptor, F_GETFL) | O_NONBLOCK);
}

static bool transient(ssize_t count) {
  return count < 0 && (errno == EAGAIN || errno == EINTR);
}

/** 读进空缓冲区；对方关闭或出错时返回 false。 */
static bool fill(int from, struct buffer *data) {
  ssize_t count = read(from, data->bytes, CHUNK);
  if (count <= 0) return transient(count);
  data->start = 0;
  data->end = (size_t)count;
  return true;
}

static bool drain(int to, struct buffer *data) {
  ssize_t count = write(to, data->bytes + data->start, data->end - data->start);
  if (count < 0) return transient(count);
  data->start += (size_t)count;
  return true;
}

static bool pending(const struct buffer *data) {
  return data->start < data->end;
}

/** 控制通道里可能一次来几行，只有最后一个完整的有用。 */
static bool control(int master, char *line, size_t limit, size_t *used) {
  ssize_t count = read(CONTROL, line + *used, limit - *used - 1);
  if (count <= 0) return transient(count);
  *used += (size_t)count;
  line[*used] = '\0';
  char *next, *row = line;
  while ((next = strchr(row, '\n'))) {
    *next = '\0';
    char *column = strchr(row, ' ');
    struct winsize size;
    if (column && parse_size(row, column + 1, &size)) ioctl(master, TIOCSWINSZ, &size);
    row = next + 1;
  }
  *used -= (size_t)(row - line);
  memmove(line, row, *used);
  return *used < limit - 1;
}

static bool may_find(pid_t pid, const char *service) {
  return sandbox_check(pid, "mach-lookup", GLOBAL_NAME | NO_REPORT, service) == 0;
}

/** 在这次的沙盒里。没有沙盒的、别的沙盒里什么服务都能找的，都不算。 */
static bool marked(pid_t pid) {
  return sandbox_check(pid, NULL, NO_REPORT) == 1 && may_find(pid, mark) &&
         !may_find(pid, "io.aiao.mica.terminal.none");
}

/** 给会话和沙盒里的每个进程发信号，返回还剩几个。 */
static int signal_session(pid_t session, int signal_number) {
  int capacity = proc_listallpids(NULL, 0) + 64;
  pid_t *pids = calloc((size_t)capacity, sizeof *pids);
  if (!pids) return 0;
  int count = proc_listallpids(pids, capacity * (int)sizeof *pids), found = 0;
  for (int index = 0; index < count; index++) {
    if (pids[index] <= 1 || (getsid(pids[index]) != session && !marked(pids[index]))) continue;
    found++;
    kill(pids[index], signal_number);
  }
  free(pids);
  return found;
}

/** 先请它们退出，半秒后还在的直接结束；结束的途中可能又有新的，所以多查几次。 */
static void end_session(pid_t session) {
  signal_session(session, SIGHUP);
  signal_session(session, SIGCONT);
  for (int round = 0; round < 10; round++) {
    while (waitpid(session, NULL, WNOHANG) > 0) continue;
    if (!signal_session(session, 0)) return;
    usleep(50 * 1000);
  }
  for (int round = 0; round < 20 && signal_session(session, SIGKILL); round++) {
    usleep(10 * 1000);
    while (waitpid(session, NULL, WNOHANG) > 0) continue;
  }
}

static void replace(char **command, const char *empty, char *value) {
  for (char **argument = command; *argument; argument++)
    if (!strcmp(*argument, empty)) *argument = value;
}

static void run_command(char **command, const char *tty) {
  static char device[80], marker[80];
  snprintf(device, sizeof device, "TTY=%s", tty);
  snprintf(marker, sizeof marker, "MARK=%s", mark);
  replace(command, "TTY=", device);
  replace(command, "MARK=", marker);
  struct termios settings;
  if (!tcgetattr(STDIN_FILENO, &settings)) {
    settings.c_iflag |= IUTF8;
    tcsetattr(STDIN_FILENO, TCSANOW, &settings);
  }
  sigset_t none;
  sigemptyset(&none);
  sigprocmask(SIG_SETMASK, &none, NULL);
  for (int number = 1; number < NSIG; number++) signal(number, SIG_DFL);
  for (int descriptor = CONTROL; descriptor < 256; descriptor++) close(descriptor);
  execv(command[0], command);
  _exit(127);
}

static int run(char *const command[]) {
  pid_t child;
  int status;
  if (posix_spawn(&child, command[0], NULL, NULL, command, environ)) return EXIT_SYSTEM;
  while (waitpid(child, &status, 0) < 0)
    if (errno != EINTR) return EXIT_SYSTEM;
  return WIFEXITED(status) ? WEXITSTATUS(status) : EXIT_SYSTEM;
}

/** 映像按实际写入的内容变大，删掉文件也不会缩小，关闭终端时整个丢掉；64 GB 只是上限。 */
static int mount_volume(char *image, char *folder) {
  int failed = run((char *[]){DISK_IMAGES, "create", "-quiet", "-size", "64g", "-type", "SPARSE", "-fs", "APFS",
                              "-layout", "NONE", "-volname", "mica-terminal", image, NULL});
  if (failed) return failed;
  return run((char *[]){DISK_IMAGES, "attach", "-quiet", "-nobrowse", "-noverify", "-noautofsck", "-owners", "on",
                        "-mountpoint", folder, image, NULL});
}

static int unmount_volume(char *folder) {
  return run((char *[]){DISK_IMAGES, "detach", "-quiet", "-force", folder, NULL});
}

int main(int argc, char **argv) {
  if (argc == 4 && !strcmp(argv[1], "mount")) return mount_volume(argv[2], argv[3]);
  if (argc == 3 && !strcmp(argv[1], "unmount")) return unmount_volume(argv[2]);
  struct winsize size;
  if (argc < 4 || !parse_size(argv[1], argv[2], &size) || argv[3][0] != '/' || fcntl(CONTROL, F_GETFD) < 0)
    return EXIT_USAGE;
  if (pipe(wake)) return EXIT_SYSTEM;
  nonblocking(wake[0]);
  nonblocking(wake[1]);
  signal(SIGPIPE, SIG_IGN);
  signal(SIGCHLD, on_child);

  snprintf(mark, sizeof mark, "io.aiao.mica.terminal.%08x%08x", arc4random(), arc4random());
  int master;
  char tty[64];
  pid_t child = forkpty(&master, tty, NULL, &size);
  if (child < 0) return EXIT_SYSTEM;
  if (child == 0) run_command(argv + 3, tty);

  for (int descriptor = 0; descriptor <= CONTROL; descriptor++) nonblocking(descriptor);
  nonblocking(master);
  static struct buffer input, output;
  char line[256];
  size_t used = 0;
  bool typing = true, reading = true;
  int status = 0;
  for (;;) {
    fd_set readable, writable;
    FD_ZERO(&readable);
    FD_ZERO(&writable);
    FD_SET(CONTROL, &readable);
    FD_SET(wake[0], &readable);
    if (typing && !pending(&input)) FD_SET(STDIN_FILENO, &readable);
    if (pending(&input)) FD_SET(master, &writable);
    if (reading && !pending(&output)) FD_SET(master, &readable);
    if (pending(&output)) FD_SET(STDOUT_FILENO, &writable);
    int highest = master > wake[0] ? master : wake[0];
    if (select(highest + 1, &readable, &writable, NULL, NULL) < 0) {
      if (errno == EINTR) continue;
      break;
    }
    if (FD_ISSET(CONTROL, &readable) && !control(master, line, sizeof line, &used)) break;
    if (FD_ISSET(STDOUT_FILENO, &writable) && !drain(STDOUT_FILENO, &output)) break;
    if (FD_ISSET(master, &writable) && !drain(master, &input)) input.start = input.end = 0;
    if (FD_ISSET(STDIN_FILENO, &readable)) typing = fill(STDIN_FILENO, &input);
    if (FD_ISSET(master, &readable)) reading = fill(master, &output);
    if (FD_ISSET(wake[0], &readable)) {
      char byte[64];
      while (read(wake[0], byte, sizeof byte) > 0) continue;
      if (waitpid(child, &status, WNOHANG) != child) continue;
      /* 系统等输出读完才让会话的首进程退出，这里只剩最后一点。 */
      fcntl(STDOUT_FILENO, F_SETFL, fcntl(STDOUT_FILENO, F_GETFL) & ~O_NONBLOCK);
      do
        while (pending(&output) && drain(STDOUT_FILENO, &output)) continue;
      while (!pending(&output) && fill(master, &output) && pending(&output));
      end_session(child);
      return WIFSIGNALED(status) ? 128 + WTERMSIG(status) : WEXITSTATUS(status);
    }
  }
  close(master);
  end_session(child);
  return 0;
}
