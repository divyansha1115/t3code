import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";
import { createPortal } from "react-dom";

import { isCommandPaletteOpen } from "../commandPaletteBus";
import { ThreadRowLeadingStatus } from "../components/ThreadStatusIndicators";
import { usePortalContainer } from "../components/ui/portal-container";
import { cn } from "../lib/utils";
import { blockConfirmationShortcut } from "../shortcuts/dispatcher";
import { useProjects, useVisibleThreadShells } from "../state/entities";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../threadRoutes";
import type { SidebarThreadSummary } from "../types";

const SWITCHER_LIMIT = 10;

type SwitcherState = {
  readonly threads: ReadonlyArray<SidebarThreadSummary>;
  readonly highlighted: number;
};

function isThread(thread: SidebarThreadSummary, ref: ScopedThreadRef | null) {
  return ref !== null && thread.environmentId === ref.environmentId && thread.id === ref.threadId;
}

/** The open thread first, then the rest by when they were last opened. */
function recentThreads(
  threads: ReadonlyArray<SidebarThreadSummary>,
  active: ScopedThreadRef | null,
): ReadonlyArray<SidebarThreadSummary> {
  const listed = filterSearchableThreads(threads).filter(
    (thread) => thread.settledOverride !== "settled",
  );
  const current = listed.find((thread) => isThread(thread, active));
  const others = listed
    .filter((thread) => !isThread(thread, active) && thread.opens != null)
    .toSorted((left, right) => (right.opens?.openedAt ?? 0) - (left.opens?.openedAt ?? 0));
  return [...(current ? [current] : []), ...others].slice(0, SWITCHER_LIMIT);
}

/**
 * Ctrl+Tab switcher over recently opened threads. Holding Ctrl keeps it open; Tab and
 * Shift+Tab move the highlight, releasing Ctrl opens it, and Escape cancels.
 */
export function ThreadSwitcher() {
  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const navigate = useNavigate();
  const activeRef = resolveThreadRouteRef(useParams({ strict: false }));
  const portalContainer = usePortalContainer();
  const [switcher, setSwitcher] = useState<SwitcherState | null>(null);

  const open = (index: number) => {
    const target = switcher?.threads[index];
    setSwitcher(null);
    if (!target || isThread(target, activeRef)) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(target.environmentId, target.id)),
    });
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (switcher && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setSwitcher(null);
      return;
    }
    if (event.key !== "Tab" || !event.ctrlKey || event.metaKey || event.altKey) return;
    if (isCommandPaletteOpen() || blockConfirmationShortcut(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? -1 : 1;
    if (switcher) {
      setSwitcher({
        ...switcher,
        highlighted:
          (switcher.highlighted + step + switcher.threads.length) % switcher.threads.length,
      });
      return;
    }
    const recent = recentThreads(threads, activeRef);
    const hasCurrent = recent.some((thread) => isThread(thread, activeRef));
    if (recent.length < (hasCurrent ? 2 : 1)) return;
    const first = hasCurrent ? 1 : 0;
    setSwitcher({ threads: recent, highlighted: step > 0 ? first : recent.length - 1 });
  });

  const onKeyUp = useEffectEvent((event: KeyboardEvent) => {
    if (switcher && event.key === "Control") open(switcher.highlighted);
  });

  // Leaving the window mid-gesture swallows the Ctrl release, so cancel instead of opening.
  const onBlur = useEffectEvent(() => setSwitcher(null));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window key and blur events for the Ctrl+Tab thread switcher
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => onKeyDown(event);
    const keyup = (event: KeyboardEvent) => onKeyUp(event);
    const blur = () => onBlur();
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", keyup, true);
      window.removeEventListener("blur", blur);
    };
  }, []);

  if (!switcher) return null;
  const projectTitleByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project.title]),
  );
  return createPortal(
    <div
      role="listbox"
      className="dialog-glass fixed inset-x-0 top-[18vh] z-50 mx-auto flex w-[min(34rem,calc(100vw-2rem))] flex-col gap-0.5 rounded-2xl border p-1.5 shadow-lg"
    >
      {switcher.threads.map((thread, index) => (
        <div
          key={`${thread.environmentId}:${thread.id}`}
          role="option"
          aria-selected={index === switcher.highlighted}
          className={cn(
            "flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm",
            index === switcher.highlighted && "bg-(--contrast-command-highlight) text-foreground",
          )}
          onMouseDown={(event) => {
            event.preventDefault();
            open(index);
          }}
        >
          <ThreadRowLeadingStatus thread={thread} />
          <span className="min-w-0 flex-1 truncate">{thread.title}</span>
          <span className="shrink-0 truncate text-muted-foreground text-xs">
            {projectTitleByKey.get(`${thread.environmentId}:${thread.projectId}`)}
          </span>
        </div>
      ))}
    </div>,
    portalContainer ?? document.body,
  );
}
