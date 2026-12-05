// The editor's one way into AI: a conversation beside the cut.
//
// Ask what you want in your own words; the editor works out the steps and
// applies them as one undo step. It remembers the conversation, so a
// follow-up ("shorter", "a square one too") knows what it refers to, and it
// asks back instead of guessing. A request that would watch a lot of footage
// says so first and, on a yes, runs in the background (src/server/ask-jobs.ts):
// the editor keeps working, the tab can close, and the result never lands on
// top of a change made meanwhile.
//
// Inside Clawnify the conversation is the dashboard's chat, which calls the
// same /instruct: the editor then shows only the background work in a strip
// (JobStrip). This panel is the chat when the app runs on its own.

import { useCallback, useEffect, useRef, useState } from "react";
import { Crop, Film, Loader2, RotateCcw, Send, Sparkles, X } from "lucide-react";
import { api, type Edl } from "./edit";
import { btnGhost, btnIcon, btnPrimary, btnSecondary } from "./ui";

export interface AskMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  author: string | null;
  applied: string[];
  asked: boolean;
  failed: boolean;
  job_id?: string | null;
  /** Projects it made: clips cut from a long video. */
  made?: Made[];
}

export interface Made {
  id: string;
  name: string;
}

export type AskJobStatus = "proposed" | "queued" | "running" | "applied" | "stale" | "failed" | "cancelled";

export interface AskJob {
  id: string;
  status: AskJobStatus;
  instruction: string;
  applied: string[];
  /** What it is doing now, while it runs. */
  doing?: string | null;
  error: string | null;
  /** Clip projects made so far, while it runs. */
  made?: Made[];
  /** An applied change that can still be put back. */
  revertible?: boolean;
  reverted_at?: string | null;
}

const ACTIVE: AskJobStatus[] = ["queued", "running"];

/** Requests that show what it can do, sent as written. */
const SUGGESTIONS = [
  "Make a 30 second video from my clips",
  "Make 5 vertical clips with a strong hook from my talk",
  "Remove the pauses and dead air from every clip",
  "Frame it for vertical, keeping the speaker in frame",
  "Add a title for the first 3 seconds",
];

/** JSON with keys in order: the server stores a cut with its keys in another order. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/**
 * The project's conversation and its background jobs. Lives in the editor,
 * not the panel, so a job that finishes while the panel is closed still lands:
 * its result becomes an undo step when the cut on screen is the one it started
 * from, and otherwise waits for the person ("Apply anyway").
 */
export function useAsk(projectId: string, getEdl: () => Edl, onApplied: () => Promise<void>, beforeRequest: () => Promise<number>) {
  const [messages, setMessages] = useState<AskMessage[] | null>(null);
  const [jobs, setJobs] = useState<AskJob[]>([]);
  const [loadErr, setLoadErr] = useState("");
  /** Jobs whose result the editor did not take, because the cut changed first. */
  const [notTaken, setNotTaken] = useState<Set<string>>(new Set());
  const seenActive = useRef(new Set<string>());
  const handled = useRef(new Set<string>());
  const latest = useRef({ getEdl, onApplied, beforeRequest });
  latest.current = { getEdl, onApplied, beforeRequest };

  const refresh = useCallback(async () => {
    try {
      const r = await api.get<{ messages: AskMessage[]; jobs: AskJob[] }>(`/api/projects/${projectId}/ask`);
      setMessages(r.messages);
      setJobs(r.jobs);
      setLoadErr("");
      for (const j of r.jobs) {
        if (ACTIVE.includes(j.status)) seenActive.current.add(j.id);
        // Finished while this editor was open: take the result into the cut on screen.
        if (j.status === "applied" && j.applied.length > 0 && seenActive.current.has(j.id) && !handled.current.has(j.id)) {
          handled.current.add(j.id);
          const detail = await api.get<{ base_edl: Edl | null; result_edl: Edl | null }>(`/api/projects/${projectId}/ask/jobs/${j.id}`);
          if (detail.result_edl && detail.base_edl && canonical(latest.current.getEdl()) === canonical(detail.base_edl)) {
            await latest.current.onApplied();
          } else if (detail.result_edl && canonical(latest.current.getEdl()) !== canonical(detail.result_edl)) {
            // An edit made here got to the server after the job wrote: it kept
            // the person's version. Offer the job's.
            setNotTaken((s) => new Set(s).add(j.id));
          }
        }
      }
    } catch (e) {
      setLoadErr(String((e as Error).message));
      setMessages((m) => m ?? []);
    }
  }, [projectId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const active = jobs.some((j) => ACTIVE.includes(j.status));
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void refresh(), 4000);
    return () => clearInterval(t);
  }, [active, refresh]);

  const act = useCallback(
    async (jobId: string, action: "run" | "cancel" | "apply" | "revert") => {
      const revision = action === "apply" || action === "revert" ? await latest.current.beforeRequest() : undefined;
      const out = await api.send<{ result_edl?: Edl | null; base_edl?: Edl | null }>("POST", `/api/projects/${projectId}/ask/jobs/${jobId}/${action}`, revision === undefined ? undefined : { revision });
      // Put back: the cut before the change returns, as one undo step here too.
      if (action === "revert" && out.base_edl && canonical(latest.current.getEdl()) !== canonical(out.base_edl)) {
        await latest.current.onApplied();
      }
      if (action === "run") seenActive.current.add(jobId);
      if (action === "apply" && out.result_edl) {
        handled.current.add(jobId);
        await latest.current.onApplied();
        setNotTaken((s) => {
          const n = new Set(s);
          n.delete(jobId);
          return n;
        });
      }
      await refresh();
    },
    [projectId, refresh],
  );

  return { messages, setMessages, jobs, active, notTaken, loadErr, refresh, act };
}

export type Ask = ReturnType<typeof useAsk>;

/** Links to the projects a request made. */
function MadeLinks({ made, onOpen }: { made: Made[]; onOpen: (id: string) => void }) {
  return (
    <div className="mt-2 flex flex-col gap-1">
      {made.map((p) => (
        <button key={p.id} onClick={() => onOpen(p.id)} className={`${btnGhost} justify-start text-fine min-w-0`}>
          <Film className="w-3.5 h-3.5 shrink-0" /> <span className="truncate">{p.name}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * The background work, when the conversation is the dashboard's chat: one
 * short line beside the Videos menu. What a job is doing while it runs, its
 * controls when it needs the person, and "6 new videos" for a few seconds when
 * it made some. Nothing when nothing is happening: it never takes room from
 * the player.
 */
export function JobStatus({ ask }: { ask: Ask }) {
  const { jobs, notTaken, act } = ask;
  const [acting, setActing] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const was = useRef(new Map<string, AskJobStatus>());
  // A job seen running here that finished with videos: say so, briefly.
  useEffect(() => {
    for (const j of jobs) {
      const before = was.current.get(j.id);
      if (before && ACTIVE.includes(before) && !ACTIVE.includes(j.status) && j.status === "applied") {
        const n = ask.messages?.filter((m) => m.job_id === j.id).reduce((k, m) => k + (m.made?.length ?? 0), 0) ?? 0;
        setDone(n ? `${n} new video${n === 1 ? "" : "s"}` : "Done");
      }
      was.current.set(j.id, j.status);
    }
  }, [jobs, ask.messages]);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 8000);
    return () => clearTimeout(t);
  }, [done]);
  const run = async (id: string, action: "run" | "cancel" | "apply") => {
    setActing(true);
    setErr("");
    try {
      await act(id, action);
    } catch (e) {
      setErr(String((e as Error).message));
    } finally {
      setActing(false);
    }
  };
  const job = jobs.find((j) => j.status === "proposed" || ACTIVE.includes(j.status) || j.status === "stale" || notTaken.has(j.id));
  const small = `${btnGhost} h-7 px-1.5 text-fine`;
  if (err) return <span className="hidden md:inline text-fine text-danger truncate max-w-64" title={err}>{err}</span>;
  if (!job) return done ? <span className="hidden md:inline text-fine text-muted whitespace-nowrap" role="status">{done}</span> : null;
  return (
    <span className="hidden md:flex items-center gap-1 min-w-0 text-fine text-muted" role="status">
      {ACTIVE.includes(job.status) && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
      <span className="truncate max-w-72" title={job.doing ?? job.instruction}>
        {job.status === "proposed"
          ? "Run in the background?"
          : job.status === "queued"
            ? "Starting…"
            : job.status === "running"
              ? (job.doing ?? "Working…")
              : "Kept aside: the cut changed"}
      </span>
      {job.status === "proposed" && (
        <>
          <button onClick={() => run(job.id, "run")} disabled={acting} className={small}>Run</button>
          <button onClick={() => run(job.id, "cancel")} disabled={acting} className={small}>Not now</button>
        </>
      )}
      {ACTIVE.includes(job.status) && (
        <button onClick={() => run(job.id, "cancel")} disabled={acting} className={small}>Cancel</button>
      )}
      {(job.status === "stale" || notTaken.has(job.id)) && (
        <>
          <button onClick={() => run(job.id, "apply")} disabled={acting} className={small}>Apply anyway</button>
          {job.status === "stale" && <button onClick={() => run(job.id, "cancel")} disabled={acting} className={small}>Discard</button>}
        </>
      )}
    </span>
  );
}

export function AssistantPanel({
  projectId,
  ask,
  pane,
  saving,
  beforeRequest,
  canReframe,
  onApplied,
  onAutocut,
  onReframe,
  onClose,
  onOpenProject,
}: {
  projectId: string;
  ask: Ask;
  pane: "library" | "canvas" | "inspector";
  /** A change is still on its way to the server: the request would read the cut before it. */
  saving: boolean;
  beforeRequest: () => Promise<number>;
  canReframe: boolean;
  onApplied: () => Promise<void>;
  onAutocut: () => void;
  onReframe: () => void;
  onClose: () => void;
  onOpenProject: (id: string) => void;
}) {
  const { messages, setMessages, jobs, notTaken, loadErr, refresh, act } = ask;
  const [draft, setDraft] = useState("");
  const [running, setRunning] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const [actErr, setActErr] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages, running, jobs]);

  const send = async (text: string) => {
    const instruction = text.trim();
    if (!instruction || running || saving) return;
    setDraft("");
    setRunning(true);
    setActErr("");
    const mine: AskMessage = { id: `local-${Date.now()}`, role: "user", text: instruction, author: null, applied: [], asked: false, failed: false };
    setMessages((m) => [...(m ?? []), mine]);
    try {
      const out = await api.send<{ edl: Edl; said: string; applied: string[]; asked: boolean }>(
        "POST",
        `/api/projects/${projectId}/instruct`,
        { instruction, revision: await beforeRequest() },
      );
      // Only a request that changed something becomes an undo step.
      if (out.applied.length > 0) await onApplied();
    } catch (e) {
      setActErr(String((e as Error).message));
      setDraft(instruction);
    } finally {
      await refresh();
      setRunning(false);
      input.current?.focus();
    }
  };

  const doAct = async (jobId: string, action: "run" | "cancel" | "apply" | "revert") => {
    setActing(`${jobId}:${action}`);
    setActErr("");
    try {
      await act(jobId, action);
    } catch (e) {
      setActErr(String((e as Error).message));
    } finally {
      setActing(null);
    }
  };

  const startOver = async () => {
    await api.send("DELETE", `/api/projects/${projectId}/ask`).catch(() => {});
    await refresh();
    input.current?.focus();
  };

  const empty = messages !== null && messages.length === 0;
  // A job's controls go under the last message about it.
  const lastOfJob = new Map<string, string>();
  for (const m of messages ?? []) if (m.job_id) lastOfJob.set(m.job_id, m.id);
  const jobById = new Map(jobs.map((j) => [j.id, j]));

  const controls = (job: AskJob) => {
    const busy = (a: string) => acting === `${job.id}:${a}`;
    if (job.status === "proposed") {
      return (
        <div className="mt-2 flex gap-1.5">
          <button onClick={() => doAct(job.id, "run")} disabled={acting !== null} className={btnPrimary}>
            {busy("run") ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />} Run in background
          </button>
          <button onClick={() => doAct(job.id, "cancel")} disabled={acting !== null} className={btnGhost}>
            Not now
          </button>
        </div>
      );
    }
    if (ACTIVE.includes(job.status)) {
      return (
        <div className="mt-2 rounded-sm bg-surface-sunken px-3 py-2 text-fine text-muted">
          <div className="flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span className="flex-1" aria-live="polite">
              {job.status === "queued" ? "Starting in the background…" : `${job.doing ?? "Working"}…`}
            </span>
            <button onClick={() => doAct(job.id, "cancel")} disabled={acting !== null} className={`${btnGhost} h-6 text-fine`}>
              Cancel
            </button>
          </div>
          {job.made?.length ? <MadeLinks made={job.made} onOpen={onOpenProject} /> : null}
          {job.applied.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 text-faint">
              {job.applied.map((a, i) => (
                <li key={i}>✓ {a}</li>
              ))}
            </ul>
          )}
          <p className="mt-1.5 text-faint">Keep editing if you like: your changes stay, and this then waits for you to apply it.</p>
        </div>
      );
    }
    if (job.revertible && !saving) {
      return (
        <button onClick={() => doAct(job.id, "revert")} disabled={acting !== null} className={`${btnGhost} mt-1 h-7 text-fine`} title="Put the cut back as it was before this change">
          {busy("revert") ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />} Put back
        </button>
      );
    }
    if (job.reverted_at) return <p className="mt-1 text-fine text-faint">Put back.</p>;
    if (job.status === "stale" || notTaken.has(job.id)) {
      return (
        <div className="mt-2 flex gap-1.5">
          <button onClick={() => doAct(job.id, "apply")} disabled={acting !== null} className={btnSecondary}>
            {busy("apply") && <Loader2 className="w-4 h-4 animate-spin" />} Apply anyway
          </button>
          {job.status === "stale" && (
            <button onClick={() => doAct(job.id, "cancel")} disabled={acting !== null} className={btnGhost}>
              Discard
            </button>
          )}
        </div>
      );
    }
    return null;
  };

  return (
    <aside
      aria-label="AI"
      className={`${pane === "inspector" ? "flex" : "hidden"} lg:flex flex-col w-full lg:w-80 shrink-0 border-l border-border bg-surface min-h-0`}
    >
      <div className="flex items-center gap-2 px-4 h-11 border-b border-border shrink-0">
        <Sparkles className="w-4 h-4 text-muted" />
        <h2 className="text-heading-3 flex-1">AI</h2>
        {!empty && messages !== null && (
          <button onClick={startOver} disabled={running} className={btnIcon} title="Start a new conversation" aria-label="Start a new conversation">
            <RotateCcw className="w-4 h-4" />
          </button>
        )}
        <button onClick={onClose} className={btnIcon} title="Close" aria-label="Close AI">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div ref={list} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 py-3 space-y-3">
        {messages === null && (
          <div className="flex items-center gap-2 text-fine text-muted">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading the conversation…
          </div>
        )}
        {loadErr && <div className="text-fine text-danger break-words">{loadErr}</div>}
        {empty && (
          <div>
            <p className="text-body-sm text-muted">
              Add your clips, then say what you want in your own words: it can build the cut from them, or change the
              one you have. Every request is one step you can undo.
            </p>
            <div className="mt-3 flex flex-col gap-1.5">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => send(s)}
                  disabled={running || saving}
                  className="w-full rounded-sm bg-surface px-2.5 py-1.5 text-left text-button text-foreground shadow-raised hover:bg-surface-sunken disabled:opacity-50 disabled:pointer-events-none"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages?.map((m) => {
          if (m.role === "user") {
            return (
              <div key={m.id} className="flex flex-col items-end">
                {m.author && <span className="text-fine text-faint mb-0.5">{m.author}</span>}
                <div className="max-w-[90%] rounded-md bg-surface-sunken px-3 py-2 text-body-sm whitespace-pre-wrap break-words">{m.text}</div>
              </div>
            );
          }
          const job = m.job_id && lastOfJob.get(m.job_id) === m.id ? jobById.get(m.job_id) : undefined;
          return (
            <div key={m.id} className="text-body-sm">
              <p className={`whitespace-pre-wrap break-words ${m.failed ? "text-danger" : ""}`}>{m.text}</p>
              {m.applied.length > 0 && (
                <ul className="mt-1 space-y-0.5 text-fine text-faint">
                  {m.applied.map((a, i) => (
                    <li key={i}>{a}</li>
                  ))}
                </ul>
              )}
              {m.made?.length ? <MadeLinks made={m.made} onOpen={onOpenProject} /> : null}
              {job && controls(job)}
            </div>
          );
        })}
        {running && (
          <div className="flex items-center gap-2 text-fine text-muted">
            <Loader2 className="w-4 h-4 animate-spin" /> Working through the cut…
          </div>
        )}
        {actErr && <div className="text-fine text-danger break-words">{actErr}</div>}
      </div>

      <div className="border-t border-border p-3 shrink-0">
        <div className="flex gap-1.5 mb-2">
          <button onClick={onAutocut} className={`${btnGhost} text-fine`} title="Assemble a cut from several clips">
            <Sparkles className="w-3.5 h-3.5" /> Auto-cut
          </button>
          <button onClick={onReframe} disabled={!canReframe} className={`${btnGhost} text-fine`} title="Frame each shot for the format">
            <Crop className="w-3.5 h-3.5" /> AI reframe
          </button>
        </div>
        <form
          className="flex items-end gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void send(draft);
          }}
        >
          <textarea
            ref={input}
            className="field min-h-10 max-h-40 flex-1 resize-none"
            rows={2}
            placeholder="e.g. put the demo first and make it 45 seconds"
            aria-label="What to change"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(draft);
              }
            }}
          />
          <button type="submit" disabled={running || saving || !draft.trim()} className={btnPrimary} aria-label="Send">
            <Send className="w-4 h-4" />
          </button>
        </form>
        {saving && !running && <p className="mt-1.5 text-fine text-faint">Saving your last change first…</p>}
      </div>
    </aside>
  );
}
