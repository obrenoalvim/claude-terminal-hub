import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const home = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const os = await import("node:os");
  const p = await import("node:path");
  return mkdtempSync(p.default.join(os.default.tmpdir(), "sessions-test-"));
});

vi.mock("electron", () => ({ app: { getPath: () => home } }));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, default: { ...actual.default, homedir: () => home } };
});

const FILLER = Array.from({ length: 30 }, () =>
  JSON.stringify({ type: "assistant", message: { content: "x".repeat(1000) } }),
);

const HEAD = (cwd: string) => JSON.stringify({ type: "user", cwd, gitBranch: "main" });

const FILES: Record<string, string> = {
  "far-title": [HEAD("F:\\GitHub\\p1"), JSON.stringify({ aiTitle: "Título distante" }), ...FILLER].join("\n"),
  "two-titles": [
    HEAD("F:\\GitHub\\p1"),
    JSON.stringify({ aiTitle: "Título antigo" }),
    JSON.stringify({ aiTitle: "Título novo" }),
  ].join("\n"),
  "prompt-only": [HEAD("F:\\GitHub\\p1"), JSON.stringify({ lastPrompt: "Último prompt" })].join("\n"),
  "no-cwd": JSON.stringify({ type: "user", aiTitle: "Sem cwd" }),
};

let sessions: Awaited<ReturnType<typeof import("../src/main/sessions.js")["listSessions"]>>;

beforeAll(async () => {
  const dir = path.join(home, ".claude", "projects", "p1");
  await mkdir(dir, { recursive: true });
  for (const [id, content] of Object.entries(FILES)) {
    await writeFile(path.join(dir, `${id}.jsonl`), `${content}\n`);
  }
  const { listSessions } = await import("../src/main/sessions.js");
  sessions = await listSessions();
});

afterAll(async () => {
  await rm(home, { recursive: true, force: true });
});

const byId = (id: string) => sessions.find((s) => s.id === id);

describe("listSessions", () => {
  it("keeps a title written more than 16 KB before the end of the file", () => {
    expect(byId("far-title")?.title).toBe("Título distante");
  });

  it("uses the last aiTitle when there are several", () => {
    expect(byId("two-titles")?.title).toBe("Título novo");
  });

  it("falls back to lastPrompt as preview when there is no title", () => {
    const s = byId("prompt-only");
    expect(s?.title).toBeNull();
    expect(s?.preview).toBe("Último prompt");
  });

  it("drops sessions without cwd", () => {
    expect(byId("no-cwd")).toBeUndefined();
  });
});
