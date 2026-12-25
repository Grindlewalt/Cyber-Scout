"""Run a program on a pseudo-terminal and answer its questions (the installer's stand-in person).

    drive.py 'REGEX=answer' ... -- CMD...

Every prompt that ends in ": " gets the answer of the first REGEX that matches it, else just Enter. Prints the program's
output, then "PROMPTS n"; exits with the program's code (99: no end within 60 s)."""
import os, pty, re, select, sys, time

i = sys.argv.index("--")
rules, cmd = [a.split("=", 1) for a in sys.argv[1:i]], sys.argv[i + 1:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(cmd[0], cmd)
line, n, end = "", 0, time.time() + 60
while time.time() < end:
    if not select.select([fd], [], [], 0.5)[0]:
        continue
    try:
        d = os.read(fd, 65536).decode(errors="replace")
    except OSError:
        break
    if not d:
        break
    sys.stdout.write(d)
    line = (line + d).split("\n")[-1]
    if re.search(r"(\]|on|password): $", line):
        a = next((a for r, a in rules if re.search(r, line)), "")
        n += 1; line = ""
        os.write(fd, (a + "\n").encode())
else:
    os.kill(pid, 9); print("\nTIMED OUT"); sys.exit(99)
print(f"\nPROMPTS {n}")
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
