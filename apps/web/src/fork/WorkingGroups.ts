import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { adjacentGroupMembers, threadGroups } from "@t3tools/client-runtime/state/thread-groups";
import { sortWorkingThreadsBySend } from "@t3tools/client-runtime/state/thread-inbox";
import {
  partitionThreadList,
  type PartitionThreadListInput,
} from "@t3tools/client-runtime/state/thread-list";

/** Lists a group's running threads in Working. The rest of the group stays in Active. */
export function partitionWithWorkingGroups(
  input: PartitionThreadListInput<EnvironmentThreadShell>,
) {
  const partition = partitionThreadList(input);
  if (!input.workingShelfEnabled) return partition;
  const running = new Set(
    partition.activeThreads.filter((thread) => thread.group && input.isWorking?.(thread)),
  );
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
 * A running thread still holds its group's place in Active. This gives the first thread a split
 * group lists there the key of that place, so that a row can drop next to the group or at its top.
 */
export function splitGroupPlaces(
  draggedKey: string,
  keysById: ReadonlyMap<string, string | null>,
  activeThreads: readonly EnvironmentThreadShell[],
  workingThreads: readonly EnvironmentThreadShell[],
) {
  const places = new Map(keysById);
  const running = threadGroups(workingThreads);
  for (const [id, listed] of threadGroups(activeThreads)) {
    if (!running.has(id)) continue;
    const members = [...listed, ...running.get(id)!].map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    const place = members.map((key) => keysById.get(key)!).sort()[0]!;
    // The dragged thread hands its own key to the next one when it leaves the group.
    if (members[0] !== draggedKey) places.set(members[0]!, place);
  }
  return places;
}
