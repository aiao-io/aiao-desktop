// Mica 的远程终端程序（ADESK-US-229，D-40）：开一个伪终端，在里面运行网关给出的命令。
//
//   mica-shell 行 列 程序 [参数…]
//
// 标准输入输出是终端的原始字节。描述符 3 是控制通道，每行一个「行 列」改窗口大小；它关闭就表示网关要结束终端，
// 或网关自己没了。无论怎样结束，都把这个终端会话里剩下的进程一起结束，不留在后台。
// 参数 `TTY=` 会补上伪终端的路径：沙盒只放行这一个终端设备，路径要开了才知道。
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <signal.h>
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

enum { CONTROL = 3, CHUNK = 65536, EXIT_USAGE = 64, EXIT_SYSTEM = 71 };

struct buffer {
  char bytes[CHUNK];
  size_t start, end;
};

static int wake[2];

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

/** 给会话里的每个进程发信号，返回还剩几个。 */
static int signal_session(pid_t session, int signal_number) {
  int capacity = proc_listallpids(NULL, 0) + 64;
  pid_t *pids = calloc((size_t)capacity, sizeof *pids);
  if (!pids) return 0;
  int count = proc_listallpids(pids, capacity * (int)sizeof *pids), found = 0;
  for (int index = 0; index < count; index++) {
    if (pids[index] <= 1 || getsid(pids[index]) != session) continue;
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

static void run_command(char **command, const char *tty) {
  static char device[64];
  snprintf(device, sizeof device, "TTY=%s", tty);
  for (char **argument = command; *argument; argument++)
    if (!strcmp(*argument, "TTY=")) *argument = device;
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

int main(int argc, char **argv) {
  struct winsize size;
  if (argc < 4 || !parse_size(argv[1], argv[2], &size) || argv[3][0] != '/' || fcntl(CONTROL, F_GETFD) < 0)
    return EXIT_USAGE;
  if (pipe(wake)) return EXIT_SYSTEM;
  nonblocking(wake[0]);
  nonblocking(wake[1]);
  signal(SIGPIPE, SIG_IGN);
  signal(SIGCHLD, on_child);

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
