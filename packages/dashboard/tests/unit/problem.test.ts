import { describe, expect, test } from "bun:test";
import { ApiProblem, parseProblem, toProblem } from "../../app/utils/problem";

describe("problem documents", () => {
  test("reads an RFC 9457 problem document", () => {
    const body = {
      type: "unknown-plugin",
      code: "UNKNOWN_PLUGIN",
      title: "Unknown plugin",
      status: 404,
      detail: "No plugin is registered as hello.",
      requestId: "a7b0",
    };

    expect(parseProblem(body, 404)).toEqual(body);
  });

  test("derives the type from the code when it is missing", () => {
    expect(parseProblem({ code: "PLUGIN_FAILED", title: "Plugin failed" }, 503)).toEqual({
      type: "plugin-failed",
      code: "PLUGIN_FAILED",
      title: "Plugin failed",
      status: 503,
    });
  });

  test("falls back to a generic problem for other bodies", () => {
    expect(parseProblem("<html>Bad gateway</html>", 502)).toMatchObject({ code: "HTTP_ERROR", status: 502 });
    expect(parseProblem(undefined, 0)).toMatchObject({ code: "NETWORK_ERROR", title: "The API is unreachable" });
  });

  test("turns thrown errors into problems", () => {
    const problem = { type: "forbidden", code: "FORBIDDEN", title: "Forbidden", status: 403 };
    expect(toProblem(new ApiProblem(problem))).toBe(problem);
    expect(toProblem({ status: 403, data: problem })).toEqual(problem);
    expect(toProblem(new TypeError("fetch failed"))).toMatchObject({ code: "NETWORK_ERROR" });
  });
});
