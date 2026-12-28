/**
 * LangGraph 1.8 integration — `StateSchema` + Zod v4.
 *
 * Exercises the consumer path the autonomous workflow needs:
 *   - `createDarwinNode` inside a `StateGraph` built from `StateSchema`
 *   - trajectory / output written back into schema fields
 *   - `DarwinCallbackHandler` still sees the node trajectory
 *   - `interrupt()` + `Command({ resume })` with a checkpointer
 *   - accumulating `ReducedValue` trajectories
 *   - a hand-rolled consumer `StateSchema` (no Darwin helper) using
 *     `taskKey` / `outputKey` / `trajectoryKey`
 *
 * `runAgent` is mocked; LangGraph itself is real.
 */

import {
  Command,
  MemorySaver,
  START,
  StateGraph,
  StateSchema,
  interrupt,
} from "@langchain/langgraph";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";

import {
  createDarwinNode,
  DarwinCallbackHandler,
  darwinAccumulatingStateSchema,
  darwinAnnotation,
  darwinStateSchema,
} from "../src/index.js";
import type {
  AgentDefinition,
  ExecutionTrace,
  RunResult,
} from "../src/types.js";

vi.mock("darwin-agents", async (importOriginal) => {
  const original = await importOriginal<typeof import("darwin-agents")>();
  return { ...original, runAgent: vi.fn() };
});

import { runAgent } from "darwin-agents";

const mockRunAgent = runAgent as unknown as ReturnType<typeof vi.fn>;

const trace = (mcp = 0): ExecutionTrace => ({
  version: 1,
  toolCalls: [],
  textBlockCount: 1,
  turnCount: 1,
  mcpInvocations: mcp,
  errors: [],
  capturedAt: "2026-12-28T20:00:00.000Z",
});

const result = (output: string, mcp = 0): RunResult => ({
  output,
  experiment: {
    id: `exp-${output}`,
    agentName: "mock",
    promptVersion: "v1.0.0",
    task: "t",
    taskType: "test",
    startedAt: "2026-12-28T20:00:00.000Z",
    completedAt: "2026-12-28T20:00:01.000Z",
    success: true,
    metrics: {
      successRate: 1,
      avgQuality: 1,
      avgSpeedSeconds: 1,
      avgCost: 0,
      avgTokens: 100,
      consistency: 1,
      sampleSize: 1,
    },
    trajectory: trace(mcp),
  },
});

const mkAgent = (name: string): AgentDefinition => ({
  name,
  role: `${name}-role`,
  description: `${name}-desc`,
  systemPrompt: `${name}-prompt`,
});

beforeEach(() => mockRunAgent.mockReset());
afterEach(() => vi.restoreAllMocks());

describe("StateSchema + createDarwinNode", () => {
  it("writes output and trajectory into a darwinStateSchema graph", async () => {
    mockRunAgent.mockResolvedValueOnce(result("looks good", 2));

    const events: Array<{ node: string; mcp: number }> = [];
    const handler = new DarwinCallbackHandler({
      nodeMap: { critic: "critic" },
      onTrajectory: (event) => {
        events.push({
          node: event.nodeName,
          mcp: event.trajectory.mcpInvocations,
        });
      },
    });

    const State = darwinStateSchema({
      criticVerdict: z.string().default(""),
    });

    const graph = new StateGraph(State)
      .addNode("critic", createDarwinNode(mkAgent("critic")))
      .addEdge(START, "critic")
      .compile();

    const res = await graph.invoke(
      { task: "Review this diff" },
      { callbacks: [handler] },
    );
    await new Promise((r) => setImmediate(r));

    expect(res.task).toBe("Review this diff");
    expect(res.output).toBe("looks good");
    expect(res.darwinTrajectory?.version).toBe(1);
    expect(res.darwinTrajectory?.mcpInvocations).toBe(2);
    expect(res.criticVerdict).toBe("");
    expect(events).toEqual([{ node: "critic", mcp: 2 }]);
  });

  it("runs against a consumer-owned StateSchema via taskKey/outputKey/trajectoryKey", async () => {
    mockRunAgent.mockResolvedValueOnce(result("ship it"));

    const WorkflowState = new StateSchema({
      hypothesis: z.string(),
      diffSummary: z.string(),
      criticVerdict: z.string().optional(),
      criticTrace: z.unknown().optional(),
    });

    const graph = new StateGraph(WorkflowState)
      .addNode(
        "darwin_critic_review",
        createDarwinNode(mkAgent("critic"), {
          taskKey: "diffSummary",
          outputKey: "criticVerdict",
          trajectoryKey: "criticTrace",
        }),
      )
      .addEdge(START, "darwin_critic_review")
      .compile();

    const res = await graph.invoke({
      hypothesis: "tighten date parsing",
      diffSummary: "parse ISO dates before relative phrases",
    });

    expect(res.hypothesis).toBe("tighten date parsing");
    expect(res.criticVerdict).toBe("ship it");
    expect((res.criticTrace as ExecutionTrace).version).toBe(1);
    expect(mockRunAgent).toHaveBeenCalledWith(
      expect.objectContaining({ name: "critic" }),
      "parse ISO dates before relative phrases",
      expect.any(Object),
    );
  });

  it("pauses on interrupt() and continues with Command({ resume })", async () => {
    mockRunAgent.mockResolvedValueOnce(result("reviewed-after-resume"));

    const State = darwinStateSchema();
    const checkpointer = new MemorySaver();

    const graph = new StateGraph(State)
      .addNode("approval", (state: { task: string }) => {
        const revised = interrupt<string, string>(state.task);
        return { task: revised };
      })
      .addNode("critic", createDarwinNode(mkAgent("critic")))
      .addEdge(START, "approval")
      .addEdge("approval", "critic")
      .compile({ checkpointer });

    const cfg = { configurable: { thread_id: "darwin-stateschema-hitl" } };
    const first = await graph.invoke({ task: "draft task" }, cfg);
    expect(
      Array.isArray((first as { __interrupt__?: unknown[] }).__interrupt__),
    ).toBe(true);
    expect(mockRunAgent).not.toHaveBeenCalled();

    const second = await graph.invoke(
      new Command({ resume: "approved task" }),
      cfg,
    );
    expect(second.task).toBe("approved task");
    expect(second.output).toBe("reviewed-after-resume");
    expect(second.darwinTrajectory?.version).toBe(1);
    expect(mockRunAgent).toHaveBeenCalledOnce();
  });

  it("accumulates trajectories across two Darwin nodes", async () => {
    mockRunAgent
      .mockResolvedValueOnce(result("research notes", 1))
      .mockResolvedValueOnce(result("critic notes", 0));

    const State = darwinAccumulatingStateSchema();
    const graph = new StateGraph(State)
      .addNode(
        "research",
        createDarwinNode(mkAgent("researcher"), {
          trajectoryKey: "darwinTrajectories",
        }),
      )
      .addNode(
        "critic",
        createDarwinNode(mkAgent("critic"), {
          taskKey: "output",
          trajectoryKey: "darwinTrajectories",
        }),
      )
      .addEdge(START, "research")
      .addEdge("research", "critic")
      .compile();

    const res = await graph.invoke({ task: "What is GEPA?" });
    expect(res.output).toBe("critic notes");
    expect(res.darwinTrajectories).toHaveLength(2);
    expect(res.darwinTrajectories[0]?.mcpInvocations).toBe(1);
    expect(res.darwinTrajectories[1]?.mcpInvocations).toBe(0);
  });
});

describe("Annotation.Root still works on LangGraph 1.8", () => {
  it("createDarwinNode still runs in a darwinAnnotation graph", async () => {
    mockRunAgent.mockResolvedValueOnce(result("legacy path"));
    const State = darwinAnnotation();
    const graph = new StateGraph(State)
      .addNode("research", createDarwinNode(mkAgent("researcher")))
      .addEdge(START, "research")
      .compile();
    const res = await graph.invoke({ task: "legacy" });
    expect(res.output).toBe("legacy path");
    expect(res.darwinTrajectory?.version).toBe(1);
  });
});
