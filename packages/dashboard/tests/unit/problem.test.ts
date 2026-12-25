import { describe, expect, test } from "bun:test";
import { ApiProblem, describeProblem, failedRequestProblem, parseProblem, toProblem } from "../../app/utils/problem";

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

  test("keeps the title and detail of a problem without the code extension", () => {
    expect(parseProblem({ type: "out-of-credit", title: "Out of credit", detail: "Balance is 30." }, 403)).toEqual({
      type: "out-of-credit",
      code: "OUT_OF_CREDIT",
      title: "Out of credit",
      status: 403,
      detail: "Balance is 30.",
    });
    expect(parseProblem({ type: "https://example.com/probs/x", title: "Gateway down" }, 502)).toMatchObject({
      code: "HTTP_ERROR",
      title: "Gateway down",
    });
  });

  test("describes a problem with its detail and request id", () => {
    const problem = { type: "forbidden", code: "FORBIDDEN", title: "Forbidden", status: 403 };
    expect(describeProblem({ ...problem, detail: "No.", requestId: "7f1c" })).toBe("No. · Request ID: 7f1c");
    expect(describeProblem({ ...problem, requestId: "7f1c" })).toBe("Request ID: 7f1c");
    expect(describeProblem(problem)).toBeUndefined();
  });

  test("falls back to a generic problem for other bodies", () => {
    expect(parseProblem("<html>Bad gateway</html>", 502)).toMatchObject({ code: "HTTP_ERROR", status: 502 });
    expect(parseProblem(undefined, 0)).toMatchObject({ code: "NETWORK_ERROR", title: "The API is unreachable" });
  });

  test("turns thrown errors into problems", () => {
    const problem = { type: "forbidden", code: "FORBIDDEN", title: "Forbidden", status: 403 };
    expect(toProblem(new ApiProblem(problem))).toBe(problem);
    expect(toProblem(new TypeError("fetch failed"))).toMatchObject({ code: "NETWORK_ERROR" });
  });

  test("reads the problem of a failed Eden request", () => {
    const problem = { type: "forbidden", code: "FORBIDDEN", title: "Forbidden", status: 403 };
    const response = new Response(null, { status: 403 });
    expect(failedRequestProblem({ error: { status: 403, value: problem }, status: 403, response })).toEqual(problem);
    expect(
      failedRequestProblem({ error: { status: 502, value: "<html>Bad gateway</html>" }, status: 502, response })
    ).toMatchObject({ code: "HTTP_ERROR", status: 502, title: "The API answered with status 502" });
    // Eden reports a request without an answer as a 503 with no response.
    expect(
      failedRequestProblem({
        error: { status: 503, value: new TypeError("fetch failed") },
        status: 503,
        response: undefined,
      })
    ).toMatchObject({ code: "NETWORK_ERROR", status: 0 });
  });
});
