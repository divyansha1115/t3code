import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import {
  dispatchCommandPalette,
  useCommandPalettePopupMount,
  useCommandPaletteStore,
} from "../commandPaletteStore";
import { filterCommandPaletteGroups } from "../components/CommandPalette.logic";
import { CommandPaletteContent } from "../components/CommandPaletteContent";
import { useEnvironmentLookups, useSortedProjectGroups } from "../components/CommandPaletteLookups";
import { buildProjectSearchItems } from "../components/CommandPaletteProjectItems";
import { CommandPaletteResults } from "../components/CommandPaletteResults";
import { CommandDialog, CommandDialogPopup } from "../components/ui/command";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { getClientSettings } from "../hooks/useSettings";
import { resolveThreadActionProjectRef } from "../lib/chatThreadActions";
import { registerCommands } from "../shortcuts/dispatcher";
import { buildSidebarProjectPickerEntries } from "../sidebarProjectGrouping";
import { useVisibleThreadShells } from "../state/entities";
import { primaryServerKeybindingsAtom } from "../state/server";
import { buildThreadRouteParams } from "../threadRoutes";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { useUiStateStore } from "../uiStateStore";

/** Cmd+Option+P: a search over projects only. */
export function ProjectFinder() {
  const gt = useGT();
  const [open, setOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for a window-level key and for the command palette opening
  useEffect(() => {
    const disposeKey = registerCommands(
      {},
      {
        capture: true,
        onKeyDown: (event) => {
          if (!event.metaKey || !event.altKey || event.code !== "KeyP") return false;
          event.preventDefault();
          event.stopPropagation();
          dispatchCommandPalette({ _tag: "SetOpen", open: false });
          setOpen(true);
        },
      },
    );
    const disposePalette = useCommandPaletteStore.subscribe((palette) => {
      if (palette.open) setOpen(false);
    });
    return () => {
      disposeKey();
      disposePalette();
    };
  }, []);

  return (
    <CommandDialog open={open} onOpenChange={setOpen}>
      <CommandDialogPopup
        aria-label={gt`Choose a project`}
        className="overflow-hidden"
        onBackdropPointerDown={() => setOpen(false)}
      >
        <ProjectFinderContent onPick={() => setOpen(false)} />
      </CommandDialogPopup>
    </CommandDialog>
  );
}

function ProjectFinderContent({ onPick }: { readonly onPick: () => void }) {
  // Counts as the command palette while on screen, so the app's other shortcuts stand down.
  useCommandPalettePopupMount();
  const gt = useGT();
  const navigate = useNavigate();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const threads = filterSearchableThreads(useVisibleThreadShells());
  const newThreadContext = useHandleNewThread();
  const { environmentLabelById, projectEnvironmentLocationById } = useEnvironmentLookups();
  const projectGroups = useSortedProjectGroups(environmentLabelById);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState<string | null>(null);

  const entries = buildSidebarProjectPickerEntries({
    groups: pickableProjectGroups(projectGroups),
    preferredProjectRef: resolveThreadActionProjectRef({
      ...newThreadContext,
      activeThread: newThreadContext.activeThread ?? undefined,
    }),
  });
  const groupByKey = new Map(
    entries.map(({ group, targetProject }) => [
      `${targetProject.environmentId}:${targetProject.id}`,
      group,
    ]),
  );
  const items = useOrderWhileOpen(
    buildProjectSearchItems({
      projects: entries.map(({ group, targetProject }) => ({
        ...targetProject,
        displayName: group.displayName,
      })),
      projectGroupByTargetKey: groupByKey,
      locationByEnvironmentId: projectEnvironmentLocationById,
      runProject: async (project) => {
        const group = groupByKey.get(`${project.environmentId}:${project.id}`)!;
        // Sets the sidebar's scope as its own menu does. Otherwise a project outside the scope
        // widens it to all projects.
        useThreadSelectionStore.getState().clearSelection();
        useUiStateStore.getState().setSidebarProjectScopeKeys([group.projectKey]);
        const now = new Date().toISOString();
        const [latestThread] = sortThreads(
          threads.filter(
            (thread) =>
              thread.archivedAt === null &&
              thread.settledOverride !== "settled" &&
              !effectiveSnoozed(thread, { now }) &&
              group.memberProjectRefs.some(
                (ref) =>
                  ref.environmentId === thread.environmentId && ref.projectId === thread.projectId,
              ),
          ),
          getClientSettings().sidebarThreadSortOrder,
        );
        if (latestThread) {
          await navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(
              scopeThreadRef(latestThread.environmentId, latestThread.id),
            ),
          });
          return;
        }
        await newThreadContext.handleNewThread(scopeProjectRef(project.environmentId, project.id));
      },
    }),
    (item) => item.value,
    true,
  );
  const groups = filterCommandPaletteGroups({
    activeGroups: [{ value: "projects", label: gt`Projects`, items }],
    query,
    isInSubmenu: true,
    projectSearchItems: [],
    threadSearchItems: [],
  });
  const values = groups.flatMap((group) => group.items.map((item) => item.value));

  return (
    <CommandPaletteContent
      aria-label={gt`Choose a project`}
      autoHighlight="always"
      footerActionLabel={gt`Open project`}
      inputProps={{ placeholder: gt`Search projects` }}
      mode="none"
      items={values}
      onItemHighlighted={(value) => setHighlighted(typeof value === "string" ? value : null)}
      onValueChange={(value) => {
        setHighlighted(null);
        setQuery(value);
      }}
      value={query}
    >
      <CommandPaletteResults
        groups={groups}
        // Rows kept by a search send no highlight event, so fall back to the first row.
        highlightedItemValue={highlighted ?? values[0] ?? null}
        isActionsOnly={false}
        keybindings={keybindings}
        onExecuteItem={(item) => {
          if (item.kind !== "action") return;
          onPick();
          void item.run();
        }}
        emptyStateMessage={gt`No matching projects.`}
      />
    </CommandPaletteContent>
  );
}
