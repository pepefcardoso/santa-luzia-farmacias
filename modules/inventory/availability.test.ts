import { describe, expect, it } from "vitest";
import { computeAvailability } from "./availability";

describe("F2-04 AC-8: computeAvailability pure rules", () => {
  it("F2-04 AC-8: computes low and out according to onHand, reserved, margin, and lowThreshold", () => {
    // onHand 5, reserved 2, margin 1, low 3 -> effective 2 -> low
    expect(
      computeAvailability({
        onHand: 5,
        reserved: 2,
        margin: 1,
        lowThreshold: 3,
      }),
    ).toBe("low");

    // onHand 1, reserved 0, margin 1, low 3 -> effective 0 -> out
    expect(
      computeAvailability({
        onHand: 1,
        reserved: 0,
        margin: 1,
        lowThreshold: 3,
      }),
    ).toBe("out");

    // onHand 10, reserved 2, margin 1, low 3 -> effective 7 -> available
    expect(
      computeAvailability({
        onHand: 10,
        reserved: 2,
        margin: 1,
        lowThreshold: 3,
      }),
    ).toBe("available");

    // Reserved exceeding onHand clamps to out
    expect(
      computeAvailability({
        onHand: 2,
        reserved: 5,
        margin: 0,
        lowThreshold: 3,
      }),
    ).toBe("out");
  });
});
