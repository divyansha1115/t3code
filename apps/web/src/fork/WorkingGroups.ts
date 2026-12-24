import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { adjacentGroupMembers } from "@t3tools/client-runtime/state/thread-groups";
import { sortWorkingThreadsBySend } from "@t3tools/client-runtime/state/thread-inbox";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  type SidebarListItem,
} from "../components/Sidebar.logic";

/** Lists a group's running threads in Working. The rest of the group stays in Active. */
export function splitWorkingGroups(partition: {
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly workingThreads: readonly EnvironmentThreadShell[];
  readonly isWorking: (thread: EnvironmentThreadShell) => boolean;
}) {
  const { activeThreads, workingThreads, isWorking } = partition;
  const running = new Set(activeThreads.filter((thread) => thread.group && isWorking(thread)));
  if (running.size === 0) return { activeThreads, workingThreads };
  return {
    activeThreads: activeThreads.filter((thread) => !running.has(thread)),
    workingThreads: adjacentGroupMembers(
      sortWorkingThreadsBySend([...workingThreads, ...running]),
      true,
    ),
  };
}

/**
 * Where a drop lands when groups are whole. A running thread keeps its place in Active, so it
 * counts there as a hidden row, as the rows of a collapsed group do.
 */
export function resolveWholeGroupDrop(
  items: readonly SidebarListItem[],
  wholeActiveThreads: readonly EnvironmentThreadShell[],
  activeKey: string,
  overId: string,
) {
  const listed = new Map<string, SidebarListItem>();
  for (const item of items) {
    if (item.kind === "marker") continue;
    // A running thread is in both lists here, and Working takes no drops.
    if (item.section === "working" && item.key === overId) return null;
    if (item.section === "active") listed.set(item.key, item);
  }
  const activeRows = wholeActiveThreads.flatMap((thread, index) => {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const group = thread.group?.id;
    const rows: SidebarListItem[] = [];
    if (group && group !== wholeActiveThreads[index - 1]?.group?.id)
      rows.push({ kind: "group", key: `group:active:${group}`, section: "active", group });
    rows.push({ kind: "thread", key, section: "active", ...(group && { group, hidden: true }) });
    return rows.map((row) => listed.get(sidebarListItemId(row)) ?? row);
  });
  return resolveSidebarDropTarget(
    items.flatMap((item) => {
      if (item.kind !== "marker") return item.section === "active" ? [] : [item];
      return item.marker === "active-placeholder" ? [item, ...activeRows] : [item];
    }),
    activeKey,
    overId,
  );
}
