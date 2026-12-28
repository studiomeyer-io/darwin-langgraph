/**
 * Example 5 — StateSchema + Zod v4 with a Darwin critic node and HITL.
 *
 * LangGraph.js 1.8 recommends `StateSchema` for new graphs. This example
 * keeps the consumer state in `darwinStateSchema()`, runs `createDarwinNode`
 * as the critic, pauses with `interrupt()`, and resumes with
 * `Command({ resume })`.
 *
 * `darwinAnnotation()` remains available for existing `Annotation.Root`
 * graphs — see examples 01–03.
 *
 * Run with:
 *   npm install darwin-langgraph @langchain/langgraph darwin-agents zod
 *   npx tsx examples/05-stateschema-hitl.ts
 */

import {
  Command,
  MemorySaver,
  START,
  StateGraph,
  interrupt,
} from "@langchain/langgraph";
import { defineAgent } from "darwin-agents";
import { z } from "zod/v4";

import {
  createDarwinNode,
  DarwinCallbackHandler,
  darwinStateSchema,
} from "../src/index.js";

async function main(): Promise<void> {
  const critic = defineAgent({
    name: "critic",
    role: "Diff Critic",
    description: "Reviews a proposed diff and returns accept or reject.",
    systemPrompt:
      "You are a critic. Reply with ACCEPT or REJECT and one sentence of reason.",
  });

  const State = darwinStateSchema({
    criticVerdict: z.string().default(""),
  });

  function approvalNode(state: { task: string }): { task: string } {
    const revised = interrupt<string, string>(state.task);
    return { task: revised };
  }

  const handler = new DarwinCallbackHandler({
    nodeMap: { critic: "critic" },
    onTrajectory: (event) => {
      console.log(
        `[callback] ${event.nodeName} turns=${event.trajectory.turnCount}`,
      );
    },
  });

  const graph = new StateGraph(State)
    .addNode("approval", approvalNode)
    .addNode(
      "critic",
      createDarwinNode(critic, { outputKey: "criticVerdict" }),
    )
    .addEdge(START, "approval")
    .addEdge("approval", "critic")
    .compile({ checkpointer: new MemorySaver() });

  const config = {
    configurable: { thread_id: `darwin-stateschema-${Date.now()}` },
    callbacks: [handler],
  };

  const first = await graph.invoke(
    { task: "Review the memory retrieval patch." },
    config,
  );
  console.log("interrupted:", first);

  const resumed = await graph.invoke(
    new Command({ resume: "Review the memory retrieval patch." }),
    config,
  );
  console.log("verdict:", resumed.criticVerdict);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
