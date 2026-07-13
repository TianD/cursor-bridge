import type { ChildProcess } from "node:child_process";

export function killProcess(proc: ChildProcess): void {
  if (proc.exitCode !== null || proc.killed) return;
  proc.kill("SIGTERM");
  setTimeout(() => {
    if (proc.exitCode === null && !proc.killed) {
      proc.kill("SIGKILL");
    }
  }, 3000).unref();
}
