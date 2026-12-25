import { afterEach, expect, it } from "bun:test";
import { sendCommentToAgent } from "@/components/CommentsPanel";
import type { ProjectComment } from "@/lib/projectComments";
import { useEditorStore } from "@/store/useEditorStore";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  useEditorStore.setState(useEditorStore.getInitialState());
});

it("sends a comment once however often the button is pressed", async () => {
  const comment: ProjectComment = {
    id: "c1",
    pageId: "p1",
    nodeId: null,
    body: "Make it blue",
    x: 1,
    y: 1,
    authorUserId: "u1",
    authorName: "Rae",
    authorAvatarUrl: null,
    resolvedAt: null,
    createdAt: "2026-12-25T10:00:00.000Z",
  };
  useEditorStore.setState({ comments: [comment], isAgentListening: true });
  const sent: unknown[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  }) as typeof fetch;

  await Promise.all([sendCommentToAgent("p", comment, true), sendCommentToAgent("p", comment, true)]);
  // The second press of a slower double click, on the button that now says Cancel.
  await sendCommentToAgent("p", comment, false);
  expect(sent).toEqual([{ sendToAgent: true }]);
  expect(useEditorStore.getState().comments[0].agent).toBe("queued");
});
