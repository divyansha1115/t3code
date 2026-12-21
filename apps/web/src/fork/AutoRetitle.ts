import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { useEffect, useEffectEvent, useRef } from "react";

import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { useThreadShells } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";

const CHECK_INTERVAL_MS = 10 * 60 * 1000;
const RENAMED_STORAGE_KEY = "fork:auto-retitle:renamed";
const RenamedThreads = Schema.Array(Schema.String);

/**
 * Every 10 minutes, regenerates the title of each thread with something new since its title was
 * last made, as the thread menu's Regenerate title does. Threads an agent started keep their
 * titles, and so do threads renamed by hand until Regenerate title runs on them.
 */
export function AutoRetitle() {
  const threads = useThreadShells();
  const regenerateTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const previous = useRef(new Map<string, EnvironmentThreadShell>());

  const observe = useEffectEvent((threads: ReadonlyArray<EnvironmentThreadShell>) => {
    for (const thread of threads) {
      const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
      const prior = previous.current.get(key);
      previous.current.set(key, thread);
      if (prior === undefined) continue;
      // Regenerate title records lastTitleRegeneration. A thread's first title records none,
      // so it is told apart from a rename by the titleRegeneration it ends.
      const regenerated =
        thread.source.lastTitleRegeneration?.requestId !==
        prior.source.lastTitleRegeneration?.requestId;
      const renamedByHand =
        thread.title !== prior.title &&
        prior.titleRegeneration == null &&
        thread.titleRegeneration == null;
      if (!regenerated && !renamedByHand) continue;
      const renamed = new Set(readLocalStorageValue(RENAMED_STORAGE_KEY, [], RenamedThreads));
      if (regenerated) renamed.delete(key);
      else renamed.add(key);
      writeLocalStorageValue(RENAMED_STORAGE_KEY, [...renamed], [], RenamedThreads);
    }
  });

  const sweep = useEffectEvent(() => {
    const renamed = new Set(readLocalStorageValue(RENAMED_STORAGE_KEY, [], RenamedThreads));
    for (const thread of threads) {
      if (
        thread.latestRun === null ||
        thread.source.createdBy !== "user" ||
        thread.archivedAt !== null ||
        thread.titleRegeneration != null ||
        renamed.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id }))
      ) {
        continue;
      }
      // A running turn's new output moves updatedAt. A finished thread's updatedAt also moves
      // when it is settled, so for it only the end of its latest turn counts.
      const activity = thread.latestRun.completedAt ?? thread.updatedAt;
      const last = thread.source.lastTitleRegeneration;
      const changed =
        last == null || Date.parse(activity) > DateTime.toEpochMillis(last.completedAt);
      if (!changed) continue;
      void regenerateTitle({
        environmentId: thread.environmentId,
        input: { threadId: thread.id },
      });
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers threads renamed by hand, which keep their titles
  useEffect(() => observe(threads), [threads]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer that asks the server for new titles while mounted
  useEffect(() => {
    const interval = setInterval(() => sweep(), CHECK_INTERVAL_MS);
    return () => clearInterval(interval);
  }, []);

  return null;
}
