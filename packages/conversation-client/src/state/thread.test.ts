import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationV2ThreadProjection } from "@consola/conversation";

import { v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import { applyConversationThreadItem, initialConversationThreadState } from "./thread.ts";

const snapshot = (projection: OrchestrationV2ThreadProjection, snapshotSequence: number) =>
  ({ kind: "snapshot", snapshotSequence, projection }) as const;

describe("applyConversationThreadItem", () => {
  it("keeps what retain keeps of each projection an item makes, and the stream's sequence", () => {
    const titled = { ...v2Projection, thread: { ...v2Projection.thread, title: "Whole" } };
    const kept: Array<string> = [];
    const retain = (projection: OrchestrationV2ThreadProjection) => {
      kept.push(projection.thread.title);
      return { ...projection, thread: { ...projection.thread, title: "Kept" } };
    };
    const state = applyConversationThreadItem(
      initialConversationThreadState(v2ThreadId),
      snapshot(titled, 7),
      retain,
    );
    // Retain sees the whole projection the item made, and the state holds what it answered.
    expect(kept).toEqual(["Whole"]);
    expect(state.stream.projection?.thread.title).toBe("Kept");
    expect(state.stream.sequence).toBe(7);
    // The completion marker changes no projection, so retain is not asked.
    applyConversationThreadItem(state, { kind: "synchronized" }, retain);
    expect(kept).toEqual(["Whole"]);
  });

  it("keeps the whole projection with no retain", () => {
    const state = applyConversationThreadItem(
      initialConversationThreadState(v2ThreadId),
      snapshot(v2Projection, 3),
    );
    expect(state.stream.projection).toBe(v2Projection);
  });
});
