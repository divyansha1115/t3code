import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_TERMINAL_BUFFER_STATE,
  terminalOutputText,
} from "@t3tools/client-runtime/state/terminal";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, part, plural, T, useGT, Var } from "gt-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { create } from "zustand";

import { useComposerDraftStore } from "../composerDraftStore";
import { Button, InlineButton } from "../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { SidebarMenuButton, useSidebarMobile } from "../components/ui/sidebar";
import { toastManager } from "../components/ui/toast";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { useNowMinute } from "../hooks/useNowMinute";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { m } from "../i18n/messages";
import { cn, randomUUID } from "../lib/utils";
import { ensureLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { registerCommands } from "../shortcuts/dispatcher";
import { useServerConfigs } from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import { terminalEnvironment } from "../state/terminal";
import { formatRelativeTimeLabel } from "../timestampFormat";

const TerminalViewport = lazy(() =>
  import("../components/ThreadTerminalDrawer").then((module) => ({
    default: module.TerminalViewport,
  })),
);

// PARCC accepts logins from the lab machine only, so every command runs there.
const MACHINE = "nerdslab-ws01";
const LOGIN_NODE = "login01.betty.parcc.upenn.edu";
const THREAD_ID = ThreadId.make("fork:parcc");
const CHECK_INTERVAL_MS = 5 * 60_000;
const CHECK_TIMEOUT_MS = 60_000;

const STATUS_SCRIPT = [
  "export SLURM_TIME_FORMAT=%s",
  "echo",
  "echo @@JOBS",
  String.raw`squeue --me -h -O \"JobID:|,State:|,Partition:|,NodeList:|,StartTime:|,EndTime:|,tres-alloc:|\" || exit`,
  "echo @@LAB",
  "/vast/parcc/sw/bin/parcc_sqos.py",
  "echo @@FREE",
  "/vast/parcc/sw/bin/parcc_sfree.py",
].join("; ");

// Slurm knows which GPUs are mine but not whether anything runs on them, so this looks inside each
// running B200 job and prints "job free" or "job busy" per GPU. Free is what the parcc skill calls
// idle: little memory in use, and no run holding the GPU's lock while it is still setting up.
const USE_SCRIPT = String.raw`echo; for job in \$(squeue --me -h -t R -p dgx-b200 -o %A); do timeout 100 srun --jobid=\$job --overlap -N1 -n1 -c1 --mem=0 bash -c \"mkdir -p /tmp/\\\$SLURM_JOB_ID; nvidia-smi --query-gpu=index,memory.used --format=csv,noheader,nounits | tr -d , | while read -r i mem; do if [ \\\$mem -lt 1024 ] && flock -n /tmp/\\\$SLURM_JOB_ID/gpu\\\$i.lock true; then echo \$job free; else echo \$job busy; fi; done\" & done; wait`;
// A step inside a job can take over a minute to start.
const USE_TIMEOUT_MS = 2 * 60_000;

interface Job {
  readonly id: string;
  readonly running: boolean;
  readonly gpus: number;
  readonly kind: string;
  readonly node: string;
  /** Epoch ms: when a running job ends or a waiting one is expected to start. */
  readonly at: number | null;
}

interface Status {
  readonly jobs: ReadonlyArray<Job>;
  readonly lab: { readonly used: number; readonly limit: number } | null;
  readonly free: ReadonlyArray<{
    readonly partition: string;
    readonly free: number;
    readonly total: number;
  }>;
}

interface ParccState {
  readonly open: boolean;
  readonly checking: boolean;
  readonly checkedAt: number;
  readonly status: Status | null;
  readonly problem: "signed-out" | "failed" | null;
  readonly checkingUse: boolean;
  /** Free GPUs in each running job, by job id. A job that could not be looked into is left out. */
  readonly free: ReadonlyMap<string, number>;
}

const useParcc = create<ParccState>()(() => ({
  open: false,
  checking: false,
  checkedAt: 0,
  status: null,
  problem: null,
  checkingUse: false,
  free: new Map(),
}));

function useLab() {
  const configs = useServerConfigs();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const lab = [...configs].find(([, config]) => config.environment.label === MACHINE);
  if (!lab) return null;
  const [environmentId, config] = lab;
  const connected = presentations.get(environmentId)?.connection.phase === "connected";
  return { environmentId, config, connected };
}

/** Cmd+Option+G: my PARCC GPUs. Does nothing unless the lab machine is one of the environments. */
export function ParccGpus() {
  const lab = useLab();
  return lab ? <ParccDialog {...lab} /> : null;
}

/** Counts my GPUs in the sidebar, or says why it cannot. Hidden while I have none. */
export function ParccSummary() {
  const gt = useGT();
  const lab = useLab();
  const { status, problem, free } = useParcc();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  if (lab === null) return null;

  const gpus = { free: 0, inUse: 0, running: 0, waiting: 0 };
  for (const job of status?.jobs ?? []) {
    const idle = free.get(job.id);
    if (!job.running) gpus.waiting += job.gpus;
    else if (idle === undefined) gpus.running += job.gpus;
    else {
      gpus.free += idle;
      gpus.inUse += job.gpus - idle;
    }
  }
  const counts = [
    { label: gt`free`, count: gpus.free, color: "text-success" },
    { label: gt`in use`, count: gpus.inUse, color: "text-destructive" },
    { label: gt`running`, count: gpus.running, color: "" },
    { label: gt`waiting`, count: gpus.waiting, color: "text-warning" },
  ].filter(({ count }) => count > 0);
  if (status === null ? problem === null : counts.length === 0) return null;

  return (
    <SharedTooltipTrigger
      render={
        <SidebarMenuButton
          size="sm"
          className="h-auto"
          onClick={() => {
            if (isMobile) setOpenMobile(false);
            useParcc.setState({ open: true });
          }}
        >
          <span className="flex flex-col gap-1">
            <span>PARCC</span>
            <span className="flex flex-wrap gap-x-3.5 font-normal tabular-nums">
              {!lab.connected
                ? gt`${{ machine: MACHINE }} is offline`
                : problem === "signed-out"
                  ? gt`Signed out`
                  : problem === "failed"
                    ? gt`Could not check`
                    : counts.map(({ label, count, color }) => (
                        <span key={label}>
                          <span className={cn("font-medium", color)}>{count}</span> {label}
                        </span>
                      ))}
            </span>
          </span>
        </SidebarMenuButton>
      }
      label={gt`PARCC GPUs (⌥⌘G)`}
    />
  );
}

function ParccDialog({
  environmentId,
  config,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly config: EnvironmentServerConfig;
  readonly connected: boolean;
}) {
  const { checkedAt, open } = useParcc();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const popupRef = useRef<HTMLDivElement>(null);

  // Also while closed, so the toast can say when waiting GPUs are ready.
  const due = connected && now - checkedAt >= CHECK_INTERVAL_MS;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks PARCC for the queue on a timer
  useEffect(() => {
    if (due) void checkParcc(environmentId, config.cwd);
  }, [due, environmentId, config.cwd]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for a window-level key
  useEffect(
    () =>
      registerCommands(
        {},
        {
          capture: true,
          onKeyDown: (event) => {
            if (!event.metaKey || !event.altKey || event.code !== "KeyG") return false;
            event.preventDefault();
            event.stopPropagation();
            useParcc.setState((current) => ({ open: !current.open }));
          },
        },
      ),
    [],
  );

  return (
    <Dialog open={open} onOpenChange={(next) => useParcc.setState({ open: next })}>
      {/* Otherwise a job's Cancel button starts focused, one Enter from being pressed. */}
      <DialogPopup ref={popupRef} initialFocus={popupRef} className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            <T>PARCC GPUs</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <ParccStatus
            environmentId={environmentId}
            config={config}
            connected={connected}
            now={now}
          />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function ParccStatus({
  environmentId,
  config,
  connected,
  now,
}: {
  readonly environmentId: EnvironmentId;
  readonly config: EnvironmentServerConfig;
  readonly connected: boolean;
  readonly now: number;
}) {
  const gt = useGT();
  const { checking, checkedAt, status, problem } = useParcc();
  const [signInId, setSignInId] = useState<string | null>(null);
  const check = () => void checkParcc(environmentId, config.cwd);
  const send = (command: string) => sendToParcc(environmentId, config.cwd, command);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends the login prompt on the lab machine
  useEffect(() => {
    if (signInId === null) return;
    return () => closeTerminal(environmentId, signInId);
  }, [environmentId, signInId]);

  if (!connected) {
    return (
      <Line dot="bg-muted-foreground/40" label={gt`${{ machine: MACHINE }} is offline`} detail="" />
    );
  }
  if (problem === "signed-out") {
    return (
      <>
        <Line
          dot="bg-muted-foreground/40"
          label={gt`Signed out`}
          detail={
            <Button
              size="xs"
              onClick={() => void openSignIn(environmentId, config.cwd).then(setSignInId)}
            >
              <T>Sign in</T>
            </Button>
          }
        />
        <SignInDialog
          environmentId={environmentId}
          config={config}
          terminalId={signInId}
          onClose={() => {
            setSignInId(null);
            check();
          }}
        />
      </>
    );
  }
  if (problem === "failed") {
    return (
      <Line
        dot="bg-destructive"
        label={gt`Could not check`}
        detail={
          <Button variant="outline" size="xs" disabled={checking} onClick={check}>
            <T>Retry</T>
          </Button>
        }
      />
    );
  }
  if (status === null) {
    return <Line dot="bg-muted-foreground/40" label={gt`Checking…`} detail="" />;
  }

  const running = status.jobs.filter((job) => job.running);
  const waiting = status.jobs.filter((job) => !job.running);

  return (
    <div className="flex flex-col gap-4 text-sm">
      <Section title={gt`My GPUs`}>
        {status.jobs.length === 0 ? (
          <span className="text-muted-foreground">
            <T>None running or waiting</T>
          </span>
        ) : null}
        {running.map((job) => (
          <RunningJob key={job.id} job={job} now={now} />
        ))}
        {waiting.map((job) => (
          <WaitingJob key={job.id} job={job} now={now} checking={checking} send={send} />
        ))}
      </Section>
      <RequestForm checking={checking} send={send} />
      {status.lab ? (
        <Section title={gt`NerDS lab`}>
          <Line
            label={gt`B200s in use`}
            detail={gt`${{ used: status.lab.used }} of ${{ limit: status.lab.limit }}`}
          />
        </Section>
      ) : null}
      <Section title={gt`Free on PARCC`}>
        {status.free.map(({ partition, free, total }) => (
          <Line key={partition} label={partition} detail={gt`${{ free }} of ${{ total }}`} />
        ))}
      </Section>
      <div className="flex justify-between border-t border-border/60 pt-3 text-muted-foreground">
        <span>
          <T>
            Checked <Var>{formatRelativeTimeLabel(new Date(checkedAt).toISOString(), now)}</Var>
          </T>
        </span>
        <InlineButton tone="muted" onClick={check}>
          <T>Refresh</T>
        </InlineButton>
      </div>
    </div>
  );
}

function Section({
  title,
  children,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-muted-foreground">{title}</span>
      {children}
    </div>
  );
}

function Line({
  dot,
  label,
  detail,
}: {
  readonly dot?: string;
  readonly label: string;
  readonly detail: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 text-sm">
      {dot ? <span className={cn("size-2 shrink-0 rounded-full", dot)} /> : null}
      <span className="min-w-0 truncate">{label}</span>
      <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{detail}</span>
    </div>
  );
}

function RunningJob({ job, now }: { readonly job: Job; readonly now: number }) {
  const gt = useGT();
  const target = useThreadRouteTarget();
  const addToThread = () => {
    if (target === null) return;
    const draftTarget = target.kind === "server" ? target.threadRef : target.draftId;
    const store = useComposerDraftStore.getState();
    const draft = store.getComposerDraft(draftTarget)?.prompt ?? "";
    const text = `Run this on my PARCC GPUs with the \`parcc\` skill on ${MACHINE}: job ${job.id}, ${job.gpus} × ${job.kind} on ${job.node}, until ${clockTime(job.at, now)}. Don't request more GPUs.`;
    store.setPrompt(draftTarget, draft.trim() === "" ? text : `${draft}\n\n${text}`);
  };
  return (
    <>
      <Line
        dot="bg-success"
        label={gt`${{ gpus: job.gpus }} × ${{ kind: job.kind }} on ${{ node: job.node }}`}
        detail={timeLeft(job.at, now)}
      />
      <DialogClose
        render={
          <Button variant="outline" size="xs" disabled={target === null} onClick={addToThread} />
        }
      >
        <T>Use in thread</T>
      </DialogClose>
    </>
  );
}

function WaitingJob({
  job,
  now,
  checking,
  send,
}: {
  readonly job: Job;
  readonly now: number;
  readonly checking: boolean;
  readonly send: (command: string) => Promise<void>;
}) {
  const gt = useGT();
  const cancel = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      [
        gt`Take ${{ gpus: job.gpus }} × ${{ kind: job.kind }} out of the PARCC queue?`,
        gt`This request loses its place in line.`,
      ].join("\n"),
      { variant: "destructive" },
    );
    // The job may have started since the last check, and then it must keep running.
    if (confirmed) await send(`scancel --state=PENDING ${job.id}`);
  };
  return (
    <div className="flex items-center gap-2">
      <span className="size-2 shrink-0 rounded-full bg-warning" />
      <div className="min-w-0 flex-1">
        <div>{gt`${{ gpus: job.gpus }} × ${{ kind: job.kind }}, waiting`}</div>
        <div className="text-muted-foreground">
          {job.at === null
            ? gt`no start time yet`
            : gt`starts about ${{ time: clockTime(job.at, now) }}`}
        </div>
      </div>
      <Button variant="outline" size="xs" disabled={checking} onClick={() => void cancel()}>
        <T>Cancel</T>
      </Button>
    </div>
  );
}

function RequestForm({
  checking,
  send,
}: {
  readonly checking: boolean;
  readonly send: (command: string) => Promise<void>;
}) {
  const gt = useGT();
  const [gpus, setGpus] = useState("2");
  const [time, setTime] = useState("2-00:00:00");
  const [requesting, setRequesting] = useState(false);
  const times: Record<string, string> = {
    "0-12:00:00": gt`12 h`,
    "1-00:00:00": gt`1 day`,
    "2-00:00:00": gt`2 days`,
  };
  const request = async () => {
    setRequesting(true);
    await send(`sbatch --gpus=${gpus} --time=${time} ~/gpu-request.sh`);
    setRequesting(false);
  };
  return (
    <Section title={gt`Request GPUs`}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
        <T>GPUs</T>
        <ToggleGroup
          aria-label={gt`GPUs`}
          className="w-full *:flex-1"
          value={[gpus]}
          onValueChange={([next]) => next && setGpus(next)}
        >
          {["1", "2", "4"].map((count) => (
            <Toggle key={count} value={count}>
              {count}
            </Toggle>
          ))}
        </ToggleGroup>
        <T>Time</T>
        <ToggleGroup
          aria-label={gt`Time`}
          className="w-full *:flex-1"
          value={[time]}
          onValueChange={([next]) => next && setTime(next)}
        >
          {Object.entries(times).map(([value, label]) => (
            <Toggle key={value} value={value}>
              {label}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      <Button size="compact" disabled={checking} onClick={() => void request()}>
        {requesting
          ? gt`Requesting…`
          : gt`${plural(
              { count: Number(gpus) },
              {
                one: part`Request ${{ count: Number(gpus) }} GPU for ${{ time: times[time] }}`,
                other: part`Request ${{ count: Number(gpus) }} GPUs for ${{ time: times[time] }}`,
              },
            )}`}
      </Button>
    </Section>
  );
}

function SignInDialog({
  environmentId,
  config,
  terminalId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly config: EnvironmentServerConfig;
  readonly terminalId: string | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <Dialog open={terminalId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Sign in to PARCC</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="h-64" data-thread-terminal-drawer>
            {terminalId !== null ? (
              <Suspense>
                <TerminalViewport
                  threadRef={scopeThreadRef(environmentId, THREAD_ID)}
                  threadId={THREAD_ID}
                  terminalId={terminalId}
                  terminalLabel={gt`Sign in to PARCC`}
                  cwd={config.cwd}
                  advancedTypography={false}
                  onSessionExited={onClose}
                  autoFocus
                  visible
                  keybindings={config.keybindings}
                />
              </Suspense>
            ) : null}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/** Runs one Slurm command, after any check still going, and refreshes the list. */
async function sendToParcc(environmentId: EnvironmentId, cwd: string, command: string) {
  if (useParcc.getState().checking) {
    await new Promise<void>((resolve) => {
      const stop = useParcc.subscribe(({ checking }) => {
        if (checking) return;
        stop();
        resolve();
      });
    });
  }
  const output = (await checkParcc(environmentId, cwd, command)) ?? "";
  if (/^@@ACCEPTED/m.test(output)) return;
  if (/^@@SIGNED_OUT/m.test(output)) {
    toastManager.add({
      type: "error",
      title: m(msg`Signed out of PARCC`),
      description: m(msg`Nothing was sent. Sign in and try again.`),
    });
    return;
  }
  const errors = [...output.matchAll(/(?:sbatch|scancel): error: (.*)/g)].map(([, text]) => text);
  toastManager.add(
    errors.length > 0
      ? { type: "error", title: m(msg`PARCC refused`), description: errors.join(". ") }
      : {
          type: "error",
          title: m(msg`No answer from PARCC`),
          description: m(
            msg`It may still have gone through. Check your GPUs before you try again.`,
          ),
        },
  );
}

/** Refreshes the list, after running `command` if there is one, and returns what was printed. */
async function checkParcc(environmentId: EnvironmentId, cwd: string, command?: string) {
  if (useParcc.getState().checking) return null;
  useParcc.setState({ checking: true, checkedAt: Date.now() });
  const output = await runCheck(
    environmentId,
    cwd,
    command ? `${command} 2>&1 && echo @@ACCEPTED; ${STATUS_SCRIPT}` : STATUS_SCRIPT,
  );
  const previous = useParcc.getState().status;
  const status = output === null ? null : parseStatus(output);
  if (status === null) {
    const problem = output !== null && /^@@SIGNED_OUT/m.test(output) ? "signed-out" : "failed";
    useParcc.setState({ checking: false, problem });
    return output;
  }
  useParcc.setState({ checking: false, status, problem: null });
  if (status.jobs.some((job) => job.running)) void checkUse(environmentId, cwd);
  for (const job of status.jobs) {
    const wasWaiting = previous?.jobs.some(({ id, running }) => id === job.id && !running);
    if (!job.running || !wasWaiting) continue;
    toastManager.add({
      type: "success",
      title: m(
        msg`${plural(
          { count: job.gpus },
          {
            one: part`Your ${{ count: job.gpus }} GPU on PARCC is ready`,
            other: part`Your ${{ count: job.gpus }} GPUs on PARCC are ready`,
          },
        )}`,
      ),
      description: m(msg`On ${{ node: job.node }} until ${{ end: clockTime(job.at, Date.now()) }}`),
    });
  }
  return output;
}

/** Counts the free GPUs in my running jobs. Apart from the list, which would have to wait for it. */
async function checkUse(environmentId: EnvironmentId, cwd: string) {
  if (useParcc.getState().checkingUse) return;
  useParcc.setState({ checkingUse: true });
  const output = (await runCheck(environmentId, cwd, USE_SCRIPT, USE_TIMEOUT_MS)) ?? "";
  const gpus = [...output.matchAll(/^(\d+) (free|busy)\r?$/gm)];
  const free = new Map<string, number>();
  for (const { id, gpus: held } of useParcc.getState().status?.jobs ?? []) {
    const mine = gpus.filter(([, job]) => job === id);
    if (mine.length !== held) continue;
    free.set(id, mine.filter(([, , use]) => use === "free").length);
  }
  useParcc.setState({ checkingUse: false, free });
}

/** Runs a script on PARCC from its own terminal on the lab machine and returns what it printed. */
async function runCheck(
  environmentId: EnvironmentId,
  cwd: string,
  script: string,
  timeoutMs = CHECK_TIMEOUT_MS,
): Promise<string | null> {
  const terminalId = `check-${randomUUID()}`;
  const opened = await runAtomCommand(
    appAtomRegistry,
    terminalEnvironment.open,
    {
      environmentId,
      input: {
        threadId: THREAD_ID,
        terminalId,
        cwd,
        cols: 1000,
        // A plain shell, so the command stays out of the login shell's history.
        env: { T3CODE_TERMINAL_SHELL: "/bin/sh" },
      },
    },
    { reportFailure: false, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) },
  );
  if (opened._tag !== "Success") return null;
  const { promise, resolve } = Promise.withResolvers<string | null>();
  const unsubscribe = appAtomRegistry.subscribe(
    terminalEnvironment.observe({ environmentId, input: { threadId: THREAD_ID, terminalId } }),
    (result) => {
      const buffer = AsyncResult.getOrElse(result, () => EMPTY_TERMINAL_BUFFER_STATE);
      const text = terminalOutputText(buffer.output);
      if (/^@@DONE/m.test(text)) resolve(text);
    },
    { immediate: true },
  );
  const timeout = setTimeout(() => resolve(null), timeoutMs);
  // Only reuses the connection that is already open. A failed login every few minutes could lock
  // the account, and without ProxyCommand=false ssh tries one when that connection is full.
  // The first echo ends the shell's prompt line, so every marker starts a line of its own.
  writeTerminal(
    environmentId,
    terminalId,
    `echo; if ssh -O check ${LOGIN_NODE} 2>/dev/null; then ssh -n -o BatchMode=yes -o ControlMaster=no -o ProxyCommand=false ${LOGIN_NODE} 'bash -lc "${script}"'; else echo @@SIGNED_OUT; fi; echo @@DONE; exit\n`,
  );
  const output = await promise;
  clearTimeout(timeout);
  unsubscribe();
  closeTerminal(environmentId, terminalId);
  return output;
}

async function openSignIn(environmentId: EnvironmentId, cwd: string): Promise<string | null> {
  const terminalId = `sign-in-${randomUUID()}`;
  const opened = await runAtomCommand(appAtomRegistry, terminalEnvironment.open, {
    environmentId,
    input: { threadId: THREAD_ID, terminalId, cwd },
  });
  if (opened._tag !== "Success") return null;
  writeTerminal(environmentId, terminalId, `ssh -fN ${LOGIN_NODE} && exit\n`);
  return terminalId;
}

function writeTerminal(environmentId: EnvironmentId, terminalId: string, data: string) {
  void runAtomCommand(appAtomRegistry, terminalEnvironment.write, {
    environmentId,
    input: { threadId: THREAD_ID, terminalId, data },
  });
}

function closeTerminal(environmentId: EnvironmentId, terminalId: string) {
  void runAtomCommand(appAtomRegistry, terminalEnvironment.close, {
    environmentId,
    input: { threadId: THREAD_ID, terminalId, deleteHistory: true },
  });
}

function parseStatus(output: string): Status | null {
  const sections = /^@@JOBS\r?\n([^]*)^@@LAB\r?\n([^]*)^@@FREE\r?\n([^]*)^@@DONE/m.exec(output);
  if (sections === null) return null;
  const [, jobs = "", lab = "", free = ""] = sections;
  const labUse = /^\s*dgx\s+GPU\s+(\d+)\/(\d+)/m.exec(lab);
  return {
    // Soonest first, and jobs Slurm has no time for last.
    jobs: jobs
      .split("\n")
      .flatMap((line) => {
        const [id = "", state = "", partition = "", node = "", start, end, tres = ""] = line
          .trim()
          .split("|");
        const gpus = Number(/gres\/gpu=(\d+)/.exec(tres)?.[1] ?? 0);
        // CONFIGURING is a job whose node is still being set up, so it counts as waiting.
        if (gpus === 0 || !["RUNNING", "CONFIGURING", "PENDING"].includes(state)) return [];
        const running = state === "RUNNING";
        const kind = partition === "dgx-b200" ? "B200" : partition;
        // Slurm prints N/A for a waiting job it has no estimate for.
        const at = Number(running ? end : start) * 1000 || null;
        return [{ id, running, gpus, kind, node, at }];
      })
      .sort((a, b) => (a.at ?? Number.MAX_VALUE) - (b.at ?? Number.MAX_VALUE)),
    lab: labUse ? { used: Number(labUse[1]), limit: Number(labUse[2]) } : null,
    free: free.split("\n").flatMap((line) => {
      const [partition = "", , , , gpus = ""] = line.trim().split(/\s+/);
      const counts = /^(\d+)\/(\d+)$/.exec(gpus);
      if (counts === null || counts[2] === "0") return [];
      return [{ partition, free: Number(counts[1]), total: Number(counts[2]) }];
    }),
  };
}

function clockTime(at: number | null, now: number) {
  if (at === null) return "";
  return new Date(at).toLocaleString(undefined, {
    // Within a day the time alone is clear.
    weekday: at - now < 24 * 60 * 60_000 ? undefined : "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

function timeLeft(end: number | null, now: number) {
  if (end === null) return "";
  const minutes = Math.max(0, Math.round((end - now) / 60_000));
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h left`;
  return hours > 0 ? `${hours}h ${minutes % 60}m left` : `${minutes}m left`;
}
