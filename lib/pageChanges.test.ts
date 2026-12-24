import { expect, it } from "bun:test";
import { takeChangeBatch } from "@/lib/pageChanges";

it("sends the oldest changes that fit and says where to resume, until none are left", () => {
  const page = (id: string, second: number) => ({ id, htmlContent: "x".repeat(40), updatedAt: new Date(second * 1000) });
  const changed = [page("a", 3), page("b", 1), page("c", 2)];
  const first = takeChangeBatch(changed, 100);
  expect(first.batch.map(({ id }) => id)).toEqual(["b", "c"]);
  expect(first.resumeFrom).toEqual(new Date(2000));
  expect(takeChangeBatch([changed[0]], 10)).toEqual({ batch: [changed[0]], resumeFrom: null });
});
