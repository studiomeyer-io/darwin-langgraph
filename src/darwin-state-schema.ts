/**
 * Surface 12 (V0.6) — `darwinStateSchema(extra?)`.
 *
 * `StateSchema` counterpart of {@link darwinAnnotation}. LangGraph.js 1.8
 * recommends `StateSchema` (Standard Schema fields, typically Zod v4) for
 * new graphs; `Annotation.Root` remains supported as the legacy path.
 *
 * Returns a `StateSchema` pre-populated with three Darwin-aware fields:
 *   - `task` (string, last-write-wins): the task fed to the Darwin agent.
 *   - `output` (string, last-write-wins): the agent's final text output.
 *   - `darwinTrajectory` (ExecutionTrace | undefined, last-write-wins):
 *     the captured execution trace.
 *
 * Composable: pass extra `StateSchema` fields via `extra` and they merge
 * into the same schema. Extra keys overwrite the Darwin defaults, matching
 * {@link darwinAnnotation}.
 *
 * Consumers who already own a `StateSchema` do not need this helper —
 * `createDarwinNode` reads and writes whatever keys `taskKey` /
 * `outputKey` / `trajectoryKey` name. Declare those keys on the consumer
 * schema (or keep the defaults) and the node runs unchanged.
 *
 * Zod is imported from the `zod/v4` permalink so the helper emits Zod 4
 * schemas on both `zod@3.25+` (compat subpath) and `zod@4`.
 *
 * @example
 * ```ts
 * import { StateGraph } from "@langchain/langgraph";
 * import { z } from "zod/v4";
 * import { createDarwinNode, darwinStateSchema } from "darwin-langgraph";
 *
 * const State = darwinStateSchema({
 *   criticVerdict: z.string().default(""),
 * });
 *
 * const graph = new StateGraph(State)
 *   .addNode("critic", createDarwinNode(critic))
 *   .compile();
 * ```
 */

import {
  MessagesValue,
  ReducedValue,
  StateSchema,
  type StateSchemaFields,
} from "@langchain/langgraph";
import type { BaseMessage } from "@langchain/core/messages";
import type { ExecutionTrace } from "darwin-agents";
import { z } from "zod/v4";

import { darwinTrajectoryAccumulatorReducer } from "./darwin-accumulating-annotation.js";

/**
 * Loose runtime guard for a captured `ExecutionTrace`. Matches the
 * forward-compat `version >= 1` check used by the callback handler and
 * the accumulating annotation reducer — extra fields pass through.
 */
export function isDarwinExecutionTrace(value: unknown): value is ExecutionTrace {
  if (!value || typeof value !== "object") return false;
  const v = (value as { version?: unknown }).version;
  return typeof v === "number" && Number.isFinite(v) && v >= 1;
}

/**
 * Zod v4 schema for a singleton trajectory channel. Accepts `undefined`
 * so graphs can start before the first Darwin node writes a trace.
 *
 * Uses `z.custom` rather than a strict object schema: `ExecutionTrace`
 * is owned by `darwin-agents` and may gain fields without an adapter
 * major. Over-validating here would drop otherwise usable traces.
 */
export const darwinTrajectorySchema = z.custom<ExecutionTrace | undefined>(
  (value) => value === undefined || isDarwinExecutionTrace(value),
);

/**
 * Zod v4 schema for the accumulating trajectory channel. Accepts the
 * stored `ExecutionTrace[]` value.
 */
export const darwinTrajectoriesSchema = z.custom<ExecutionTrace[]>(
  (value) =>
    Array.isArray(value) && value.every((entry) => isDarwinExecutionTrace(entry)),
);

/**
 * Spec object used inside `new StateSchema({ ... })`. Exported so
 * power users can spread it into their own schema when the helper
 * doesn't fit (custom key names, extra validation, etc.).
 *
 * Returned as a fresh object on every call.
 */
export function getDarwinStateSchemaFields() {
  return {
    task: z.string(),
    output: z.string().optional(),
    darwinTrajectory: darwinTrajectorySchema.optional(),
  };
}

/**
 * Build a `StateSchema` with Darwin's three default fields plus any
 * extra fields supplied by the caller.
 */
export function darwinStateSchema<Extra extends StateSchemaFields = {}>(
  extra?: Extra,
) {
  return new StateSchema({
    ...getDarwinStateSchemaFields(),
    ...(extra ?? ({} as Extra)),
  });
}

/**
 * Spec for the `messages` field — `MessagesValue` is LangGraph's
 * prebuilt message-aware reducer, the StateSchema equivalent of
 * `MessagesAnnotation` / `messagesStateReducer`.
 */
export function getDarwinMessagesStateSchemaFields() {
  return {
    ...getDarwinStateSchemaFields(),
    messages: MessagesValue,
  };
}

/**
 * `StateSchema` variant of {@link darwinMessagesAnnotation}: Darwin's
 * three default fields plus the canonical `messages` channel.
 */
export function darwinMessagesStateSchema<Extra extends StateSchemaFields = {}>(
  extra?: Extra,
) {
  return new StateSchema({
    ...getDarwinMessagesStateSchemaFields(),
    ...(extra ?? ({} as Extra)),
  });
}

const DARWIN_ACCUMULATING_STATE_RESERVED_KEYS = new Set([
  "task",
  "output",
  "darwinTrajectories",
]);

/**
 * Channel spec for the accumulating trajectory variant. Drops the
 * singleton `darwinTrajectory` field and stores every captured trace
 * under `darwinTrajectories`.
 *
 * The reducer reuses {@link darwinTrajectoryAccumulatorReducer}, so a
 * node may write either a single `ExecutionTrace` (what
 * `createDarwinNode` emits) or an array.
 */
export function getDarwinAccumulatingStateSchemaFields() {
  return {
    task: z.string(),
    output: z.string().optional(),
    darwinTrajectories: new ReducedValue(
      darwinTrajectoriesSchema.default(() => []),
      {
        inputSchema: z.custom<ExecutionTrace | ExecutionTrace[] | undefined>(
          (value) =>
            value === undefined ||
            isDarwinExecutionTrace(value) ||
            (Array.isArray(value) &&
              value.every((entry) => isDarwinExecutionTrace(entry))),
        ),
        reducer: (
          current: ExecutionTrace[],
          next: ExecutionTrace | ExecutionTrace[] | undefined,
        ) => darwinTrajectoryAccumulatorReducer(current, next),
      },
    ),
  };
}

/**
 * `StateSchema` variant of {@link darwinAccumulatingAnnotation}.
 * Pass `trajectoryKey: "darwinTrajectories"` to every `createDarwinNode`
 * that should append rather than overwrite.
 */
export function darwinAccumulatingStateSchema<
  Extra extends StateSchemaFields = {},
>(extra?: Extra) {
  if (extra) {
    for (const key of Object.keys(extra)) {
      if (DARWIN_ACCUMULATING_STATE_RESERVED_KEYS.has(key)) {
        throw new Error(
          `darwinAccumulatingStateSchema: "extra" cannot redefine the ` +
            `Darwin-managed field "${key}". Reserved keys: ` +
            `${[...DARWIN_ACCUMULATING_STATE_RESERVED_KEYS].join(", ")}.`,
        );
      }
    }
  }
  return new StateSchema({
    ...getDarwinAccumulatingStateSchemaFields(),
    ...(extra ?? ({} as Extra)),
  });
}

/** Re-export so consumers can type `state.messages` without a second import. */
export type DarwinMessagesState = {
  messages: BaseMessage[];
};
