import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { adjacentGroupMembers, threadGroups } from "@t3tools/client-runtime/state/thread-groups";
import {
  inboxActiveOrder,
  sortWorkingThreadsBySend,
} from "@t3tools/client-runtime/state/thread-inbox";
import type { ThreadListPartition } from "@t3tools/client-runtime/state/thread-list";
import { activeSortKeys } from "@t3tools/client-runtime/state/thread-sort";

/** Lists a group's running threads in Working. The rest of the group stays in Active. */
export function splitWorkingGroups(
  partition: ThreadListPartition<EnvironmentThreadShell>,
  isWorking: (thread: EnvironmentThreadShell) => boolean,
): ThreadListPartition<EnvironmentThreadShell> {
  const running = new Set(
    partition.activeThreads.filter((thread) => thread.group && isWorking(thread)),
  );
  if (running.size === 0) return partition;
  return {
    ...partition,
    activeThreads: partition.activeThreads.filter((thread) => !running.has(thread)),
    workingThreads: adjacentGroupMembers(
      sortWorkingThreadsBySend([...partition.workingThreads, ...running]),
      true,
    ),
  };
}

/**
 * A running thread still holds its group's place in Active. These are the places of the split
 * groups, by the first thread each one lists there, so that another group can drop beside them.
 */
export function splitGroupPlaces(
  activeThreads: readonly EnvironmentThreadShell[],
  workingThreads: readonly EnvironmentThreadShell[],
  visibleThreads: readonly EnvironmentThreadShell[],
  returnedAt: (thread: EnvironmentThreadShell) => number | undefined,
) {
  const running = threadGroups(workingThreads);
  const places = new Map<string, string>();
  for (const [id, listed] of threadGroups(activeThreads)) {
    if (!running.has(id)) continue;
    const members = [...listed, ...running.get(id)!];
    const keys = activeSortKeys(members, inboxActiveOrder(returnedAt), visibleThreads);
    const first = listed[0]!;
    places.set(
      scopedThreadKey(scopeThreadRef(first.environmentId, first.id)),
      [...keys.values()].sort()[0]!,
    );
  }
  return places;
}
