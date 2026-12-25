import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAgents, MAX_AGENT_PANES, serveAgents } from "../src/main/agents.js";
import { placePane } from "../src/renderer/src/terminals.js";

const cwd = os.tmpdir();
const CLI = path.resolve("src/main/hub-cli.cjs");
let server: { close: () => void } | null = null;
let count = 0;

afterEach(() => { server?.close(); server = null; });

function setup() {
  const screen = { text: "", sent: [] as [string, any][] };
  const agents = createAgents(async (type: string, payload: any) => {
    screen.sent.push([type, payload]);
    if (type === "open") return { hidden: false };
    if (type === "read") return screen.text;
    return undefined;
  });
  const print = (paneId: string, text: string) => { screen.text = text; agents.output(paneId); };
  return { agents, screen, print };
}

function start(agents: any) {
  const pipe = process.platform === "win32"
    ? `\\\\.\\pipe\\hub-test-${process.pid}-${++count}`
    : path.join(cwd, `hub-test-${process.pid}-${++count}.sock`);
  const served = serveAgents(agents, pipe, () => {});
  server = served.server;
  return (args: string[], token = served.token) =>
    new Promise<{ code: number; out: string }>((resolve) => {
      execFile(process.execPath, [CLI, ...args], { env: { ...process.env, CLAUDE_HUB_PIPE: pipe, CLAUDE_HUB_TOKEN: token } },
        (err, stdout, stderr) => resolve({ code: err ? Number(err.code) : 0, out: stdout + stderr }));
    });
}

describe("agents", () => {
  it("refuses bad names, folders, shells and a second copy that is still running", async () => {
    const { agents } = setup();
    const open = async (o = {}) => agents.run("open", { name: "api", command: "x", cwd, ...o });
    await expect(open({ name: "../a" })).rejects.toThrow("Invalid name");
    await expect(open({ cwd: path.join(cwd, "nope-nope") })).rejects.toThrow("Folder not found");
    await expect(open({ shell: "zsh" })).rejects.toThrow("Unknown shell");
    await open();
    await expect(open()).rejects.toThrow("already running");
  });

  it("reuses the name after the process exits and replaces its pane", async () => {
    const { agents, screen } = setup();
    await agents.run("open", { name: "api", command: "x", cwd });
    agents.exited("agent-1", 3);
    await agents.run("open", { name: "api", command: "x", cwd });
    expect(screen.sent.at(-1)).toEqual(["open", { paneId: "agent-2", title: "api: x", cwd, beside: null, replaces: "agent-1" }]);
  });

  it("opens a plain terminal when there is no command", async () => {
    const { agents, screen } = setup();
    const pane = await agents.run("open", { name: "shell", cwd, beside: "pane-2" });
    expect(pane).toMatchObject({ command: null, shell: "powershell", state: "running" });
    expect(screen.sent.at(-1)).toEqual(["open", { paneId: "agent-1", title: "shell", cwd, beside: "pane-2", replaces: null }]);
    await expect(agents.run("open", { name: "b", command: " ", cwd })).rejects.toThrow("Empty command");
  });

  it("puts the new pane right after the one that asked, or where the old one was", () => {
    const list = ["a", "b", "c"].map((paneId) => ({ paneId }));
    const ids = (opts: any) => placePane(list, { paneId: "x" }, opts).map((p: any) => p.paneId).join("");
    expect(ids({ beside: "a", replaces: null })).toBe("axbc");
    expect(ids({ beside: "c", replaces: null })).toBe("abcx");
    expect(ids({ beside: "gone", replaces: null })).toBe("abcx");
    expect(ids({ beside: "a", replaces: "c" })).toBe("abx");
  });

  it("caps running terminals", async () => {
    const { agents } = setup();
    for (let i = 0; i < MAX_AGENT_PANES; i++) await agents.run("open", { name: `t${i}`, command: "x", cwd });
    await expect(agents.run("open", { name: "extra", command: "x", cwd })).rejects.toThrow("Limit of");
  });

  it("knows who closed the terminal", async () => {
    const { agents } = setup();
    await agents.run("open", { name: "a", command: "x", cwd });
    await agents.run("open", { name: "b", command: "x", cwd });
    agents.closed("agent-1");
    await agents.run("close", { name: "b" });
    agents.closed("agent-2");
    expect(agents.run("status", { name: "a" }).closedBy).toBe("the user");
    expect(agents.run("status", { name: "b" }).closedBy).toBe("Claude");
    await expect(agents.run("type", { name: "a", text: "x" })).rejects.toThrow("closed by the user");
  });

  it("does not reach terminals the user opened", () => {
    const { agents } = setup();
    expect(() => agents.run("status", { name: "pane-1" })).toThrow("No terminal named");
    expect(() => agents.run("constructor", {})).toThrow("Unknown action");
  });
});

describe("hub command", () => {
  it("rejects a wrong token", async () => {
    const { agents } = setup();
    expect(await start(agents)(["list"], "wrong")).toEqual({ code: 4, out: "Unauthorized.\n" });
  });

  it("opens, waits for text that comes later and reads", async () => {
    const { agents, print } = setup();
    const hub = start(agents);
    expect((await hub(["open", "npm run dev", "--name", "api", "--cwd", cwd])).out).toContain('Opened "api"');
    setTimeout(() => print("agent-1", "starting\nReady on 3000"), 600);
    const found = await hub(["wait", "api", "--for", "ready", "--timeout", "10"]);
    expect(found.code).toBe(0);
    expect(found.out).toContain("Found: Ready on 3000");
    expect((await hub(["read", "api"])).out).toBe("[running]\nstarting\nReady on 3000\n");
  });

  it("ends the wait on exit, on close and on timeout", async () => {
    const { agents, print } = setup();
    const hub = start(agents);
    for (const name of ["a", "b", "c"]) await agents.run("open", { name, command: "x", cwd });
    print("agent-1", "boom");
    agents.exited("agent-1", 7);
    const exited = await hub(["wait", "a"]);
    expect(exited).toEqual({ code: 7, out: '"a" exited with code 7.\n\nboom\n' });
    expect((await hub(["wait", "a", "--for", "ready"])).code).toBe(1);
    setTimeout(() => agents.closed("agent-2"), 500);
    expect(await hub(["wait", "b"])).toEqual({ code: 2, out: '"b" was closed by the user.\n' });
    expect((await hub(["wait", "c", "--timeout", "1"])).code).toBe(3);
  });

  it("explains itself outside the Hub", async () => {
    const out = await new Promise<string>((resolve) => {
      const env = { ...process.env };
      delete env.CLAUDE_HUB_PIPE;
      execFile(process.execPath, [CLI, "list"], { env }, (e, o, stderr) => resolve(stderr));
    });
    expect(out).toContain("only works in a terminal opened by Claude Terminal Hub");
  });
});
