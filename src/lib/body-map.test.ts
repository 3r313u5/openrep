import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { ZONES } from "../components/body-map-paths.ts";
import { MUSCLES } from "./training-model.ts";

describe("mapa corporal", () => {
  test("cada uno de los 15 grupos tiene exactamente una zona accesible, en su vista", () => {
    for (const muscle of MUSCLES) {
      const primary = (["front", "back"] as const).flatMap((view) =>
        ZONES[view].filter((zone) => zone.id === muscle.id && !zone.secondary).map(() => view),
      );
      assert.deepEqual(primary, [muscle.view], `${muscle.id}`);
    }
  });

  test("las zonas de apoyo siempre repiten un grupo de la otra vista", () => {
    for (const view of ["front", "back"] as const) {
      for (const zone of ZONES[view].filter((z) => z.secondary)) {
        const muscle = MUSCLES.find((m) => m.id === zone.id);
        assert.ok(muscle && muscle.view !== view, `${zone.id} en ${view}`);
      }
    }
  });

  test("los trazados están cerrados y caben en el lienzo", () => {
    for (const view of ["front", "back"] as const) {
      for (const zone of ZONES[view]) {
        assert.match(zone.d, /^M[\d. ]+[CLHVMZ\d. ]+Z$/, `${view}/${zone.id}`);
        const numbers = zone.d.match(/\d+(\.\d+)?/g)?.map(Number) ?? [];
        assert.equal(numbers.length % 2, 0, `${view}/${zone.id}: coordenadas impares`);
        for (let i = 0; i < numbers.length; i += 2) {
          const [x, y] = [numbers[i], numbers[i + 1]];
          assert.ok(x >= 24 && x <= 176 && y >= 4 && y <= 444, `${view}/${zone.id}: (${x}, ${y})`);
          // Una forma reflejada vive en la mitad izquierda: así las dos mitades no se pisan.
          if (zone.mirror) assert.ok(x <= 100, `${view}/${zone.id}: cruza el eje en x=${x}`);
        }
      }
    }
  });
});
