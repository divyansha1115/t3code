import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { adjacentGroupMembers } from "@t3tools/client-runtime/state/thread-groups";
import { sortWorkingThreadsBySend } from "@t3tools/client-runtime/state/thread-inbox";
import type { ThreadListPartition } from "@t3tools/client-runtime/state/thread-list";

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
