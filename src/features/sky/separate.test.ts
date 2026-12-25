import { expect, it } from "vitest";
import { separate } from "./separate";

it("puts the shade above and the thickness below into pairs", () => {
  // Two pixels wide: a row of shade, then a row of thickness.
  const picture = Uint8ClampedArray.from([
    ...[10, 10, 10, 255],
    ...[20, 20, 20, 255],
    ...[30, 30, 30, 255],
    ...[40, 40, 40, 255],
  ]);
  expect([...separate(picture)]).toEqual([10, 30, 20, 40]);
});
