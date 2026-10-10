import "server-only";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";

const execFileAsync = promisify(execFile);

/**
 * Runs the external parsers that read untrusted bytes (clamscan, pdfinfo,
 * pdftotext, python-docx, LibreOffice, pdftoppm, and the Python document
 * generators, whose spec the model wrote from case documents) with as little
 * of the worker's authority as this machine allows:
 *
 * - A minimal environment (PATH, HOME/TMPDIR in the job's work directory,
 *   a UTF-8 locale) instead of the worker's, which holds DATABASE_URL,
 *   QUEUE_DATABASE_URL, ANTHROPIC_API_KEY and the AWS keys.
 * - On the worker image (Linux, worker running as root, UNTRUSTED_TOOLS_UID
 *   and UNTRUSTED_TOOLS_GID set by Dockerfile.worker): as that unprivileged
 *   user, via util-linux `setpriv`, and with no network, via
 *   `unshare --net` (a new network namespace with no interfaces up), so a
 *   document's linked resources are never fetched and a parser exploit
 *   cannot reach the database, S3, Anthropic or Fly's private network.
 * - With UNTRUSTED_TOOLS_SANDBOX=required (set by Dockerfile.worker), a
 *   worker where that isolation is not available refuses to run the tools at
 *   all, so the scan or render fails closed with a clear message instead of
 *   running them with the worker's full authority.
 *
 * On a dev machine (Windows, or not root) only the minimal environment
 * applies; the tools usually are not installed there anyway.
 *
 * Outputs a tool wrote must be read back with readToolOutput, which refuses
 * symlinks and files the sandbox user did not create, so a compromised tool
 * cannot make the worker (root) read a file it may not.
 */

type SandboxMode =
  /** Unprivileged user and no network. */
  | { kind: "isolated"; uid: number; gid: number }
  /** Unprivileged user, but `unshare --net` failed: network still reachable. */
  | { kind: "unprivileged"; uid: number; gid: number }
  /** Same user as the worker; minimal environment only. */
  | { kind: "none"; reason: string };

let sandboxModePromise: Promise<SandboxMode> | null = null;

function parseId(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return id > 0 ? id : null;
}

function setprivArgs(uid: number, gid: number): string[] {
  return [`--reuid=${uid}`, `--regid=${gid}`, "--clear-groups", "--no-new-privs", "--"];
}

async function probe(command: string, args: string[]): Promise<boolean> {
  try {
    await execFileAsync(command, args, { timeout: 15_000, env: minimalEnv(process.cwd()) });
    return true;
  } catch {
    return false;
  }
}

async function detectSandboxMode(): Promise<SandboxMode> {
  if (process.platform !== "linux") return { kind: "none", reason: `not Linux (${process.platform})` };
  const uid = parseId(process.env.UNTRUSTED_TOOLS_UID);
  const gid = parseId(process.env.UNTRUSTED_TOOLS_GID);
  if (uid === null || gid === null) {
    return { kind: "none", reason: "UNTRUSTED_TOOLS_UID / UNTRUSTED_TOOLS_GID are not set" };
  }
  if (process.getuid?.() !== 0) {
    return { kind: "none", reason: "the worker is not running as root, so it cannot switch tools to another user" };
  }
  if (await probe("unshare", ["--net", "--", "setpriv", ...setprivArgs(uid, gid), "true"])) {
    return { kind: "isolated", uid, gid };
  }
  if (await probe("setpriv", [...setprivArgs(uid, gid), "true"])) {
    return { kind: "unprivileged", uid, gid };
  }
  return { kind: "none", reason: "setpriv (util-linux) could not switch to the sandbox user" };
}

function sandboxMode(): Promise<SandboxMode> {
  sandboxModePromise ??= detectSandboxMode();
  return sandboxModePromise;
}

/** One line for the worker's startup log: how untrusted tools will run here. */
export async function describeUntrustedToolSandbox(): Promise<string> {
  const mode = await sandboxMode();
  const required = sandboxRequired() ? " (UNTRUSTED_TOOLS_SANDBOX=required)" : "";
  switch (mode.kind) {
    case "isolated":
      return `isolated: uid ${mode.uid}, no network, minimal environment${required}`;
    case "unprivileged":
      return `PARTIAL: uid ${mode.uid} and a minimal environment, but NO network isolation (unshare --net failed)${required}`;
    case "none":
      return `NONE: minimal environment only, same user as the worker (${mode.reason})${required}`;
  }
}

function sandboxRequired(): boolean {
  return process.env.UNTRUSTED_TOOLS_SANDBOX === "required";
}

/**
 * The environment a tool gets: no secrets. Windows needs a few system
 * variables for any program (or the python3 Store alias) to start at all.
 */
function minimalEnv(workDir: string): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    HOME: workDir,
    TMPDIR: workDir,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PYTHONDONTWRITEBYTECODE: "1",
  };
  if (process.platform === "win32") {
    for (const name of ["SystemRoot", "SYSTEMROOT", "windir", "PATHEXT", "COMSPEC", "LOCALAPPDATA", "TEMP", "TMP"]) {
      if (process.env[name]) env[name] = process.env[name];
    }
  }
  // ProcessEnv (with Next's typing) insists on NODE_ENV; tools get none on purpose.
  return env as NodeJS.ProcessEnv;
}

/** Gives the sandbox user the work directory (and everything the worker put in it). */
async function chownTree(dir: string, uid: number, gid: number): Promise<void> {
  await fs.lchown(dir, uid, gid);
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await chownTree(full, uid, gid);
    else await fs.lchown(full, uid, gid);
  }
}

export class UntrustedToolSandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UntrustedToolSandboxError";
  }
}

/**
 * execFile for a tool that reads untrusted bytes, in `workDir` (which must
 * hold its inputs and receive its outputs). Resolves with stdout/stderr like
 * a promisified execFile and rejects with the same error shape (code,
 * stdout, stderr, killed); a binary missing inside the sandbox is reported
 * with code "ENOENT", as it would be without one.
 */
export async function execUntrusted(
  command: string,
  args: string[],
  options: { workDir: string; timeoutMs: number; maxBuffer?: number }
): Promise<{ stdout: string; stderr: string }> {
  const mode = await sandboxMode();
  if (sandboxRequired() && mode.kind !== "isolated") {
    throw new UntrustedToolSandboxError(
      `refused to run ${command}: this worker cannot isolate it (${await describeUntrustedToolSandbox()}), ` +
        "and UNTRUSTED_TOOLS_SANDBOX=required"
    );
  }

  let file = command;
  let argv = args;
  if (mode.kind === "isolated" || mode.kind === "unprivileged") {
    await chownTree(options.workDir, mode.uid, mode.gid);
    const dropUser = ["setpriv", ...setprivArgs(mode.uid, mode.gid), command, ...args];
    [file, ...argv] = mode.kind === "isolated" ? ["unshare", "--net", "--", ...dropUser] : dropUser;
  }

  try {
    const { stdout, stderr } = await execFileAsync(file, argv, {
      cwd: options.workDir,
      env: minimalEnv(options.workDir),
      timeout: options.timeoutMs,
      maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
      encoding: "utf8",
    });
    return { stdout, stderr };
  } catch (err) {
    // setpriv exits 127 with "failed to execute <command>" when the binary
    // is not on PATH; report it the way execFile reports a missing binary.
    const e = err as Error & { code?: string | number; stderr?: string };
    if (file !== command && e.code === 127 && /failed to execute/i.test(e.stderr ?? "")) {
      e.code = "ENOENT";
    }
    throw e;
  }
}

/**
 * Reads a file a sandboxed tool wrote. Refuses a symlink, a file with other
 * hard links, or (when tools run as the sandbox user) a file that user does
 * not own: otherwise a compromised tool could point its "output" at a file
 * only the worker may read, and the worker would store or send its contents.
 */
export async function readToolOutput(filePath: string): Promise<Buffer>;
export async function readToolOutput(filePath: string, encoding: "utf-8"): Promise<string>;
export async function readToolOutput(filePath: string, encoding?: "utf-8"): Promise<Buffer | string> {
  const mode = await sandboxMode();
  // O_NOFOLLOW is POSIX only; on Windows the lstat check below still applies.
  const noFollow = fsConstants.O_NOFOLLOW ?? 0;
  const handle = await fs.open(filePath, fsConstants.O_RDONLY | noFollow);
  try {
    const [linkStat, stat] = await Promise.all([fs.lstat(filePath), handle.stat()]);
    const expectedOwner = mode.kind === "none" ? null : mode.uid;
    if (
      linkStat.isSymbolicLink() ||
      !stat.isFile() ||
      stat.nlink > 1 ||
      linkStat.ino !== stat.ino ||
      (expectedOwner !== null && stat.uid !== expectedOwner)
    ) {
      throw new Error(`refused to read ${path.basename(filePath)}: it is not a plain file written by the tool`);
    }
    const bytes = await handle.readFile();
    return encoding ? bytes.toString("utf-8") : bytes;
  } finally {
    await handle.close();
  }
}
