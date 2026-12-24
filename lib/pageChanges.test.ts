import { expect, it } from "bun:test";
import { takeChangeBatch } from "@/lib/pageChanges";

it("sends the oldest changes that fit and says where to resume, until none are left", () => {
  const page = (id: string, second: number) => ({ id, htmlContent: "x".repeat(40), updatedAt: new Date(second * 1000) });
  const changed = [page("a", 3), page("b", 1), page("c", 2)];
  const first = takeChangeBatch(changed, 100);
  expect(first.batch.map(({ id }) => id)).toEqual(["b", "c"]);
  expect(first.resumeFrom).toEqual(new Date(2000));
  expect(takeChangeBatch([changed[0]], 10)).toEqual({ batch: [changed[0]], resumeFrom: null });

  // Two at one moment go together, or the next poll would pick the same one again.
  const together = [page("a", 1), page("b", 1), page("c", 2)];
  expect(takeChangeBatch(together, 50).batch.map(({ id }) => id)).toEqual(["a", "b"]);

  // Counted in bytes: these are 40 characters and 120 bytes each.
  const chinese = [1, 2].map((second) => ({ ...page(String(second), second), htmlContent: "\u4e2d".repeat(40) }));
  expect(takeChangeBatch(chinese, 200).batch).toHaveLength(1);
});
