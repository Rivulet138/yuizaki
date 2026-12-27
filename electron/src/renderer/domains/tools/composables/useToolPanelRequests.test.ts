import { describe, expect, it } from "vitest";
import { useToolPanelRequests } from "./useToolPanelRequests";

describe("tool panel request ownership", () => {
  it("accepts only the latest request for a list", () => {
    const requests = useToolPanelRequests();
    const previous = requests.beginListRead("stream");
    const current = requests.beginListRead("stream");

    expect(previous()).toBe(false);
    expect(current()).toBe(true);
  });

  it("invalidates outstanding requests when the panel pauses", () => {
    const requests = useToolPanelRequests();
    const isCurrent = requests.beginListRead("stream");

    requests.invalidate();

    expect(isCurrent()).toBe(false);
    expect(requests.active.value).toBe(false);
  });
});
