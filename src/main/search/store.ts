import { readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import MiniSearch from "minisearch";
import { parseSession, type SessionSource } from "./parse";
import { fold, makeSnippet } from "../../shared/text";
import type {
  Role,
  SearchFilters,
  SearchHit,
  SearchResponse,
  SearchResult,
  Session,
  SessionSummary,
} from "./types";

const REFRESH_INTERVAL_MS = 5_000;
const DEFAULT_SESSION_LIMIT = 30;
const HITS_PER_SESSION = 3;
const READ_CONCURRENCY = 4;

interface IndexedMessage {
  id: string;
  text: string;
  sessionId: string;
  messageIndex: number;
  role: Role;
  project: string;
  timestamp: string | null;
}

interface FileEntry {
  mtimeMs: number;
  session: Session | null;
}

interface DateRange {
  from?: number;
  to?: number;
}

export function defaultRoot(): string {
  return process.env.RECALL_PROJECTS_DIR ?? path.join(os.homedir(), ".claude", "projects");
}

export function summarize(session: Session): SessionSummary {
  return {
    id: session.id,
    project: session.project,
    cwd: session.cwd,
    title: session.title,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    messageCount: session.messages.length,
  };
}

async function listSources(root: string, unreadable: Set<string>): Promise<SessionSource[]> {
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => null);
  if (!dirs) {
    unreadable.add(root);
    return [];
  }
  const sources: SessionSource[] = [];
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const dirPath = path.join(root, dir.name);
    const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => null);
    if (!entries) {
      unreadable.add(dirPath);
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const file = path.join(dirPath, entry.name);
      const mtimeMs = await stat(file).then((s) => s.mtimeMs, () => null);
      if (mtimeMs === null) unreadable.add(file);
      else sources.push({ file, dirName: dir.name, mtimeMs });
    }
  }
  return sources;
}

function tokenize(text: string): string[] {
  return text.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
}

function createIndex(): MiniSearch<IndexedMessage> {
  return new MiniSearch<IndexedMessage>({
    fields: ["text"],
    storeFields: ["sessionId", "messageIndex", "role", "project", "timestamp"],
    tokenize,
    processTerm: (term) => fold(term),
  });
}

export class SessionStore {
  private entries = new Map<string, FileEntry>();
  private sessions = new Map<string, Session>();
  private index = createIndex();
  private refreshedAt = 0;
  private pending: Promise<void> | null = null;
  private progress: { done: number; total: number } | null = { done: 0, total: 0 };
  private markReady!: () => void;
  private ready = new Promise<void>((resolve) => {
    this.markReady = resolve;
  });

  constructor(private readonly root: string) {}

  async refresh(force = false): Promise<void> {
    if (!force && Date.now() - this.refreshedAt < REFRESH_INTERVAL_MS) return;
    this.pending ??= this.sync().finally(() => {
      this.pending = null;
      this.refreshedAt = Date.now();
    });
    await (this.progress ? this.ready : this.pending);
  }

  private async sync(): Promise<void> {
    try {
      const unreadable = new Set<string>();
      const sources = (await listSources(this.root, unreadable)).sort((a, b) => b.mtimeMs - a.mtimeMs);
      if (this.progress) this.progress.total = sources.length;
      if (unreadable.has(this.root)) return;
      const seen = new Set<string>();
      for (let i = 0; i < sources.length; i += READ_CONCURRENCY) {
        await Promise.all(sources.slice(i, i + READ_CONCURRENCY).map((source) => this.load(source, seen)));
        if (this.progress) {
          this.progress.done = Math.min(i + READ_CONCURRENCY, sources.length);
          await this.publish();
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
      for (const file of this.entries.keys()) {
        if (seen.has(file) || unreadable.has(file) || unreadable.has(path.dirname(file))) continue;
        this.entries.delete(file);
      }
      await this.publish();
    } finally {
      this.progress = null;
      this.markReady();
    }
  }

  private async load(source: SessionSource, seen: Set<string>): Promise<void> {
    seen.add(source.file);
    if (this.entries.get(source.file)?.mtimeMs === source.mtimeMs) return;
    const session = await readFile(source.file)
      .then((raw) => parseSession(raw, source))
      .catch(() => undefined);
    if (session === undefined) return;
    this.entries.set(source.file, { mtimeMs: source.mtimeMs, session });
  }

  private async publish(): Promise<void> {
    const next = new Map<string, Session>();
    for (const { session } of this.entries.values()) {
      if (!session) continue;
      const current = next.get(session.id);
      if (!current || session.mtimeMs > current.mtimeMs) next.set(session.id, session);
    }
    for (const id of this.sessions.keys()) {
      if (!next.has(id)) this.remove(id);
    }
    for (const [id, session] of next) {
      if (this.sessions.get(id) === session) continue;
      this.remove(id);
      this.add(session);
      await new Promise((resolve) => setImmediate(resolve));
    }
    if (this.sessions.size >= DEFAULT_SESSION_LIMIT) this.markReady();
  }

  private add(session: Session): void {
    this.sessions.set(session.id, session);
    this.index.addAll(
      session.messages.map((message) => ({
        id: `${session.id}:${message.index}`,
        text: message.text,
        sessionId: session.id,
        messageIndex: message.index,
        role: message.role,
        project: session.project,
        timestamp: message.timestamp,
      })),
    );
  }

  private remove(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    for (const message of session.messages) this.index.discard(`${id}:${message.index}`);
    this.sessions.delete(id);
  }

  async get(id: string): Promise<Session | undefined> {
    await this.refresh();
    if (this.progress && !this.sessions.has(id)) await this.pending;
    return this.sessions.get(id);
  }

  async projects(): Promise<string[]> {
    await this.refresh();
    return [...new Set([...this.sessions.values()].map((s) => s.project))].sort((a, b) => a.localeCompare(b));
  }

  async search(query: string, filters: SearchFilters = {}): Promise<SearchResponse> {
    await this.refresh();
    const indexing = this.progress ? { ...this.progress } : null;
    const limit = filters.limit ?? DEFAULT_SESSION_LIMIT;
    const trimmed = query.trim();
    const range = dateRange(filters);
    if (!trimmed) return { query: trimmed, terms: [], results: this.recent(filters, range, limit), indexing };

    const raw = this.index.search(trimmed, {
      prefix: true,
      fuzzy: (term) => (term.length > 4 ? 0.2 : false),
      combineWith: "AND",
      filter: (hit) => matchesFilters(hit as unknown as IndexedMessage, filters, range),
    });

    const terms = new Set<string>();
    const grouped = new Map<string, SearchResult>();
    for (const hit of raw) {
      hit.terms.forEach((t) => terms.add(t));
      const sessionId = hit.sessionId as string;
      const session = this.sessions.get(sessionId);
      if (!session) continue;
      let result = grouped.get(sessionId);
      if (!result) {
        if (grouped.size >= limit) continue;
        result = { session: summarize(session), score: hit.score, totalHits: 0, hits: [] };
        grouped.set(sessionId, result);
      }
      result.totalHits += 1;
      if (result.hits.length < HITS_PER_SESSION) {
        const message = session.messages[hit.messageIndex as number];
        if (message) result.hits.push(toHit(message.index, message.role, message.timestamp, message.text, hit.terms));
      }
    }
    return { query: trimmed, terms: [...terms], results: [...grouped.values()], indexing };
  }

  private recent(filters: SearchFilters, range: DateRange, limit: number): SearchResult[] {
    return [...this.sessions.values()]
      .filter(
        (s) =>
          (!filters.project || s.project === filters.project) &&
          (!filters.role || s.messages.some((m) => m.role === filters.role)) &&
          inRange(s.endedAt, range),
      )
      .sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? ""))
      .slice(0, limit)
      .map((s) => ({ session: summarize(s), score: 0, totalHits: 0, hits: [] }));
  }
}

function toHit(index: number, role: Role, timestamp: string | null, text: string, matched: string[]): SearchHit {
  return { messageIndex: index, role, timestamp, snippet: makeSnippet(text, matched) };
}

function localDay(day: string): { start: number; end: number } {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return {
    start: new Date(year, month - 1, date).getTime(),
    end: new Date(year, month - 1, date + 1).getTime() - 1,
  };
}

function dateRange(filters: SearchFilters): DateRange {
  return {
    from: filters.from ? localDay(filters.from).start : undefined,
    to: filters.to ? localDay(filters.to).end : undefined,
  };
}

function inRange(timestamp: string | null, range: DateRange): boolean {
  if (range.from === undefined && range.to === undefined) return true;
  if (!timestamp) return false;
  const time = Date.parse(timestamp);
  return (range.from === undefined || time >= range.from) && (range.to === undefined || time <= range.to);
}

function matchesFilters(hit: IndexedMessage, filters: SearchFilters, range: DateRange): boolean {
  if (filters.project && hit.project !== filters.project) return false;
  if (filters.role && hit.role !== filters.role) return false;
  return inRange(hit.timestamp, range);
}

const globalStores = globalThis as typeof globalThis & { __recallStores?: Map<string, SessionStore> };

export function getStore(root = defaultRoot()): SessionStore {
  const stores = (globalStores.__recallStores ??= new Map());
  let store = stores.get(root);
  if (!store) {
    store = new SessionStore(root);
    stores.set(root, store);
  }
  return store;
}
