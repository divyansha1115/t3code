import { msg } from "gt-react";
import { useEffect } from "react";

import { isCommandPaletteOpen } from "../commandPaletteBus";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useStableCallback } from "../hooks/useStableCallback";
import { m } from "../i18n/messages";
import { blockConfirmationShortcut, registerCommands } from "../shortcuts/dispatcher";

/** Cmd+Option+S: starts a side chat on the open thread, as the right panel's + menu does. */
export function useSideChatShortcut(
  enabled: boolean,
  view: Window,
  open: () => void,
  disabledReason: string | null,
) {
  const start = useStableCallback(() => {
    if (disabledReason === null) {
      open();
      return;
    }
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: m(msg("Side chat not started")),
        description: disabledReason,
      }),
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for a window-level key
  useEffect(() => {
    if (!enabled) return;
    return registerCommands(
      {},
      {
        view,
        capture: true,
        onKeyDown: (event) => {
          if (!event.metaKey || !event.altKey || event.code !== "KeyS") return false;
          if (isCommandPaletteOpen(view)) return false;
          if (blockConfirmationShortcut(event)) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) start();
        },
      },
    );
  }, [enabled, view, start]);
}
