import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  applyMagpieAgentConfig,
  fetchMagpieAgentConfig,
  isMagpieConfigurableAgent,
  MAGPIE_CONFIGURABLE_AGENTS,
} from "../src/gateway/magpie-agent-config.js";

const servers: Array<() => Promise<void>> = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((close) => close()));
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true })));
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "codexhost-magpie-config-"));
  directories.push(directory);
  return directory;
}

/** Stand-in for Magpie's agent-config route. */
async function fakeGateway(
  respond: (body: unknown) => { status: number; body: string },
): Promise<{ endpoint: string; requests: unknown[] }> {
  const requests: unknown[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.once("end", () => {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        // leave null
      }
      requests.push(parsed);
      const result = respond(parsed);
      response.writeHead(result.status, { "content-type": "application/json" });
      response.end(result.body);
    });
  });
  await new Promise<void>((resolve) => server.listen({ host: "127.0.0.1", port: 0 }, resolve));
  servers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address() as AddressInfo;
  return { endpoint: `http://127.0.0.1:${address.port}`, requests };
}

describe("Magpie agent configuration", () => {
  it("only claims the agents Magpie can generate for", () => {
    expect(MAGPIE_CONFIGURABLE_AGENTS).toEqual(["codex", "claude-code", "opencode", "dsh"]);
    expect(isMagpieConfigurableAgent("codex")).toBe(true);
    expect(isMagpieConfigurableAgent("pi")).toBe(false);
  });

  it("sends the agent, gateway and key variable, then parses the files", async () => {
    const gateway = await fakeGateway(() => ({
      status: 200,
      body: JSON.stringify({
        agent: "opencode",
        model: "deepseek/deepseek-chat",
        files: [
          {
            path: ".config/opencode/opencode.json",
            content: '{"provider":{}}',
            mode: "0644",
          },
        ],
      }),
    }));

    const result = await fetchMagpieAgentConfig({
      endpoint: gateway.endpoint,
      agent: "opencode",
      keyEnv: "CODEXHOST_MODEL_GATEWAY_TOKEN",
      models: ["deepseek/deepseek-chat"],
    });

    expect(gateway.requests[0]).toEqual({
      agent: "opencode",
      gateway: gateway.endpoint,
      key_env: "CODEXHOST_MODEL_GATEWAY_TOKEN",
      models: ["deepseek/deepseek-chat"],
    });
    expect(result).toEqual({
      agent: "opencode",
      model: "deepseek/deepseek-chat",
      files: [{ path: ".config/opencode/opencode.json", content: '{"provider":{}}', mode: "0644" }],
    });
  });

  it("returns null when the gateway rejects the agent", async () => {
    const gateway = await fakeGateway(() => ({
      status: 422,
      body: JSON.stringify({ error: "agent_config_unsupported" }),
    }));
    await expect(
      fetchMagpieAgentConfig({ endpoint: gateway.endpoint, agent: "codex" }),
    ).resolves.toBeNull();
  });

  it("returns null when nothing answers", async () => {
    await expect(
      fetchMagpieAgentConfig({ endpoint: "http://127.0.0.1:1", agent: "codex" }, 300),
    ).resolves.toBeNull();
  });

  it("writes generated files under the home directory", async () => {
    const home = await temporaryDirectory();
    const written = await applyMagpieAgentConfig(
      {
        agent: "codex",
        files: [
          { path: ".codex/config.toml", content: 'model = "x"\n' },
          { path: "nested/dir/file.json", content: "{}\n" },
        ],
      },
      home,
    );
    expect(written).toHaveLength(2);
    expect(await readFile(path.join(home, ".codex/config.toml"), "utf8")).toBe('model = "x"\n');
    expect(await readFile(path.join(home, "nested/dir/file.json"), "utf8")).toBe("{}\n");
  });

  it("refuses to write outside the home directory", async () => {
    const home = await temporaryDirectory();
    const written = await applyMagpieAgentConfig(
      {
        agent: "codex",
        files: [
          { path: "../../escape.txt", content: "nope" },
          { path: ".codex/ok.toml", content: "ok\n" },
        ],
      },
      home,
    );
    // The escaping path is skipped; the safe one is still written.
    expect(written).toHaveLength(1);
    expect(written[0]).toBe(path.join(home, ".codex/ok.toml"));
  });
});
