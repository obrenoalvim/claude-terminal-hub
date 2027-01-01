import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { SessionStore } from "../../src/main/search/store";
import { ALPHA, BETA, jsonl, makeRoot } from "./helpers";

function manySessions(count: number): Record<string, string> {
  const files: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    files[`-many/s-${i}.jsonl`] = jsonl(`s-${i}`, "F:\\many", [
      { role: "user", content: `pergunta numero ${i}`, timestamp: "2026-10-01T00:00:00.000Z" },
    ]);
  }
  return files;
}

async function dateFiles(root: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    const when = new Date(Date.UTC(2026, 0, 1) + i * 60_000);
    await utimes(path.join(root, "-many", `s-${i}.jsonl`), when, when);
  }
}

let cleanup: () => Promise<void>;
let root: string;
let store: SessionStore;

beforeEach(async () => {
  const made = await makeRoot({
    "-alpha/alpha-1.jsonl": ALPHA,
    "-beta/beta-1.jsonl": BETA,
    "-beta/notes.txt": "ignored",
    "stray.json": "{}",
  });
  root = made.root;
  cleanup = made.cleanup;
  store = new SessionStore(root);
});

afterEach(async () => {
  await cleanup();
});

describe("SessionStore", () => {
  it("lists projects sorted", async () => {
    expect(await store.projects()).toEqual(["alpha", "beta"]);
  });

  it("finds messages and groups them by session", async () => {
    const { results, terms } = await store.search("aiodns");
    expect(results).toHaveLength(1);
    expect(results[0]?.session.id).toBe("alpha-1");
    expect(results[0]?.totalHits).toBeGreaterThanOrEqual(2);
    expect(results[0]?.hits.length).toBeLessThanOrEqual(3);
    expect(terms).toContain("aiodns");
  });

  it("matches prefixes and ignores accents", async () => {
    expect((await store.search("configur")).results[0]?.session.id).toBe("beta-1");
    expect((await store.search("expressao")).results[0]?.session.id).toBe("beta-1");
  });

  it("requires every term", async () => {
    expect((await store.search("aiodns cron")).results).toHaveLength(0);
  });

  it("searches tool calls by file path", async () => {
    const { results } = await store.search("main.py", { role: "tool" });
    expect(results[0]?.hits[0]?.role).toBe("tool");
  });

  it("filters by project, role and date", async () => {
    expect((await store.search("cron", { project: "alpha" })).results).toHaveLength(0);
    expect((await store.search("cron", { role: "user" })).results[0]?.hits.every((h) => h.role === "user")).toBe(true);
    expect((await store.search("cron", { from: "2026-10-11" })).results).toHaveLength(0);
    expect((await store.search("cron", { to: "2026-10-10" })).results).toHaveLength(1);
  });

  it("lists recent sessions first when the query is empty", async () => {
    const { results } = await store.search("");
    expect(results.map((r) => r.session.id)).toEqual(["beta-1", "alpha-1"]);
    expect(results[0]?.hits).toEqual([]);
  });

  it("respects the session limit", async () => {
    expect((await store.search("", { limit: 1 })).results).toHaveLength(1);
  });

  it("returns a session by id and undefined for unknown ids", async () => {
    expect((await store.get("beta-1"))?.messages).toHaveLength(2);
    expect(await store.get("nope")).toBeUndefined();
  });

  it("picks up new, changed and removed files on refresh", async () => {
    await store.refresh(true);
    await writeFile(path.join(root, "-beta", "gamma.jsonl"), jsonl("gamma", "F:\\g", [
      { role: "user", content: "brand new zebra topic", timestamp: "2026-10-12T00:00:00.000Z" },
    ]));
    await store.refresh(true);
    expect((await store.search("zebra")).results[0]?.session.id).toBe("gamma");

    await writeFile(path.join(root, "-beta", "gamma.jsonl"), jsonl("gamma", "F:\\g", [
      { role: "user", content: "now about giraffes", timestamp: "2026-10-12T00:00:00.000Z" },
    ]));
    await store.refresh(true);
    expect((await store.search("zebra")).results).toHaveLength(0);
    expect((await store.search("giraffes")).results).toHaveLength(1);

    await rm(path.join(root, "-beta", "gamma.jsonl"));
    await store.refresh(true);
    expect((await store.search("giraffes")).results).toHaveLength(0);
  });

  it("returns nothing when the root does not exist", async () => {
    const missing = new SessionStore(path.join(root, "missing"));
    expect((await missing.search("")).results).toEqual([]);
  });

  it("does not fail the search because of an entry that is not a readable transcript", async () => {
    await mkdir(path.join(root, "-beta", "quebrado.jsonl"));
    await store.refresh(true);
    expect((await store.search("cron")).results[0]?.session.id).toBe("beta-1");
  });

  it("skips a transcript that fails to parse, keeps its old content and retries it", async () => {
    await store.refresh(true);
    const file = path.join(root, "-beta", "beta-1.jsonl");
    const later = new Date("2030-01-01T00:00:00Z");
    await writeFile(file, jsonl("beta-1", "F:\\GitHub\\beta", [{ role: "user", content: "ornitorrinco gigante", timestamp: "2026-10-12T00:00:00.000Z" }]));
    await utimes(file, later, later);
    const original = Buffer.prototype.toString;
    const spy = vi.spyOn(Buffer.prototype, "toString").mockImplementation(function (this: Buffer, ...args) {
      if (this.includes("ornitorrinco")) throw new RangeError("Cannot create a string longer than 0x1fffffe8 characters");
      return original.apply(this, args);
    });
    try {
      await store.refresh(true);
      expect((await store.search("cron")).results[0]?.session.id).toBe("beta-1");
      expect((await store.search("aiodns")).results).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
    await store.refresh(true);
    expect((await store.search("ornitorrinco")).results[0]?.session.id).toBe("beta-1");
  });

  it("keeps the newest file when two folders share a session id", async () => {
    const old = new Date("2026-01-01T00:00:00Z");
    const recent = new Date("2026-02-01T00:00:00Z");
    const oldFile = path.join(root, "-alpha", "dup-1.jsonl");
    const newFile = path.join(root, "-beta", "dup-1.jsonl");
    await writeFile(oldFile, jsonl("dup-1", "F:\\x\\alpha", [{ role: "user", content: "ornitorrinco antigo", timestamp: "2026-10-01T00:00:00.000Z" }]));
    await writeFile(newFile, jsonl("dup-1", "F:\\x\\beta", [{ role: "user", content: "ornitorrinco novo", timestamp: "2026-10-01T00:00:00.000Z" }]));
    await utimes(oldFile, old, old);
    await utimes(newFile, recent, recent);
    await store.refresh(true);
    const { results } = await store.search("ornitorrinco");
    expect(results).toHaveLength(1);
    expect(results[0]?.session.project).toBe("beta");

    await rm(newFile);
    await store.refresh(true);
    expect((await store.search("ornitorrinco")).results[0]?.session.project).toBe("alpha");
  });

  it("filters dates by the local day", async () => {
    const night = new Date(2026, 11, 26, 22, 0).toISOString();
    await writeFile(path.join(root, "-beta", "noite.jsonl"), jsonl("noite-1", "F:\\x\\beta", [
      { role: "user", content: "conversa noturna", timestamp: night },
    ]));
    await store.refresh(true);
    expect((await store.search("noturna", { from: "2026-12-26", to: "2026-12-26" })).results).toHaveLength(1);
    expect((await store.search("noturna", { to: "2026-12-25" })).results).toHaveLength(0);
    expect((await store.search("noturna", { from: "2026-12-27" })).results).toHaveLength(0);
  });

  it("answers the first read early with its progress, then reports it finished", async () => {
    const made = await makeRoot(manySessions(35));
    try {
      await dateFiles(made.root, 35);
      const fresh = new SessionStore(made.root);
      const first = await fresh.search("");
      expect(first.indexing?.total).toBe(35);
      expect(first.results.length).toBeGreaterThan(0);

      await fresh.get("missing");
      const later = await fresh.search("", { limit: 100 });
      expect(later.indexing).toBeNull();
      expect(later.results).toHaveLength(35);
    } finally {
      await made.cleanup();
    }
  });

  it("returns a session the first read has not reached yet", async () => {
    const made = await makeRoot(manySessions(35));
    try {
      await dateFiles(made.root, 35);
      const fresh = new SessionStore(made.root);
      expect((await fresh.get("s-0"))?.id).toBe("s-0");
    } finally {
      await made.cleanup();
    }
  });

  it("requires the role when the query is empty", async () => {
    expect((await store.search("", { role: "tool" })).results.map((r) => r.session.id)).toEqual(["alpha-1"]);
  });
});
