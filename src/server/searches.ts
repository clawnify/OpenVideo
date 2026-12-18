// Highlight searches: one prompt each, read against every clip of a project,
// each with its own picks, number and order of the best (schema.sql,
// highlight_searches). A project has any number of them; its brief is the
// editor's own and no search writes it.

import { get, query, run } from "./db";
import { askModel } from "./highlights";

export interface Search {
  id: string;
  project_id: string;
  title: string;
  brief: string;
  wanted: number | null;
  rank_status: string | null;
  rank_error: string | null;
  rank_at: string | null;
  stopped_at: string | null;
  created_at: string;
}

const COLUMNS = "id, project_id, title, brief, wanted, rank_status, rank_error, rank_at, stopped_at, created_at";

let moved = false;

/**
 * The searches' tables, for an install whose build didn't add them: a build
 * that applies the app's own migrations skips adding schema.sql's new tables.
 * schema.sql is the source; this repeats only what the move needs.
 */
async function ensureTables(): Promise<void> {
  await run(
    `CREATE TABLE IF NOT EXISTS highlight_searches (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(8)))), project_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
      brief TEXT NOT NULL DEFAULT '', wanted INTEGER, rank_status TEXT, rank_error TEXT, rank_at TEXT, stopped_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  );
  await run(
    `CREATE TABLE IF NOT EXISTS search_clips (
      search_id TEXT NOT NULL, footage_id TEXT NOT NULL, project_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting',
      error TEXT, skip_reason TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (search_id, footage_id))`,
  );
  await run("ALTER TABLE footage_highlights ADD COLUMN search_id TEXT").catch((err) => {
    if (!/duplicate column/i.test(String(err))) throw err;
  });
  await run("CREATE INDEX IF NOT EXISTS idx_highlight_searches_project ON highlight_searches(project_id, created_at)");
  await run("CREATE INDEX IF NOT EXISTS idx_search_clips_project ON search_clips(project_id, status)");
  await run("CREATE INDEX IF NOT EXISTS idx_search_clips_footage ON search_clips(footage_id)");
  await run("CREATE INDEX IF NOT EXISTS idx_footage_highlights_search ON footage_highlights(search_id, score)");
}

/**
 * A project that asked for highlights before searches existed gets one
 * search, with the project's id: its prompt, number, order, every pick and
 * how far each clip was read. Each statement is idempotent and the marker
 * comes last, so an interrupted move is safe to run again.
 */
export async function moveToSearches(): Promise<void> {
  if (moved) return;
  if (await get("SELECT 1 AS found FROM app_settings WHERE key = 'highlight_searches_v1'")) {
    moved = true;
    return;
  }
  await ensureTables();
  await run(
    `INSERT OR IGNORE INTO highlight_searches (id, project_id, title, brief, wanted, rank_status, rank_error, rank_at, stopped_at, created_at)
     SELECT p.id, p.id, '', p.brief, p.highlights_wanted, p.highlights_rank_status, p.highlights_rank_error, p.highlights_rank_at,
            p.highlights_stopped_at, COALESCE(p.highlights_at, p.created_at)
       FROM edit_projects p
      WHERE p.highlights_at IS NOT NULL OR EXISTS (SELECT 1 FROM footage_highlights h WHERE h.project_id = p.id)`,
  );
  await run("UPDATE footage_highlights SET search_id = project_id WHERE search_id IS NULL");
  await run(
    `INSERT OR IGNORE INTO search_clips (search_id, footage_id, project_id, status, error, skip_reason, updated_at)
     SELECT f.project_id, f.id, f.project_id, f.highlights_status, f.highlights_error, f.skip_reason, f.updated_at
       FROM project_footage f JOIN highlight_searches s ON s.id = f.project_id
      WHERE f.highlights_status IS NOT NULL`,
  );
  await run("INSERT OR IGNORE INTO app_settings (key, value) VALUES ('highlight_searches_v1', 'done')");
  moved = true;
}

/** A project's searches, oldest first: the order they sit in on the page. */
export function searchesOf(projectId: string): Promise<Search[]> {
  return query<Search>(`SELECT ${COLUMNS} FROM highlight_searches WHERE project_id = ? ORDER BY created_at, id`, [projectId]);
}

/** One of a project's searches; never another project's. */
export async function searchIn(projectId: string, id: string): Promise<Search | null> {
  return (await get<Search>(`SELECT ${COLUMNS} FROM highlight_searches WHERE project_id = ? AND id = ?`, [projectId, id])) ?? null;
}

/** The search made last: the one a request that names none means. */
export async function latestSearch(projectId: string): Promise<Search | null> {
  return (await get<Search>(`SELECT ${COLUMNS} FROM highlight_searches WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`, [projectId])) ?? null;
}

// ── titles ──────────────────────────────────────────────────────────────────

const TITLE_MAX = 40;

/** A title from the prompt's own first words, when no model can write one. */
export function fallbackTitle(brief: string): string {
  const words = brief.replace(/[^\p{L}\p{N}\s'’-]+/gu, " ").trim().split(/\s+/).filter(Boolean).slice(0, 4);
  if (!words.length) return "Best moments";
  const title = words.join(" ").slice(0, TITLE_MAX);
  return title.charAt(0).toUpperCase() + title.slice(1);
}

export function titlePrompt(brief: string, others: string[]): string {
  return [
    "Name a search through a project's video footage. Write a title of 1 to 4 words that says what this search looks for,",
    "in the same language as the request. No quotes, no full stop.",
    others.length
      ? `The project's other searches are titled: ${others.map((t) => `"${t}"`).join(", ")}. Make this one clearly different from each of them, even where the requests are close.`
      : "",
    `The request: ${brief.trim().slice(0, 2000)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

const TITLE_SCHEMA = {
  type: "object",
  properties: { title: { type: "string" } },
  required: ["title"],
  additionalProperties: false,
};

/** The model's title, cleaned; null when there is none worth showing. */
export function readTitle(raw: unknown): string | null {
  const t = (raw as { title?: unknown } | null)?.title;
  if (typeof t !== "string") return null;
  const title = t.replace(/^["'“”‘’\s]+|["'“”‘’.\s]+$/g, "").replace(/\s+/g, " ");
  return title ? title.slice(0, TITLE_MAX) : null;
}

/**
 * A short title for a search's prompt, different from the project's other
 * searches. Without a key, or when the model fails, the prompt's first words.
 */
export async function writeTitle(key: string | undefined, brief: string, others: string[], base?: string): Promise<string> {
  if (!key || !brief.trim()) return fallbackTitle(brief);
  const answer = await askModel(key, titlePrompt(brief, others), { name: "search_title", schema: TITLE_SCHEMA, maxTokens: 60 }, base);
  return ("parsed" in answer && readTitle(answer.parsed)) || fallbackTitle(brief);
}

/** Titles for searches moved from before searches existed: once each, in order, so each sees the ones before it. */
export async function fillTitles(key: string | undefined, projectId: string, base?: string): Promise<void> {
  const searches = await searchesOf(projectId);
  const titles = searches.filter((s) => s.title).map((s) => s.title);
  for (const s of searches) {
    if (s.title) continue;
    const title = await writeTitle(key, s.brief, titles, base);
    await run("UPDATE highlight_searches SET title = ? WHERE id = ? AND title = ''", [title, s.id]);
    titles.push(title);
  }
}
