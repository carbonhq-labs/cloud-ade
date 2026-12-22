import { expect, it, vi } from "vitest";
import { oncePer } from "@/lib/oncePer";

it("reads each object once, whatever the answer was", () => {
  const read = vi.fn((o: { n: number }) => (o.n > 1 ? o.n : null));
  const once = oncePer(read);
  const [a, b] = [{ n: 1 }, { n: 2 }];
  expect([once(a), once(a), once(b), once(b), once({ n: 2 })]).toEqual([null, null, 2, 2, 2]);
  expect(read).toHaveBeenCalledTimes(3);
});
