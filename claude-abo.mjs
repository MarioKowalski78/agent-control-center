import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import { promisify } from "node:util";

const exec = promisify(execFile);
const service = "org.agentcontrolcenter.agent-control-center.claude-abo";
export const isClaudeAboToken = value => typeof value === "string" && /^sk-ant-oat[0-9]{2}-[A-Za-z0-9_-]{20,}$/.test(value);

export async function readClaudeAboToken(signal) {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await exec("/usr/bin/security", ["find-generic-password", "-a", userInfo().username, "-s", service, "-w"],
      { signal, timeout: 5000, maxBuffer: 4096 });
    const token = stdout.trim();
    return isClaudeAboToken(token) ? token : null;
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (error.code === 44) return null;
    // Process output and error objects stay private because this command reads a secret.
    throw new Error("Claude-Abo-Token konnte nicht aus dem macOS-Schlüsselbund gelesen werden.");
  }
}
