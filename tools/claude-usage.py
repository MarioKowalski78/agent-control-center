"""Read the native Claude Code Usage screen in a dedicated empty terminal."""
import fcntl
import os
import pty
import re
import select
import signal
import stat
import struct
import sys
import tempfile
import termios
import time

cli = sys.argv[1]
folder = os.path.join(tempfile.gettempdir(), f"acc-claude-usage-{os.getuid()}")
os.makedirs(folder, mode=0o700, exist_ok=True)
metadata = os.lstat(folder)
if not stat.S_ISDIR(metadata.st_mode) or metadata.st_uid != os.getuid() or metadata.st_mode & 0o077:
    sys.exit(1)
if os.listdir(folder):
    sys.exit(1)

env = dict(os.environ, TERM="xterm-256color", NO_COLOR="1", TZ="UTC", LANG="en_US.UTF-8", LC_ALL="en_US.UTF-8")
env.pop("CLAUDECODE", None)

pid, terminal = pty.fork()
if pid == 0:
    os.chdir(folder)
    os.execve(cli, [cli, "--safe-mode", "--permission-mode", "plan", "/usage"], env)

def stop(_signum, _frame):
    raise SystemExit(1)

signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)

def terminal_text(data):
    text = data.decode("utf-8", "replace")
    text = re.sub(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)", "", text)
    return re.sub(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|[()][A-Za-z0-9]|[78])", "", text)

try:
    os.set_blocking(terminal, False)
    fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    buffer = b""
    text = ""
    trust_selected = False
    ready_at = None
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        if ready_at is not None and time.monotonic() >= ready_at:
            break
        if not select.select([terminal], [], [], 0.1)[0]:
            continue
        try:
            chunk = os.read(terminal, 32768)
        except BlockingIOError:
            continue
        except OSError:
            break
        if not chunk:
            break
        buffer = (buffer + chunk)[-100000:]
        text = terminal_text(buffer)
        if not trust_selected and re.search(r"❯\s*No,\s*exit[\s\S]{0,80}Yes,\s*I\s*trust\s*this\s*folder", text):
            # This empty, owner-only directory is the entire scope of the trust choice.
            time.sleep(0.25)
            os.write(terminal, b"\x1b[B")
            time.sleep(0.15)
            os.write(terminal, b"\r")
            trust_selected = True
        if (ready_at is None and re.search(r"Current\s*session[\s\S]{0,350}\d+\s*%\s*used", text)
                and re.search(r"Current\s*week\s*\(\s*all\s*models\s*\)[\s\S]{0,350}\d+\s*%\s*used", text)):
            ready_at = time.monotonic() + 0.25
    print(text)
finally:
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    os.close(terminal)
    try:
        os.waitpid(pid, os.WNOHANG)
    except ChildProcessError:
        pass
