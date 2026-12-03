// A project's highlights: the selects an editor looks at first. Each pick
// plays straight from its in to its out (streamed at preview size, so nobody
// downloads 4K to review), and a person keeps or drops it. What is kept goes
// to an editor's own software as a timeline or a sheet, or to this app's
// editor. Found in the background (src/server/highlights.ts): this page can
// be left while that runs.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Download,
  Film,
  ListOrdered,
  Loader2,
  Plus,
  RotateCcw,
  Pencil,
  Sparkles,
  Square,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { api, frameUrl, MediaVideo, type Asset } from "./edit";
import { EmptyState, Kbd, Popover, PopoverContent, PopoverTrigger, SelectTrigger, btnDanger, btnGhost, btnIcon, btnPrimary, btnSecondary, card } from "./ui";

type Kind = "soundbite" | "broll";
type Pick = "keep" | "drop" | null;

interface HighlightClip {
  id: string;
  name: string;
  folder: string;
  asset_id: string | null;
  media_uid: string | null;
  duration: number | null;
}

interface Highlight {
  id: string;
  clip: HighlightClip;
  kind: Kind;
  start: number;
  end: number;
  text: string;
  speaker: string;
  score: number;
  reason: string;
  pick: Pick;
  origin: string;
  /** The search that found it. */
  search: string | null;
}

interface SkippedClip {
  id: string;
  name: string;
  folder: string;
  reason: string;
  asset_id: string | null;
  duration: number | null;
}

/** One prompt read against every clip, with its own picks (src/server/searches.ts). */
interface SearchSummary {
  id: string;
  /** Short, written from the prompt. */
  title: string;
  brief: string;
  /** How many picks it has, as the line above the searches counts them. */
  picks: number;
  /** Clips are still being read for it. */
  reading: boolean;
}

interface HighlightList {
  /** The project's searches, oldest first; `search` is the one shown. */
  searches: SearchSummary[];
  search: { id: string; title: string; brief: string } | null;
  /** Every search's picks together (search=all), each naming its search. */
  all: boolean;
  asked: boolean;
  stopped: boolean;
  brief: string;
  clips: { total: number; preparing: number; preparation_failed: number; logged: number; done: number; pending: number; failed: number; skipped: number; not_asked: number };
  counts: { total: number; soundbites: number; broll: number; kept: number; dropped: number; open: number; best: number };
  /** How many highlights the video wants; null: every pick worth a look. */
  wanted: number | null;
  /** Choosing the best `wanted`: `due`, it runs on the next step. */
  ranking: { status: "waiting" | "running" | "done" | "failed" | null; error: string | null; due: boolean } | null;
  paused: string | null;
  highlights: Highlight[];
  next_offset: number | null;
  skipped?: SkippedClip[];
}

interface Filters {
  kind: "" | Kind;
  min: number;
  pick: "best" | "all" | "open" | "keep" | "drop";
  folder: string;
  sort: "score" | "clip";
}

const PAGE = 200;
/** The most highlights a project can ask for (MAX_WANTED on the server). */
const MAX_WANTED = 200;

/** A typed number of highlights: null for none, NaN when it isn't one. */
function wantedValue(text: string): number | null {
  if (!text.trim()) return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= MAX_WANTED ? n : Number.NaN;
}

/** Choosing the best is under way, or will be shortly. */
const choosing = (l: HighlightList) => !!l.ranking && (l.ranking.status === "running" || (l.ranking.status === "waiting" && l.ranking.due));

/** Seconds → "M:SS.s": a position in a clip. */
function clock(t: number): string {
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(1).padStart(4, "0")}`;
}

function query(f: Filters, offset: number, search: string, extra = ""): string {
  const p = new URLSearchParams({ limit: String(PAGE), offset: String(offset), sort: f.sort, pick: f.pick });
  if (search) p.set("search", search);
  if (f.kind) p.set("kind", f.kind);
  if (f.min > 1) p.set("min_score", String(f.min));
  if (f.folder) p.set("folder", f.folder);
  return `?${p}${extra}`;
}

const asAsset = (c: { asset_id: string | null; name: string; duration: number | null; media_uid?: string | null }): Asset | null =>
  c.asset_id
    ? { id: c.asset_id, key: "", name: c.name, content_type: "video/mp4", size: 0, duration: c.duration, media_uid: c.media_uid ?? null }
    : null;

/** A frame that can't be had leaves the black box, not a broken image. */
const hideImage = (e: React.SyntheticEvent<HTMLImageElement>) => {
  e.currentTarget.style.visibility = "hidden";
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The folder less what every folder shares: "Cam B", not "Day 1/Cam B". */
function shortFolder(folder: string): string {
  const i = folder.indexOf("/");
  return i >= 0 ? folder.slice(i + 1) : folder;
}

export function HighlightsRoute({ id, navigate }: { id: string; navigate: (to: string) => void }) {
  const [name, setName] = useState("");
  const [list, setList] = useState<HighlightList | null>(null);
  const [items, setItems] = useState<Highlight[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [filters, setFilters] = useState<Filters>({ kind: "", min: 1, pick: "all", folder: "", sort: "score" });
  const [selected, setSelected] = useState<string | null>(null);
  // The search shown: "all" (every search's picks, where the page opens) or one search's id.
  const [searchId, setSearchId] = useState<string>("all");
  const [folders, setFolders] = useState<string[]>([]);
  // The first clips, as the editor lists them, for the stack beside the count.
  const [preview, setPreview] = useState<(Asset | null)[]>([]);
  const [footageRev, setFootageRev] = useState(0);
  const [err, setErr] = useState("");
  const [showSkipped, setShowSkipped] = useState(false);

  useEffect(() => {
    api
      .get<{ name: string }>(`/api/projects/${id}`)
      .then((p) => setName(p.name))
      .catch((e) => setErr(String(e.message || e)));
  }, [id]);

  useEffect(() => {
    // The folders, for the camera filter: the short list form of the footage.
    api
      .get<{ items: { folder: string; status: string; asset: Asset | null }[] }>(`/api/projects/${id}/footage?logs=0&step=0&limit=3000`)
      .then((f) => {
        setFolders([...new Set(f.items.map((i) => i.folder))].sort());
        // Ready clips first: one still importing has no picture to show yet.
        const ready = (i: { status: string; asset: Asset | null }) => i.status === "ready" && !!i.asset;
        setPreview([...f.items].sort((a, b) => Number(ready(b)) - Number(ready(a))).slice(0, 3).map((i) => (ready(i) ? i.asset : null)));
      })
      .catch(() => {});
  }, [id, footageRev]);

  const load = useCallback(
    async (keep: boolean) => {
      const r = await api.get<HighlightList>(`/api/projects/${id}/highlights${query(filters, 0, searchId, showSkipped ? "&skipped=1" : "")}`);
      setList(r);
      setItems((prev) => {
        if (!keep) return r.highlights;
        // A refresh while picks arrive keeps any later pages already loaded.
        const fresh = new Map(r.highlights.map((h) => [h.id, h]));
        const rest = prev.filter((h) => !fresh.has(h.id)).slice(Math.max(0, prev.length - PAGE));
        return prev.length > PAGE ? [...r.highlights, ...rest] : r.highlights;
      });
      setNextOffset(r.next_offset);
      return r;
    },
    [id, filters, showSkipped, searchId],
  );

  useEffect(() => {
    load(false).catch((e) => setErr(String(e.message || e)));
  }, [load]);

  // A search that asked for a number of highlights opens on the best of them;
  // one that didn't has no best to show.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    const shown = list?.all ? "all" : list?.search?.id;
    if (!list || !shown || opened.current === shown) return;
    opened.current = shown;
    if (list.wanted && filters.pick === "all") setFilters((f) => ({ ...f, pick: "best" }));
    else if (!list.wanted && filters.pick === "best") setFilters((f) => ({ ...f, pick: "all" }));
  }, [list, filters.pick]);

  /** Show a search (a new one, another, or the one just asked again), or with null, all of them. */
  const showSearch = (sid: string | null) => {
    const next = sid ?? "all";
    setSelected(null);
    if (next === searchId) load(false).catch((e) => setErr(String(e.message || e)));
    else setSearchId(next);
  };
  // In All, each pick names its search, once there is more than one.
  const titles = useMemo(() => new Map((list?.searches ?? []).map((s) => [s.id, s.title])), [list?.searches]);
  const labelled = !!list?.all && (list?.searches.length ?? 0) > 1;

  // While clips are still being read, new picks arrive, and the best are
  // chosen once they are: look again now and then.
  const pending = list?.clips.pending ?? 0;
  // Another search still reading counts too: its chip shows how far it is.
  const busy = pending > 0 || (list?.clips.preparing ?? 0) > 0 || (!!list && (choosing(list) || list.searches.some((s) => s.reading)));
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => load(true).catch(() => {}), 8000);
    return () => clearInterval(t);
  }, [busy, list?.paused, load]);

  const more = async () => {
    if (nextOffset === null) return;
    const r = await api.get<HighlightList>(`/api/projects/${id}/highlights${query(filters, nextOffset, searchId)}`);
    setItems((prev) => [...prev, ...r.highlights.filter((h) => !prev.some((p) => p.id === h.id))]);
    setNextOffset(r.next_offset);
  };

  const current = items.find((h) => h.id === selected) ?? items[0] ?? null;

  const setPick = useCallback(
    async (h: Highlight, pick: Pick) => {
      setItems((prev) => prev.map((x) => (x.id === h.id ? { ...x, pick } : x)));
      try {
        const updated = await api.send<Highlight>("PATCH", `/api/projects/${id}/highlights/${h.id}`, { pick });
        setItems((prev) => prev.map((x) => (x.id === h.id ? updated : x)));
        // Dropping one of the best brings in the next: show it.
        if (filters.pick === "best") load(true).catch(() => {});
        setList((l) => {
          if (!l) return l;
          const counts = { ...l.counts };
          const bump = (p: Pick, by: number) => {
            if (p === "keep") counts.kept += by;
            else if (p === "drop") counts.dropped += by;
            else counts.open += by;
          };
          bump(h.pick, -1);
          bump(pick, 1);
          return { ...l, counts };
        });
      } catch (e) {
        setItems((prev) => prev.map((x) => (x.id === h.id ? h : x)));
        setErr(String((e as Error).message || e));
      }
    },
    [id, filters.pick, load],
  );

  // A person's correction: who says it, as they know it ("Name, Title").
  const setSpeaker = useCallback(
    async (h: Highlight, speaker: string) => {
      if (speaker.trim() === h.speaker) return;
      setItems((prev) => prev.map((x) => (x.id === h.id ? { ...x, speaker: speaker.trim() } : x)));
      try {
        const updated = await api.send<Highlight>("PATCH", `/api/projects/${id}/highlights/${h.id}`, { speaker });
        setItems((prev) => prev.map((x) => (x.id === h.id ? updated : x)));
      } catch (e) {
        setItems((prev) => prev.map((x) => (x.id === h.id ? h : x)));
        setErr(String((e as Error).message || e));
      }
    },
    [id],
  );

  // Review at speed: a call moves on to the next pick.
  const decide = useCallback(
    (pick: Pick) => {
      if (!current) return;
      const i = items.findIndex((h) => h.id === current.id);
      setPick(current, current.pick === pick ? null : pick);
      if (pick && i >= 0 && i + 1 < items.length) setSelected(items[i + 1].id);
    },
    [current, items, setPick],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const i = current ? items.findIndex((h) => h.id === current.id) : -1;
      if (e.key === "ArrowDown" || e.key === "j") {
        if (i + 1 < items.length) setSelected(items[i + 1].id);
      } else if (e.key === "ArrowUp" || e.key === "k") {
        if (i > 0) setSelected(items[i - 1].id);
      } else if (e.key === "y") {
        decide("keep");
      } else if (e.key === "n") {
        decide("drop");
      } else if (e.key === "u" && current) {
        setPick(current, null);
      } else {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current, items, decide, setPick]);

  if (err && !list) {
    return (
      <div className="flex-1 grid place-items-center">
        <EmptyState icon={<Sparkles className="w-8 h-8" />} title="Highlights could not be opened" body={err} />
      </div>
    );
  }
  if (!list) {
    return (
      <div className="flex-1 grid place-items-center text-faint">
        <Loader2 className="w-5 h-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-4">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <button onClick={() => navigate(`/edits/${id}`)} className={`${btnGhost} -ml-2`}>
            <ArrowLeft className="w-4 h-4" /> Editor
          </button>
          <h1 className="text-heading-2 min-w-0 truncate">Highlights{name && <span className="text-muted font-normal"> · {name}</span>}</h1>
          {list.asked && list.counts.total > 0 && (
            <div className="ml-auto">
              <ExportMenu key={searchId} projectId={id} searchId={list.all ? "all" : (list.search?.id ?? null)} counts={list.counts} wanted={list.wanted} filters={filters} />
            </div>
          )}
        </div>

        <LibrarySources
          projectId={id}
          total={list.clips.total}
          analysed={list.clips.logged}
          preparing={list.clips.preparing}
          preview={preview}
          onChanged={() => {
            setFootageRev((r) => r + 1);
            load(false);
          }}
        />
        {(list.clips.preparing ?? 0) > 0 && (
          <p className="mb-3 text-body-sm text-muted" role="status"><Loader2 className="inline w-4 h-4 animate-spin mr-1" />
            Preparing and analysing {plural(list.clips.preparing, "video", "videos")}. You can leave this page while it runs.
          </p>
        )}
        {(list.clips.preparation_failed ?? 0) > 0 && (
          <p className="mb-3 text-body-sm text-danger">
            {plural(list.clips.preparation_failed, "video needs", "videos need")} attention. Open the editor’s “This project” panel to see the error or retry.
          </p>
        )}
        {!list.asked ? (
          <AskPanel projectId={id} brief={list.brief} logged={list.clips.logged} total={list.clips.total} onAsked={showSearch} />
        ) : (
          <>
            <Progress
              list={list}
              projectId={id}
              onAgain={() => load(false)}
              onSearch={showSearch}
              onWanted={(wanted) => {
                // A new number: show its best. No number: everything.
                if (wanted && filters.pick !== "best") setFilters({ ...filters, pick: "best" });
                else if (!wanted && filters.pick === "best") setFilters({ ...filters, pick: "all" });
                else load(false).catch(() => {});
              }}
            />
            <FilterBar filters={filters} setFilters={setFilters} folders={folders} counts={list.counts} wanted={list.wanted} />
            {err && <p className="mb-2 text-fine text-danger">{err}</p>}
            {items.length === 0 ? (
              <EmptyState
                icon={<Sparkles className="w-8 h-8" />}
                title={busy ? "Reading the clips" : "No picks here"}
                body={
                  busy
                    ? "Picks appear here as each video is read. You can leave this page: it carries on without you."
                    : "Nothing matches these filters. Widen them to see more."
                }
              />
            ) : (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] items-start">
                <div className="order-2 lg:order-1 space-y-1">
                  {items.map((h) => (
                    <PickRow
                      key={h.id}
                      h={h}
                      search={labelled && h.search ? titles.get(h.search) : undefined}
                      selected={current?.id === h.id}
                      onSelect={() => setSelected(h.id)}
                      onPick={(p) => setPick(h, h.pick === p ? null : p)}
                    />
                  ))}
                  {nextOffset !== null && (
                    <button onClick={more} className={`${btnSecondary} mt-2`}>
                      Show more
                    </button>
                  )}
                </div>
                <div className="order-1 lg:order-2 lg:sticky lg:top-4">
                  {current && <Viewer h={current} onPick={decide} onSpeaker={(name) => setSpeaker(current, name)} />}
                </div>
              </div>
            )}
            <SkippedClips
              open={showSkipped}
              setOpen={setShowSkipped}
              count={list.clips.skipped}
              clips={list.skipped}
              projectId={id}
              searchId={list.search?.id ?? null}
              onUsed={() => load(false)}
            />
          </>
        )}
      </div>
    </div>
  );
}

interface LibraryVideo { id: string; name: string; duration: number | null; attached: boolean; supported: boolean; unavailable_reason: string | null }

/** Each card's tilt, so the stack reads as a pile of clips rather than a row. */
const STACK_TILT = [-8, 1, 9];
/** How far each card sits from the one under it: enough that every one shows. */
const STACK_STEP = 34;

/** The project's first clips as a small fanned pile, and how many more there are. */
function ClipStack({ preview, more }: { preview: (Asset | null)[]; more: number }) {
  return (
    <div className="flex items-center shrink-0" aria-hidden="true">
      <div className="relative h-12" style={{ width: `${60 + (preview.length - 1) * STACK_STEP}px` }}>
        {preview.map((asset, i) => (
          <div
            key={i}
            className="absolute top-1.5 w-15 h-10 rounded-sm overflow-hidden border-2 border-surface bg-surface-sunken shadow-raised grid place-items-center text-faint"
            style={{ left: `${i * STACK_STEP}px`, zIndex: i, transform: `rotate(${STACK_TILT[i]}deg)` }}
          >
            {asset ? (
              <img src={frameUrl(asset, 1)} alt="" loading="lazy" onError={hideImage} className="w-full h-full object-cover bg-black" />
            ) : (
              <Film className="w-4 h-4" />
            )}
          </div>
        ))}
      </div>
      {more > 0 && (
        <span className="ml-3 inline-grid place-items-center h-7 min-w-7 px-2 rounded-full bg-surface-sunken text-fine text-muted shadow-edge">
          +{more}
        </span>
      )}
    </div>
  );
}

function LibrarySources({
  projectId,
  total,
  analysed,
  preparing,
  preview,
  onChanged,
}: {
  projectId: string;
  total: number;
  analysed: number;
  /** Still importing or being analysed; a clip that failed is neither. */
  preparing: number;
  preview: (Asset | null)[];
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<LibraryVideo[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [removing, setRemoving] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setLoading(true);
    const timer = setTimeout(() => {
      api.get<{ items: LibraryVideo[]; next_offset: number | null }>(`/api/projects/${projectId}/library-videos?${new URLSearchParams({ search, offset: String(offset) })}`)
        .then((r) => { if (current) { setItems(r.items); setNext(r.next_offset); setError(""); } })
        .catch((e) => { if (current) setError(String(e.message || e)); })
        .finally(() => { if (current) setLoading(false); });
    }, 200);
    return () => { current = false; clearTimeout(timer); };
  }, [open, projectId, search, offset, revision]);
  const change = async (video: LibraryVideo) => {
    setBusy(video.id); setError("");
    try {
      if (video.attached) await api.send("DELETE", `/api/projects/${projectId}/footage/assets/${encodeURIComponent(video.id)}`);
      else await api.send("POST", `/api/projects/${projectId}/footage/assets`, { asset_id: video.id });
      setRemoving(null);
      setRevision((r) => r + 1);
      onChanged();
    } catch (e) { setError(String((e as Error).message || e)); }
    finally { setBusy(null); }
  };
  return <div className="mb-4">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 max-w-2xl">
      {total > 0 && preview.length > 0 && <ClipStack preview={preview} more={total - preview.length} />}
      <div className="min-w-0">
        <p className="text-body-sm text-foreground">{total > 0 ? `${plural(total, "video", "videos")} in this project` : "No videos in this project yet"}</p>
        <p className="text-fine text-muted">
          {total === 0
            ? "Add one from your library, or add a Drive folder in the editor."
            : preparing > 0
              ? `${analysed} of ${total} analysed, ${preparing} still on the way.`
              : analysed < total
                ? `${analysed} of ${total} analysed.`
                : "All of them are read for highlights."}
        </p>
      </div>
      <button className={btnSecondary} onClick={() => setOpen(!open)} aria-expanded={open}>
        {!open && <Plus className="w-4 h-4" />} {open ? "Close library" : total > 0 ? "Add other videos" : "Choose library videos"}
      </button>
    </div>
    {open && <div className={`${card} p-4 mt-3 max-w-2xl`}>
      <p className="text-body-sm text-muted mb-3">
        Add a video from your library for analysis, with no upload needed. Its highlights and your selections belong to this project.
      </p>
      <input className="field w-full mb-3" aria-label="Search library videos" placeholder="Search videos, e.g. talk 1" value={search}
        onChange={(e) => { setSearch(e.target.value); setOffset(0); setRemoving(null); }} />
      {error && <p className="text-fine text-danger mb-2" role="alert">{error}</p>}
      {loading ? <p className="text-fine text-muted" role="status">Loading videos…</p> : <>
        {items.length === 0 && <p className="text-body-sm text-muted">No library videos match. Upload a video in the editor’s Media panel first.</p>}
        <ul className="space-y-2">
          {items.map((v) => <li key={v.id} className="flex flex-wrap items-center gap-2">
            <div className="flex-1 min-w-0"><p className="text-body-sm truncate">{v.name}</p>
              <p className="text-fine text-muted">{v.attached ? "In this project" : !v.supported ? v.unavailable_reason : v.duration ? clock(v.duration) : "Library video"}</p>
            </div>
            {removing === v.id ? <div className="w-full text-fine text-muted">
              Remove this video’s analysis and highlights from this project? The library video and timeline stay.
              <div className="flex gap-2 mt-1"><button className={btnSecondary} disabled={busy !== null} onClick={() => change(v)}>Remove from Highlights</button>
              <button className={btnGhost} onClick={() => setRemoving(null)}>Cancel</button></div>
            </div> : <button className={btnSecondary} disabled={busy !== null || !v.supported} onClick={() => v.attached ? setRemoving(v.id) : change(v)}
              aria-label={`${v.attached ? "Remove" : "Analyse"} ${v.name}`}>
              {busy === v.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{v.attached ? "Remove" : "Add for analysis"}
            </button>}
          </li>)}
        </ul>
        <div className="flex gap-2 mt-3">
          {offset > 0 && <button className={btnGhost} onClick={() => setOffset(Math.max(0, offset - 50))}>Previous</button>}
          {next !== null && <button className={btnGhost} onClick={() => setOffset(next)}>Next</button>}
        </div>
      </>}
    </div>}
  </div>;
}

function AskPanel({ projectId, brief, logged, total, onAsked }: { projectId: string; brief: string; logged: number; total: number; onAsked: (search: string) => void }) {
  const [text, setText] = useState(brief);
  const [count, setCount] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const wanted = wantedValue(count);
  const ask = async () => {
    setBusy(true);
    setErr("");
    try {
      const r = await api.send<{ search: { id: string } }>("POST", `/api/projects/${projectId}/highlights`, { brief: text, ...(wanted ? { wanted } : {}) });
      onAsked(r.search.id);
    } catch (e) {
      setErr(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`${card} p-4 sm:p-6 max-w-2xl`}>
      <h2 className="text-heading-3 mb-1">Find the highlights</h2>
      <p className="text-body-sm text-muted mb-4">
        Every logged clip is read, with its transcript, against what you are looking for. You get the soundbites and the b-roll worth an
        editor's look, each scored with the reason why, and the clips not worth anyone's time are set aside with theirs. The search is
        saved, and you can add more later.{" "}
        {logged > 0 ? `${logged} clips are logged.` : total > 0 ? "Your videos are being analysed first." : "Add a video from your library to get started."}
      </p>
      <label className="block text-fine text-muted mb-1" htmlFor="hl-brief">
        What are you looking for?
      </label>
      <textarea
        id="hl-brief"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder="e.g. A 60 to 90 second sizzle of our presence at the event: soundbites from interviews and panels, b-roll of the booth, people and stage"
        className="field w-full mb-3"
      />
      <WantedField id="hl-wanted" value={count} onChange={setCount} />
      {err && <p className="mb-2 text-fine text-danger">{err}</p>}
      <button onClick={ask} disabled={busy || total === 0 || Number.isNaN(wanted)} className={btnPrimary}>
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />} Find highlights
      </button>
    </div>
  );
}

/** How many highlights the video wants: a number, or empty for every pick worth a look. */
function WantedField({ id, value, onChange, autoFocus }: { id: string; value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  const bad = Number.isNaN(wantedValue(value));
  return (
    <div className="mb-3">
      <label className="block text-fine text-muted mb-1" htmlFor={id}>
        How many highlights?
      </label>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_WANTED}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="All"
          aria-invalid={bad}
          aria-describedby={`${id}-help`}
          autoFocus={autoFocus}
          className="field w-24 tabular-nums"
        />
        <span id={`${id}-help`} className={`text-fine ${bad ? "text-danger" : "text-faint"}`}>
          {bad
            ? `A whole number from 1 to ${MAX_WANTED}, or empty.`
            : "Empty: every pick worth a look. A number: every clip is still read, then the best that many are chosen from all the picks, for this search."}
        </span>
      </div>
    </div>
  );
}

/** The best the project asked for: where choosing them stands, and changing how many. */
function BestLine({
  list,
  projectId,
  searchId,
  onWanted,
  editing,
  setEditing,
}: {
  list: HighlightList;
  projectId: string;
  searchId: string | null;
  onWanted: (wanted: number | null) => void;
  editing: boolean;
  setEditing: (v: boolean) => void;
}) {
  const [count, setCount] = useState(list.wanted ? String(list.wanted) : "");
  useEffect(() => {
    if (editing) setCount(list.wanted ? String(list.wanted) : "");
  }, [editing, list.wanted]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const wanted = wantedValue(count);
  const save = async (value: number | null) => {
    setBusy(true);
    setErr("");
    try {
      await api.send("PUT", `/api/projects/${projectId}/highlights/wanted`, { wanted: value, search: searchId });
      setEditing(false);
      onWanted(value);
    } catch (e) {
      setErr(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  const n = list.wanted;
  const r = list.ranking;
  return (
    <>
      {n && r && !editing && (
        <p className="mt-1 tabular-nums">
          {r.status === "failed" ? (
            <span className="text-danger">
              Couldn't choose the best {n}: {r.error}{" "}
              <button onClick={() => save(n)} disabled={busy} className="underline">
                Try again
              </button>
            </span>
          ) : list.clips.pending > 0 ? (
            `Best ${n}: chosen from all the picks once the clips are read.`
          ) : choosing(list) ? (
            <>
              <Loader2 className="inline w-3.5 h-3.5 mr-1 animate-spin align-[-2px]" />
              Choosing the best {n} of {plural(list.counts.total - list.counts.dropped, "pick", "picks")}…
            </>
          ) : r.status === "waiting" ? (
            `Best ${n}: chosen again as more footage comes in.`
          ) : (
            `Best ${list.counts.best} chosen from ${plural(list.counts.total - list.counts.dropped, "pick", "picks")}, for this search. Drop one and the next comes in.`
          )}
        </p>
      )}
      {editing && (
        <div className={`${card} mt-2 p-3 max-w-2xl`}>
          <WantedField id="hl-wanted-again" value={count} onChange={setCount} autoFocus />
          {err && <p className="mb-2 text-fine text-danger">{err}</p>}
          <div className="flex gap-2">
            <button onClick={() => save(wanted)} disabled={busy || Number.isNaN(wanted)} className={btnPrimary}>
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Save
            </button>
            <button onClick={() => setEditing(false)} disabled={busy} className={btnGhost}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function Progress({
  list,
  projectId,
  onAgain,
  onSearch,
  onWanted,
}: {
  list: HighlightList;
  projectId: string;
  onAgain: () => void;
  onSearch: (id: string | null) => void;
  onWanted: (wanted: number | null) => void;
}) {
  const { clips, counts } = list;
  const searchId = list.search?.id ?? null;
  const [busy, setBusy] = useState(false);
  const again = async () => {
    setBusy(true);
    try {
      await api.send("POST", `/api/projects/${projectId}/highlights`, { search: searchId });
      onAgain();
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    setBusy(true);
    try {
      await api.send("POST", `/api/projects/${projectId}/highlights/stop`, { search: searchId });
      onAgain();
    } finally {
      setBusy(false);
    }
  };
  const read = clips.done + clips.failed;
  const [editingWanted, setEditingWanted] = useState(false);
  const [asking, setAsking] = useState(false);
  const reading = list.searches.filter((s) => s.reading).map((s) => s.title);
  return (
    <div className="mb-3 text-fine text-muted">
      {list.all ? (
        <p className="tabular-nums">
          {reading.length > 0 && (
            <>
              <Loader2 className="inline w-3.5 h-3.5 mr-1 animate-spin align-[-2px]" />
              Reading clips for {reading.join(", ")} ·{" "}
            </>
          )}
          {plural(counts.total, "pick", "picks")} ({plural(counts.soundbites, "soundbite", "soundbites")}, {counts.broll} b-roll) from{" "}
          {plural(list.searches.length, "search", "searches")}
          {counts.kept + counts.dropped > 0 && ` · ${counts.kept} kept, ${counts.dropped} dropped`}
        </p>
      ) : (
        <p className="tabular-nums">
          {clips.pending > 0 ? (
            <>
              <Loader2 className="inline w-3.5 h-3.5 mr-1 animate-spin align-[-2px]" />
              Reading clips: {read} of {read + clips.pending}
            </>
          ) : (
            `${plural(clips.done, "clip", "clips")} read${list.stopped ? " (stopped)" : ""}`
          )}
          {" · "}
          {plural(counts.total, "pick", "picks")} ({plural(counts.soundbites, "soundbite", "soundbites")}, {counts.broll} b-roll) ·{" "}
          {plural(clips.skipped, "clip", "clips")} set aside
          {counts.kept + counts.dropped > 0 && ` · ${counts.kept} kept, ${counts.dropped} dropped`}
        </p>
      )}
      {list.paused && <p className="mt-1 rounded-sm bg-warning-tint px-2 py-1.5 text-foreground">Paused: {list.paused}</p>}
      <Searches list={list} projectId={projectId} onSearch={onSearch} onAsking={setAsking} />
      {!asking && searchId && (
        <BestLine list={list} projectId={projectId} searchId={searchId} onWanted={onWanted} editing={editingWanted} setEditing={setEditingWanted} />
      )}
      {/* Reading, stopping and how many belong to one search: none in All. */}
      {searchId && (
      <div className="mt-1 -ml-2 flex flex-wrap gap-1">
        {clips.failed > 0 && (
          <button onClick={again} disabled={busy} className={btnGhost}>
            <RotateCcw className="w-3.5 h-3.5" /> Retry {clips.failed} failed
          </button>
        )}
        {clips.pending > 0 && (
          <button
            onClick={stop}
            disabled={busy}
            className={btnGhost}
            title="Stop reading for this search. The picks found so far stay, and clips logged from now on wait until you ask again."
          >
            <Square className="w-3.5 h-3.5" /> Stop
          </button>
        )}
        {clips.pending === 0 && clips.not_asked > 0 && (
          <button onClick={again} disabled={busy} className={btnGhost}>
            <Sparkles className="w-3.5 h-3.5" /> Read the {plural(clips.not_asked, "clip", "clips")} not read
          </button>
        )}
        {!asking && !editingWanted && (
          <button
            onClick={() => setEditingWanted(true)}
            disabled={busy}
            className={btnGhost}
            title="How many highlights this search wants. Nothing is read again: the best are chosen from the picks found."
          >
            <ListOrdered className="w-3.5 h-3.5" /> {list.wanted ? `How many: ${list.wanted}` : "Choose how many"}
          </button>
        )}
      </div>
      )}
    </div>
  );
}

/**
 * The project's searches, each one prompt and its picks: choosing one shows
 * only its picks, the pen (on hover) changes its prompt, and Find more starts
 * another, with the others left as they are.
 */
function Searches({
  list,
  projectId,
  onSearch,
  onAsking,
}: {
  list: HighlightList;
  projectId: string;
  onSearch: (id: string | null) => void;
  onAsking: (open: boolean) => void;
}) {
  const shown = list.search?.id ?? null;
  // The search whose prompt is being changed, "new" for Find more, or neither.
  const [form, setForm] = useState<{ edit: SearchSummary } | "new" | null>(null);
  const [text, setText] = useState("");
  const [count, setCount] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [err, setErr] = useState("");
  const wanted = wantedValue(count);
  const open = (f: { edit: SearchSummary } | "new" | null) => {
    setForm(f);
    setText(f && f !== "new" ? f.edit.brief : "");
    setCount("");
    setConfirming(false);
    setErr("");
    onAsking(f !== null);
  };
  const submit = async () => {
    if (!form) return;
    setBusy(true);
    setErr("");
    try {
      // The same prompt again is a reread: every clip read once more against it.
      const body = form === "new" ? { brief: text, ...(wanted ? { wanted } : {}) } : { search: form.edit.id, brief: text, ...(changed ? {} : { again: true }) };
      const r = await api.send<{ search: { id: string } }>("POST", `/api/projects/${projectId}/highlights`, body);
      open(null);
      onSearch(r.search.id);
    } catch (e) {
      setErr(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (s: SearchSummary) => {
    setBusy(true);
    setErr("");
    try {
      await api.send("DELETE", `/api/projects/${projectId}/highlights/searches/${s.id}`);
      open(null);
      onSearch(s.id === shown ? null : shown);
    } catch (e) {
      setErr(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  const editing = form && form !== "new" ? form.edit : null;
  const changed = editing ? text.trim() !== editing.brief.trim() : true;
  return (
    <>
      <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="Searches">
        <button
          onClick={() => onSearch(null)}
          aria-pressed={list.all}
          title="Every search's picks together"
          className={`inline-flex items-center gap-1.5 h-7 pl-3 pr-2.5 rounded-full ${list.all ? "bg-surface text-foreground shadow-raised" : "bg-surface-sunken text-muted hover:text-foreground"}`}
        >
          All
          <span className="min-w-4 text-center tabular-nums text-faint">{list.searches.reduce((n, s) => n + s.picks, 0)}</span>
        </button>
        {list.searches.map((s) => {
          const on = s.id === shown;
          return (
            <div
              key={s.id}
              className={`group/chip inline-flex items-center h-7 rounded-full ${on ? "bg-surface text-foreground shadow-raised" : "bg-surface-sunken text-muted hover:text-foreground"}`}
            >
              <button
                onClick={() => onSearch(s.id)}
                aria-pressed={on}
                title={s.brief}
                className="h-full min-w-0 max-w-56 pl-3 pr-1.5 inline-flex items-center gap-1.5 rounded-l-full"
              >
                {s.reading && <Loader2 className="w-3 h-3 shrink-0 animate-spin" aria-label="Reading clips" />}
                <span className="truncate">{s.title}</span>
              </button>
              {/* The count, swapped for the pen while the chip is hovered or focused
                  (and on the shown chip where nothing hovers); both share one cell, so
                  nothing moves. */}
              <span className="grid h-full min-w-6 pr-2 place-items-center">
                <span
                  className={`[grid-area:1/1] tabular-nums text-faint group-hover/chip:invisible group-focus-within/chip:invisible ${on ? "[@media(hover:none)]:invisible" : ""}`}
                >
                  {s.picks}
                </span>
                <button
                  onClick={() => open({ edit: s })}
                  aria-label={`Edit the search ${s.title}`}
                  title="Edit this search's prompt"
                  className={`[grid-area:1/1] invisible grid place-items-center w-6 h-6 rounded-full text-muted hover:text-foreground group-hover/chip:visible group-focus-within/chip:visible ${on ? "[@media(hover:none)]:visible" : ""}`}
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              </span>
            </div>
          );
        })}
        <button
          onClick={() => open(form === "new" ? null : "new")}
          aria-expanded={form === "new"}
          className="inline-flex items-center gap-1 h-7 pl-2.5 pr-3 rounded-full bg-surface-sunken text-muted hover:text-foreground"
          title="Start another search. Every clip is read for it, and your other searches stay as they are."
        >
          <Plus className="w-3.5 h-3.5" /> Find more
        </button>
      </div>
      {form && (
        <div className={`${card} mt-2 p-3 max-w-2xl`}>
          <label className="block text-fine text-muted mb-1" htmlFor="hl-search-brief">
            {editing
              ? "What is this search looking for? Every clip is read again against it; what you kept or dropped stays as it is."
              : "What else are you looking for? Every clip is read for this new search, and your other searches stay as they are."}
          </label>
          <textarea
            id="hl-search-brief"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            placeholder={editing ? undefined : "e.g. Wipeouts and crashes, and the reactions after"}
            className="field w-full mb-2"
            autoFocus
          />
          {!editing && <WantedField id="hl-search-wanted" value={count} onChange={setCount} />}
          {err && <p className="mb-2 text-fine text-danger">{err}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={submit} disabled={busy || !text.trim() || Number.isNaN(wanted)} className={btnPrimary}>
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : editing ? (
                <RotateCcw className="w-4 h-4" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}{" "}
              {editing ? "Find again" : "Find highlights"}
            </button>
            <button onClick={() => open(null)} disabled={busy} className={btnGhost}>
              Cancel
            </button>
            {editing &&
              (confirming ? (
                <span className="ml-auto inline-flex items-center gap-1 text-foreground">
                  Delete “{editing.title}” and its picks?
                  <button onClick={() => remove(editing)} disabled={busy} className={btnDanger}>
                    Delete
                  </button>
                  <button onClick={() => setConfirming(false)} disabled={busy} className={btnGhost}>
                    Keep
                  </button>
                </span>
              ) : (
                <button
                  onClick={() => setConfirming(true)}
                  disabled={busy}
                  className={`${btnGhost} ml-auto`}
                  title="Delete this search and its picks. Clips already on a timeline stay."
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete search
                </button>
              ))}
          </div>
        </div>
      )}
    </>
  );
}

function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-sm bg-surface-sunken p-0.5">
      {options.map((o) => (
        <button
          key={String(o.value)}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-6 px-2 rounded-xs text-fine whitespace-nowrap ${value === o.value ? "bg-surface text-foreground shadow-raised" : "text-muted hover:text-foreground"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function FilterBar({
  filters,
  setFilters,
  folders,
  counts,
  wanted,
}: {
  filters: Filters;
  setFilters: (f: Filters) => void;
  folders: string[];
  counts: HighlightList["counts"];
  wanted: number | null;
}) {
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setFilters({ ...filters, [k]: v });
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <Segmented
        label="Kind"
        value={filters.kind}
        onChange={(v) => set("kind", v)}
        options={[
          { value: "", label: "All" },
          { value: "soundbite", label: "Soundbites" },
          { value: "broll", label: "B-roll" },
        ]}
      />
      <Segmented
        label="Score"
        value={filters.min}
        onChange={(v) => set("min", v)}
        options={[
          { value: 1, label: "Any score" },
          { value: 3, label: "3+" },
          { value: 4, label: "4+" },
          { value: 5, label: "5" },
        ]}
      />
      <Segmented
        label="Review"
        value={filters.pick}
        onChange={(v) => set("pick", v)}
        options={[
          ...(wanted ? [{ value: "best" as const, label: `Best ${counts.best}` }] : []),
          { value: "all", label: "All" },
          { value: "open", label: `To review (${counts.open})` },
          { value: "keep", label: `Kept (${counts.kept})` },
          { value: "drop", label: `Dropped (${counts.dropped})` },
        ]}
      />
      {folders.length > 1 && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <SelectTrigger kind="view">{filters.folder ? shortFolder(filters.folder) : "Every folder"}</SelectTrigger>
          </PopoverTrigger>
          <PopoverContent>
            <div className="p-1 max-h-72 overflow-y-auto">
              {["", ...folders].map((f) => (
                <button
                  key={f || "all"}
                  onClick={() => {
                    set("folder", f);
                    setOpen(false);
                  }}
                  className={`w-full text-left px-2 py-1.5 rounded-sm text-body-sm hover:bg-surface-sunken ${filters.folder === f ? "font-semibold" : ""}`}
                >
                  {f ? shortFolder(f) : "Every folder"}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
      )}
      <Segmented
        label="Order"
        value={filters.sort}
        onChange={(v) => set("sort", v)}
        options={[
          { value: "score", label: "Best first" },
          { value: "clip", label: "By clip" },
        ]}
      />
    </div>
  );
}

function Stars({ n }: { n: number }) {
  return (
    <span className="inline-flex items-center gap-px" aria-label={`Score ${n} of 5`} title={`Score ${n} of 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} className={`w-3 h-3 ${i <= n ? "fill-current text-foreground" : "text-faint"}`} strokeWidth={1.5} />
      ))}
    </span>
  );
}

function PickButtons({ pick, onPick, size = "row" }: { pick: Pick; onPick: (p: Pick) => void; size?: "row" | "big" }) {
  if (size === "big") {
    return (
      <div className="flex gap-2">
        <button onClick={() => onPick("keep")} className={pick === "keep" ? `${btnPrimary}` : btnSecondary} aria-pressed={pick === "keep"}>
          <Check className="w-4 h-4" /> Keep <Kbd>Y</Kbd>
        </button>
        <button onClick={() => onPick("drop")} className={btnSecondary} aria-pressed={pick === "drop"}>
          <X className="w-4 h-4" /> Drop <Kbd>N</Kbd>
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1 shrink-0">
      <button
        onClick={() => onPick("keep")}
        aria-pressed={pick === "keep"}
        aria-label="Keep"
        title="Keep"
        className={`${btnIcon} ${pick === "keep" ? "bg-success-tint text-success hover:bg-success-tint hover:text-success" : ""}`}
      >
        <Check className="w-4 h-4" />
      </button>
      <button
        onClick={() => onPick("drop")}
        aria-pressed={pick === "drop"}
        aria-label="Drop"
        title="Drop"
        className={`${btnIcon} ${pick === "drop" ? "bg-danger-tint text-danger hover:bg-danger-tint hover:text-danger" : ""}`}
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

function PickRow({
  h,
  search,
  selected,
  onSelect,
  onPick,
}: {
  h: Highlight;
  /** The title of the search that found it, when the list holds several. */
  search?: string;
  selected: boolean;
  onSelect: () => void;
  onPick: (p: Pick) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const asset = asAsset({ ...h.clip });
  return (
    <div
      ref={ref}
      className={`flex gap-2 p-2 rounded-md ${selected ? "bg-surface shadow-edge" : "hover:bg-surface"} ${h.pick === "drop" ? "opacity-60" : ""}`}
    >
      <button onClick={onSelect} className="flex gap-3 min-w-0 flex-1 text-left" aria-current={selected}>
        <div className="w-28 sm:w-36 shrink-0 aspect-video rounded-sm overflow-hidden bg-black">
          {asset && <img src={frameUrl(asset, (h.start + h.end) / 2)} alt="" loading="lazy" onError={hideImage} className="w-full h-full object-cover" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-1.5 text-fine text-muted">
            <Stars n={h.score} />
            <span>{h.kind === "soundbite" ? "Soundbite" : "B-roll"}</span>
            {search && <span className="truncate">· {search}</span>}
            {h.speaker && <span className="truncate">· {h.speaker}</span>}
            {h.pick === "keep" && <span className="text-success">· Kept</span>}
            {h.pick === "drop" && <span className="text-danger">· Dropped</span>}
          </div>
          <p className="text-body-sm text-foreground line-clamp-3">{h.kind === "soundbite" ? `“${h.text}”` : h.text}</p>
          {h.reason && <p className="text-fine text-muted line-clamp-2">{h.reason}</p>}
          <p className="text-fine text-faint tabular-nums truncate" title={`${h.clip.folder}/${h.clip.name}`}>
            {shortFolder(h.clip.folder)} · {h.clip.name} · {clock(h.start)} to {clock(h.end)} ({(h.end - h.start).toFixed(1)} s)
          </p>
        </div>
      </button>
      <PickButtons pick={h.pick} onPick={onPick} />
    </div>
  );
}

/** The selected pick, played from its in to its out. Space plays it again. */
function Viewer({ h, onPick, onSpeaker }: { h: Highlight; onPick: (p: Pick) => void; onSpeaker: (name: string) => void }) {
  const video = useRef<HTMLMediaElement | null>(null);
  const asset = useMemo(() => asAsset({ ...h.clip }), [h.clip]);
  const range = useRef({ start: h.start, end: h.end });
  range.current = { start: h.start, end: h.end };

  const playPick = useCallback(() => {
    const v = video.current;
    if (!v) return;
    v.currentTime = range.current.start;
    v.play().catch(() => {});
  }, []);

  // A new pick in the same clip plays from its own in.
  useEffect(() => {
    const v = video.current;
    if (v && v.readyState > 0) playPick();
  }, [h.id, playPick]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== " " || (t && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(t.tagName))) return;
      e.preventDefault();
      const v = video.current;
      if (v && !v.paused) v.pause();
      else playPick();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playPick]);

  const playerProps = {
    controls: true,
    playsInline: true,
    className: "w-full h-full",
    onLoadedMetadata: playPick,
    onTimeUpdate: (e: React.SyntheticEvent<HTMLVideoElement>) => {
      // Stop at the out, so a pick is heard as the editor would cut it.
      const v = e.currentTarget;
      if (!v.paused && v.currentTime >= range.current.end && v.currentTime < range.current.end + 0.6) v.pause();
    },
  };
  return (
    <div className={`${card} p-3`}>
      <div className="aspect-video rounded-sm overflow-hidden bg-black mb-2">
        {asset &&
          (asset.media_uid ? (
            <MediaVideo key={asset.id} asset={asset} startAt={h.start} elementRef={(v) => (video.current = v)} {...playerProps} />
          ) : (
            // A clip kept in the app's own storage plays from there.
            <video key={asset.id} src={`/api/assets/${encodeURIComponent(asset.id)}/source`} ref={(v) => void (video.current = v)} {...playerProps} />
          ))}
      </div>
      <p className="text-body-sm text-foreground mb-1">{h.kind === "soundbite" ? `“${h.text}”` : h.text}</p>
      {h.kind === "soundbite" && <SpeakerField key={h.id} value={h.speaker} onSave={onSpeaker} />}
      {h.reason && <p className="text-fine text-muted mt-1">Why: {h.reason}</p>}
      <p className="text-fine text-faint tabular-nums mt-1 mb-3">
        {h.clip.folder}/{h.clip.name} · {clock(h.start)} to {clock(h.end)}
      </p>
      <PickButtons pick={h.pick} onPick={onPick} size="big" />
      <p className="mt-2 text-fine text-faint">
        <Kbd>↑</Kbd>
        <Kbd>↓</Kbd> move · <Kbd>Space</Kbd> play · <Kbd>U</Kbd> undo
      </p>
    </div>
  );
}

/**
 * Who says a soundbite. Found picks describe people as they appear; whoever
 * knows them types the name and title here, and it goes to the exports.
 */
function SpeakerField({ value, onSave }: { value: string; onSave: (name: string) => void }) {
  const [text, setText] = useState(value);
  return (
    <label className="block">
      <span className="sr-only">Who says it</span>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => onSave(text)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setText(value);
            (e.target as HTMLInputElement).blur();
          }
        }}
        placeholder="Who says it: name, title"
        title="Who says it. Type their name and title if you know them."
        className="w-full -mx-1 px-1 py-0.5 rounded-xs bg-transparent text-fine text-muted hover:bg-surface-sunken focus:bg-surface-sunken focus:text-foreground outline-none"
      />
    </label>
  );
}

function SkippedClips({
  open,
  setOpen,
  count,
  clips,
  projectId,
  searchId,
  onUsed,
}: {
  open: boolean;
  setOpen: (o: boolean) => void;
  count: number;
  clips: SkippedClip[] | undefined;
  projectId: string;
  searchId: string | null;
  onUsed: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  if (!count) return null;
  const use = async (c: SkippedClip) => {
    setBusy(c.id);
    try {
      await api.send("POST", `/api/projects/${projectId}/highlights/items`, { clip: c.id, kind: "broll", text: c.reason ? `Used anyway (${c.reason})` : "Used anyway", search: searchId });
      onUsed();
    } finally {
      setBusy(null);
    }
  };
  return (
    <details open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} className="group/sk mt-6">
      <summary className="flex items-center gap-1 py-1 text-body-sm text-muted cursor-pointer list-none [&::-webkit-details-marker]:hidden hover:text-foreground">
        <ChevronRight className="w-4 h-4 transition-transform group-open/sk:rotate-90" />
        {count} {count === 1 ? "clip" : "clips"} set aside, and why
      </summary>
      {!clips ? (
        <Loader2 className="w-4 h-4 m-2 animate-spin text-faint" />
      ) : (
        <div className="mt-1 space-y-1">
          {clips.map((c) => {
            const asset = asAsset({ ...c });
            return (
              <div key={c.id} className="flex items-center gap-3 p-2 rounded-md hover:bg-surface">
                <div className="w-20 shrink-0 aspect-video rounded-sm overflow-hidden bg-black">
                  {asset && <img src={frameUrl(asset, Math.min(2, (c.duration ?? 2) / 2))} alt="" loading="lazy" onError={hideImage} className="w-full h-full object-cover" />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-body-sm text-foreground truncate">
                    {shortFolder(c.folder)} · {c.name}
                  </p>
                  <p className="text-fine text-muted">{c.reason}</p>
                </div>
                <button onClick={() => use(c)} disabled={busy === c.id} className={btnGhost} title="Add the whole clip to the picks, kept">
                  {busy === c.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />} Use anyway
                </button>
              </div>
            );
          })}
        </div>
      )}
    </details>
  );
}

function ExportMenu({
  projectId,
  searchId,
  counts,
  wanted,
  filters,
}: {
  projectId: string;
  searchId: string | null;
  counts: HighlightList["counts"];
  wanted: number | null;
  filters: Filters;
}) {
  const [which, setWhich] = useState<"best" | "keep" | "not_dropped">(wanted ? "best" : counts.kept > 0 ? "keep" : "not_dropped");
  const [scope, setScope] = useState<"all" | "filtered">("all");
  // The number taken away: the best go back to everything not dropped.
  const pick = which === "best" && !wanted ? "not_dropped" : which;
  const n = pick === "best" ? counts.best : pick === "keep" ? counts.kept : counts.kept + counts.open;
  const href = (format: "xml" | "csv") => {
    const p = new URLSearchParams({ format, pick });
    if (searchId) p.set("search", searchId);
    if (scope === "filtered") {
      if (filters.kind) p.set("kind", filters.kind);
      if (filters.min > 1) p.set("min_score", String(filters.min));
      if (filters.folder) p.set("folder", filters.folder);
    }
    return `/api/projects/${projectId}/highlights/export?${p}`;
  };
  const filtered = !!(filters.kind || filters.min > 1 || filters.folder);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button className={btnPrimary}>
          <Download className="w-4 h-4" /> Export
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" width="w-80">
        <div className="p-3 space-y-3">
          <div>
            <p className="text-fine text-muted mb-1">Which picks</p>
            <Segmented
              label="Which picks"
              value={pick}
              onChange={setWhich}
              options={[
                ...(wanted ? [{ value: "best" as const, label: `Best ${counts.best}` }] : []),
                { value: "keep", label: `Kept (${counts.kept})` },
                { value: "not_dropped", label: `Kept and to review (${counts.kept + counts.open})` },
              ]}
            />
            {filtered && (
              <div className="mt-2">
                <Segmented
                  label="Filters"
                  value={scope}
                  onChange={setScope}
                  options={[
                    { value: "all", label: "Everything" },
                    { value: "filtered", label: "Only what's filtered" },
                  ]}
                />
              </div>
            )}
          </div>
          <div className="space-y-1">
            <a href={n ? href("xml") : undefined} aria-disabled={!n} className={`${btnSecondary} w-full ${n ? "" : "pointer-events-none opacity-50"}`}>
              <Download className="w-4 h-4" /> Premiere Pro or Resolve (.xml)
            </a>
            <a href={n ? href("csv") : undefined} aria-disabled={!n} className={`${btnSecondary} w-full ${n ? "" : "pointer-events-none opacity-50"}`}>
              <Download className="w-4 h-4" /> Sheet (.csv)
            </a>
          </div>
          <p className="text-fine text-faint">
            The .xml is a timeline of the picks on the camera files. Download the footage folder without renaming anything, import
            the .xml, and point your editor at that folder when it asks where the media is.
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
}
