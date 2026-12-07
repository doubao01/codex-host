/**
 * Stable identity for the local Model Gateway.
 *
 * Harness processes receive the Gateway endpoint and token through their
 * environment, and an operating system never lets those values change inside a
 * running process. Regenerating them on every Host start therefore invalidates
 * every already-running Harness, which forces session rebuilds. Persisting the
 * pair keeps earlier processes usable across restarts.
 *
 * The token is a bearer credential: it stays in a `0o600` file inside a `0o700`
 * directory and is never written to diagnostics.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";

const TOKEN_FILE_NAME = "model-gateway-token";
const PORT_FILE_NAME = "model-gateway-port";

/** A persisted Gateway identity. */
export interface GatewayIdentity {
  readonly token: string;
  readonly port: number;
}

const TOKEN_PATTERN = /^[0-9a-f]{64}$/u;

function isFileSystemError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}

/** A 64-hex-character token, reused when the stored one is still well formed. */
async function readOrCreateToken(file: string): Promise<string> {
  try {
    const stored = (await readFile(file, "utf8")).trim();
    if (TOKEN_PATTERN.test(stored)) {
      // Repair permissions widened by an earlier version or a manual edit.
      await chmod(file, 0o600).catch(() => undefined);
      return stored;
    }
  } catch (error) {
    if (!isFileSystemError(error) || error.code !== "ENOENT") throw error;
  }
  const token = randomBytes(32).toString("hex");
  await writeFile(file, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  return token;
}

/** Whether a loopback listener can still take this port. */
async function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.unref();
    probe.once("error", () => resolve(false));
    probe.listen({ host: "127.0.0.1", port }, () => {
      probe.close(() => resolve(true));
    });
  });
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.once("error", reject);
    probe.listen({ host: "127.0.0.1", port: 0 }, () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error("Failed to allocate a Model Gateway loopback port"));
      });
    });
  });
}

/**
 * Reuses the stored port while it is still free. A port taken by another
 * process cannot be reused, and the caller accepts that earlier Harness
 * processes lose their endpoint in exchange for a working Gateway.
 */
async function readOrAllocatePort(file: string): Promise<number> {
  try {
    const stored = Number((await readFile(file, "utf8")).trim());
    if (Number.isInteger(stored) && stored > 0 && stored < 65_536 && (await isPortFree(stored))) {
      await chmod(file, 0o600).catch(() => undefined);
      return stored;
    }
  } catch (error) {
    if (!isFileSystemError(error) || error.code !== "ENOENT") throw error;
  }
  const port = await allocateFreePort();
  await writeFile(file, `${port}\n`, { encoding: "utf8", mode: 0o600 });
  return port;
}

/** Reads the persisted identity, creating whatever is missing. */
export async function loadOrCreateGatewayIdentity(
  dataDirectory: string,
): Promise<GatewayIdentity> {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 }).catch(() => undefined);
  const token = await readOrCreateToken(path.join(dataDirectory, TOKEN_FILE_NAME));
  const port = await readOrAllocatePort(path.join(dataDirectory, PORT_FILE_NAME));
  return { token, port };
}

/** Paths this module owns; exported so tests and diagnostics can name them. */
export function gatewayIdentityPaths(dataDirectory: string): {
  token: string;
  port: string;
} {
  return {
    token: path.join(dataDirectory, TOKEN_FILE_NAME),
    port: path.join(dataDirectory, PORT_FILE_NAME),
  };
}
