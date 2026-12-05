import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Film } from "lucide-react";
import { AppNav, reportLocation, useHostNavigate } from "@clawnify/app/client";
import { EditRoute, ProjectsHome, type EditProject, type LeaveGuard } from "./edit";
import { SharedHighlightsRoute } from "./library-highlights";
import { HighlightsRoute } from "./highlights";
import { btnGhost } from "./ui";

// Minimal history-based router: `/` = your projects, `/edits/<id>` = the
// editor, `/edits/<id>/highlights` = its footage's highlights.
function useRouter() {
  const [path, setPath] = useState(() => window.location.pathname);
  const leaveGuard: LeaveGuard = useRef(null);
  const position = useRef<number>(window.history.state?.openVideoIndex ?? 0);
  const currentPath = useRef(path);
  const attempt = useRef(0);
  useEffect(() => {
    history.replaceState({ ...history.state, openVideoIndex: position.current }, "");
    const onPop = async () => {
      const to = window.location.pathname;
      const target = history.state?.openVideoIndex;
      const ticket = ++attempt.current;
      if (to === currentPath.current) return;
      const allowed = await leaveGuard.current?.();
      if (ticket !== attempt.current) return;
      if (allowed === false) {
        if (typeof target === "number" && position.current !== target) history.go(position.current - target);
        else history.pushState({ openVideoIndex: position.current }, "", currentPath.current);
        return;
      }
      position.current = target ?? 0;
      currentPath.current = to;
      setPath(to);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const navigate = useCallback(async (to: string) => {
    const ticket = ++attempt.current;
    if (to === currentPath.current || await leaveGuard.current?.() === false || ticket !== attempt.current) return;
    window.history.pushState({ openVideoIndex: ++position.current }, "", to);
    currentPath.current = to;
    setPath(to);
  }, []);
  return { path, navigate, leaveGuard };
}

/**
 * Inside the Clawnify dashboard the projects are listed in the dashboard
 * sidebar, and the open screen is kept in the host URL so a reload returns to
 * it. Anywhere else the app's own header (`standalone`) is drawn instead.
 */
function HostNav({ active, path, navigate, standalone }: { active: string; path: string; navigate: (to: string) => void; standalone: () => ReactNode }) {
  const [projects, setProjects] = useState<(Omit<EditProject, "edl"> & { video_ids?: string[] })[]>([]);
  useEffect(() => {
    fetch("/api/projects")
      .then((r) => (r.ok ? (r.json() as Promise<Omit<EditProject, "edl">[]>) : []))
      .then(setProjects)
      .catch(() => {});
    reportLocation(window.location.pathname + window.location.search);
  }, [path]);
  // A project's other videos are inside it: opening one keeps the project marked.
  const owner = projects.find((p) => p.video_ids?.some((v) => `edits/${v}` === active));
  const marked = owner ? `edits/${owner.id}` : active || "home";
  return (
    <AppNav
      title="Video"
      icon="video"
      active={marked}
      groups={[
        { items: [{ id: "home", label: "Projects", icon: "video", href: "/", home: true }, { id: "highlights", label: "Highlights", icon: "sparkles", href: "/highlights" }] },
        {
          label: "Projects",
          items: projects.map((p) => ({ id: `edits/${p.id}`, label: p.name, icon: "camera", href: `/edits/${p.id}` })),
        },
      ]}
      onNavigate={(item) => item.href && navigate(item.href)}
      standalone={standalone}
    />
  );
}

export function App() {
  const { path, navigate, leaveGuard } = useRouter();
  // The dashboard's chat opens a page here (a clip it made) through this router, without a reload.
  useHostNavigate(navigate);
  const id = decodeURIComponent(path.replace(/^\/+|\/+$/g, ""));
  const m = /^edits\/([^/]+)(\/highlights)?$/.exec(id);
  const editId = m ? m[1] : null;
  const highlights = !!m?.[2];

  return (
    <div className="h-dvh flex flex-col text-foreground">
      {/* Brand row: the app icon is the identity object, and the accent hue
          lives here (plus count badges and the focus ring) and nowhere else.
          The dashboard draws its own, so it is standalone-only. */}
      <HostNav active={editId ? `edits/${editId}` : id} path={path} navigate={navigate} standalone={() => (
      <header className="flex items-center gap-2 px-5 h-14 border-b border-border bg-surface shrink-0">
        {editId && (
          <button onClick={() => navigate("/")} className={`${btnGhost} -ml-2`}>
            <ArrowLeft className="w-4 h-4" /> Projects
          </button>
        )}
        <span className="grid place-items-center w-7 h-7 rounded-sm bg-accent text-on-accent shrink-0">
          <Film className="w-4 h-4" />
        </span>
        <span className="text-heading-3">OpenVideo</span>
        <button className={`${btnGhost} ml-auto`} onClick={() => navigate("/highlights")}>Highlights</button>
      </header>
      )} />

      {id === "highlights" ? <SharedHighlightsRoute navigate={navigate} /> : editId && highlights ? (
        <HighlightsRoute id={editId} navigate={navigate} />
      ) : editId ? (
        <EditRoute leaveGuard={leaveGuard} id={editId} navigate={navigate} />
      ) : (
        <ProjectsHome navigate={navigate} />
      )}
    </div>
  );
}
