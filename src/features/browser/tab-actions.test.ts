import { expect, it } from "vitest";
import { address } from "./tab-actions";

it("recognizes sites and local previews", () => {
  expect(address("localhost:8080/a", "")).toBe("http://localhost:8080/a");
  expect(address("example.org", "")).toBe("https://example.org/");
  expect(() => address("file:///test", "")).toThrow();
});
it("encodes a query once", () => {
  expect(address("a & b", "https://example.org/?q=%s")).toBe("https://example.org/?q=a%20%26%20b");
});
