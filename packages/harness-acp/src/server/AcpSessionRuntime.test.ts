import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as EffectAcpErrors from "@consola/acp-protocol/errors";
import * as HostProcess from "@consola/harness-core/server/HostProcess";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as AcpSessionRuntime from "./AcpSessionRuntime.ts";

const layerTest = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);

/**
 * An agent that dies before it answers, the way Antigravity's linux-arm64 build dies on a kernel
 * with 16 KiB pages: it closes its stdin, so the runtime's first write to it fails, says why on
 * stderr and aborts, at once or after `wait` (a `sleep 0` would still start a process, and the
 * race below needs the abort to follow the message at once).
 */
const dyingAgent = (wait?: "0.1") =>
  [
    "exec 0<&-",
    "echo 'stdin closed' >&2",
    ...(wait === undefined ? [] : [`sleep ${wait}`]),
    "echo 'Check failed: sysconf(_SC_PAGE_SIZE) == kPageSize' >&2",
    "kill -ABRT $$",
  ].join("\n");

/** Starts the agent, waits until its stdin is closed, and asks it to initialize. */
const initializeAgainst = (script: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const stdinClosed = yield* Deferred.make<void>();
      const runtime = yield* AcpSessionRuntime.make({
        spawn: { command: "sh", args: ["-c", script], cwd: process.cwd() },
        cwd: process.cwd(),
        clientInfo: { name: "acp-session-runtime-test", version: "0.0.0" },
        onStderr: (text) =>
          text.includes("stdin closed")
            ? Deferred.succeed(stdinClosed, undefined).pipe(Effect.asVoid)
            : Effect.void,
      });
      // So the runtime's write of `initialize` is the one that finds the pipe closed.
      yield* Deferred.await(stdinClosed);
      return yield* runtime.initialize().pipe(Effect.exit);
    }),
  );

/** `initialize` failed with the agent's abort and what it said on stderr, never otherwise. */
const assertDiedOfAbort = (exit: Exit.Exit<unknown, EffectAcpErrors.AcpError>, label: string) => {
  assert.isTrue(Exit.isFailure(exit), `${label}: initialize succeeded`);
  if (!Exit.isFailure(exit)) return;
  // An interrupt alone has no error: Antigravity's install read it as cancelled.
  const error = Cause.findErrorOption(exit.cause);
  assert.isTrue(Option.isSome(error), `${label}: ${Cause.pretty(exit.cause)}`);
  if (Option.isNone(error)) return;
  assert.instanceOf(
    error.value,
    EffectAcpErrors.AcpProcessExitedError,
    `${label}: ${Cause.pretty(exit.cause)}`,
  );
  const exited = error.value as EffectAcpErrors.AcpProcessExitedError;
  assert.equal(exited.signal, "SIGABRT", label);
  assert.match(exited.stderr ?? "", /Check failed: sysconf/, label);
};

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "a request pending when the agent dies",
  () => {
    it.live("a write that fails while the agent still runs ends with its exit, not the write", () =>
      initializeAgainst(dyingAgent("0.1")).pipe(
        Effect.map((exit) => assertDiedOfAbort(exit, "write failed, exit 100 ms later")),
        Effect.provide(layerTest),
      ),
    );

    // Its end closes the runtime's scope, and the RPC client then resumes the pending call as
    // interrupted, often before the end's own error reaches it: each attempt is a new race.
    it.live("fails with the agent's exit when it dies at once, never as interrupted", () =>
      Effect.gen(function* () {
        for (let attempt = 1; attempt <= 10; attempt++) {
          assertDiedOfAbort(yield* initializeAgainst(dyingAgent()), `attempt ${attempt}`);
        }
      }).pipe(Effect.provide(layerTest)),
    );
  },
);
