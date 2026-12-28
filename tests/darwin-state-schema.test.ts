/**
 * Tests for the V0.6 StateSchema helpers (`darwinStateSchema` and variants).
 *
 * Annotation.Root helpers stay covered by their own files. This suite
 * pins the StateSchema factories: field names, extra-field merge,
 * reserved-key guard, and that `StateGraph` accepts the returned schema.
 */

import { StateGraph } from "@langchain/langgraph";
import { describe, expect, it } from "vitest";
import { z } from "zod/v4";

import {
  darwinAccumulatingStateSchema,
  darwinMessagesStateSchema,
  darwinStateSchema,
  darwinTrajectoriesSchema,
  darwinTrajectorySchema,
  getDarwinAccumulatingStateSchemaFields,
  getDarwinMessagesStateSchemaFields,
  getDarwinStateSchemaFields,
  isDarwinExecutionTrace,
} from "../src/darwin-state-schema.js";
import type { ExecutionTrace } from "../src/types.js";

const fakeTrace = (capturedAt = "2026-12-28T20:00:00.000Z"): ExecutionTrace => ({
  version: 1,
  toolCalls: [],
  textBlockCount: 0,
  turnCount: 1,
  mcpInvocations: 0,
  errors: [],
  capturedAt,
});

describe("isDarwinExecutionTrace", () => {
  it("accepts a v1 trace and a forward-compat v2 trace", () => {
    expect(isDarwinExecutionTrace(fakeTrace())).toBe(true);
    expect(isDarwinExecutionTrace({ ...fakeTrace(), version: 2 })).toBe(true);
  });

  it("rejects null, primitives, and objects without a numeric version", () => {
    expect(isDarwinExecutionTrace(null)).toBe(false);
    expect(isDarwinExecutionTrace("trace")).toBe(false);
    expect(isDarwinExecutionTrace({ toolCalls: [] })).toBe(false);
  });
});

describe("trajectory Zod schemas", () => {
  it("accepts undefined / valid traces and rejects malformed accumulator values", () => {
    expect(darwinTrajectorySchema.parse(undefined)).toBeUndefined();
    expect(darwinTrajectorySchema.parse(fakeTrace())?.version).toBe(1);
    expect(darwinTrajectoriesSchema.parse([fakeTrace()])).toHaveLength(1);
    expect(() => darwinTrajectoriesSchema.parse("nope")).toThrow();
    expect(() => darwinTrajectoriesSchema.parse([{ toolCalls: [] }])).toThrow();
  });
});

describe("getDarwinStateSchemaFields", () => {
  it("returns task, output, darwinTrajectory", () => {
    expect(Object.keys(getDarwinStateSchemaFields()).sort()).toEqual([
      "darwinTrajectory",
      "output",
      "task",
    ]);
  });

  it("returns a fresh object on every call", () => {
    const a = getDarwinStateSchemaFields();
    const b = getDarwinStateSchemaFields();
    expect(a).not.toBe(b);
  });
});

describe("darwinStateSchema", () => {
  it("builds a StateSchema that StateGraph accepts", () => {
    const State = darwinStateSchema();
    const graph = new StateGraph(State)
      .addNode("noop", async () => ({}))
      .addEdge("__start__", "noop")
      .compile();
    expect(graph).toBeDefined();
    expect(State.getChannelKeys().sort()).toEqual([
      "darwinTrajectory",
      "output",
      "task",
    ]);
  });

  it("merges extra Zod v4 fields into the same schema", () => {
    const State = darwinStateSchema({
      criticVerdict: z.string().default(""),
    });
    expect(State.getChannelKeys()).toContain("criticVerdict");
    expect(State.getChannelKeys()).toContain("task");
  });
});

describe("darwinMessagesStateSchema", () => {
  it("includes the messages field", () => {
    expect(Object.keys(getDarwinMessagesStateSchemaFields()).sort()).toEqual([
      "darwinTrajectory",
      "messages",
      "output",
      "task",
    ]);
    const State = darwinMessagesStateSchema();
    expect(State.getChannelKeys()).toContain("messages");
  });
});

describe("darwinAccumulatingStateSchema", () => {
  it("replaces the singleton trajectory field with darwinTrajectories", () => {
    const keys = Object.keys(getDarwinAccumulatingStateSchemaFields()).sort();
    expect(keys).toEqual(["darwinTrajectories", "output", "task"]);
    const State = darwinAccumulatingStateSchema();
    expect(State.getChannelKeys()).toContain("darwinTrajectories");
    expect(State.getChannelKeys()).not.toContain("darwinTrajectory");
  });

  it("fails loud when extra would overwrite a reserved field", () => {
    expect(() =>
      darwinAccumulatingStateSchema({
        darwinTrajectories: z.array(z.unknown()),
      }),
    ).toThrow(/cannot redefine/);
  });
});
