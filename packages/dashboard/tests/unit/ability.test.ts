import { describe, expect, spyOn, test } from "bun:test";
import { loadAbilityRules, placeholderAbilitySource } from "../../app/utils/ability";

describe("ability source", () => {
  test("reads the rules of a source", async () => {
    expect(await loadAbilityRules(placeholderAbilitySource)).toEqual([{ action: "manage", subject: "all" }]);
  });

  test("grants nothing when the source fails", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    expect(await loadAbilityRules(() => Promise.reject(new Error("offline")))).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});
