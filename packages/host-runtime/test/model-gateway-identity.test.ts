import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  gatewayIdentityPaths,
  loadOrCreateGatewayIdentity,
} from "../src/gateway/model-gateway-identity.js";
import { startModelGateway } from "../src/model-gateway-server.js";

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "codexhost-gateway-identity-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

/** Holds a loopback port so a stored one looks taken. */
async function occupyPort(): Promise<{ port: number; release: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({
        port,
        release: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

describe("Model Gateway identity", () => {
  it("reuses the stored token and port across loads", async () => {
    const directory = await temporaryDirectory();
    const first = await loadOrCreateGatewayIdentity(directory);
    const second = await loadOrCreateGatewayIdentity(directory);

    expect(first.token).toMatch(/^[0-9a-f]{64}$/u);
    expect(second).toEqual(first);
  });

  it("creates the token file readable only by the owner", async () => {
    const directory = await temporaryDirectory();
    const identity = await loadOrCreateGatewayIdentity(directory);
    const paths = gatewayIdentityPaths(directory);

    expect((await readFile(paths.token, "utf8")).trim()).toBe(identity.token);
    // Windows reports synthetic modes, so POSIX permission bits only mean
    // something where the platform actually stores them.
    if (process.platform !== "win32") {
      expect((await stat(paths.token)).mode & 0o777).toBe(0o600);
      expect((await stat(paths.port)).mode & 0o777).toBe(0o600);
    }
  });

  it("replaces a corrupted token instead of trusting it", async () => {
    const directory = await temporaryDirectory();
    const paths = gatewayIdentityPaths(directory);
    await loadOrCreateGatewayIdentity(directory);
    await writeFile(paths.token, "not-a-token\n", "utf8");

    const recovered = await loadOrCreateGatewayIdentity(directory);
    expect(recovered.token).toMatch(/^[0-9a-f]{64}$/u);
    expect(recovered.token).not.toBe("not-a-token");
  });

  it("moves to another port when the stored one is taken", async () => {
    const directory = await temporaryDirectory();
    const first = await loadOrCreateGatewayIdentity(directory);
    const held = await occupyPort();
    try {
      // Point the stored port at the held one so the next load must move.
      await writeFile(gatewayIdentityPaths(directory).port, `${held.port}\n`, "utf8");
      const moved = await loadOrCreateGatewayIdentity(directory);
      expect(moved.port).not.toBe(held.port);
      expect(moved.token).toBe(first.token);
    } finally {
      await held.release();
    }
  });

  it("serves requests with a persisted identity and keeps the same endpoint", async () => {
    const directory = await temporaryDirectory();
    const identity = await loadOrCreateGatewayIdentity(directory);
    const providers = {
      getProvider: () => null,
      listPool: () => [],
      defaultProviderForWireFormat: () => null,
    };

    const first = await startModelGateway({ providers, identity });
    try {
      expect(first.token).toBe(identity.token);
      expect(new URL(first.endpoint).port).toBe(String(identity.port));
      const response = await fetch(`${first.endpoint}/v1/models`, {
        headers: { authorization: `Bearer ${first.token}` },
      });
      expect(response.status).toBe(200);
    } finally {
      await first.close();
    }

    // A later Gateway on the same identity must answer on the same coordinates.
    const second = await startModelGateway({ providers, identity });
    try {
      expect(second.endpoint).toBe(first.endpoint);
      expect(second.token).toBe(first.token);
    } finally {
      await second.close();
    }
  });

  it("falls back to an ephemeral port when the persisted one cannot be bound", async () => {
    const directory = await temporaryDirectory();
    const identity = await loadOrCreateGatewayIdentity(directory);
    const held = await occupyPort();
    try {
      const gateway = await startModelGateway({
        providers: {
          getProvider: () => null,
          listPool: () => [],
          defaultProviderForWireFormat: () => null,
        },
        identity: { token: identity.token, port: held.port },
      });
      try {
        expect(gateway.token).toBe(identity.token);
        expect(new URL(gateway.endpoint).port).not.toBe(String(held.port));
      } finally {
        await gateway.close();
      }
    } finally {
      await held.release();
    }
  });

  it("keeps the ephemeral behaviour when no identity is supplied", async () => {
    const first = await startModelGateway({
      providers: {
        getProvider: () => null,
        listPool: () => [],
        defaultProviderForWireFormat: () => null,
      },
    });
    const second = await startModelGateway({
      providers: {
        getProvider: () => null,
        listPool: () => [],
        defaultProviderForWireFormat: () => null,
      },
    });
    try {
      expect(first.token).not.toBe(second.token);
      expect(first.endpoint).not.toBe(second.endpoint);
    } finally {
      await first.close();
      await second.close();
    }
  });
});
