import { describe, expect, test } from "vitest";
import { compareNames, sortLocations, type LocationSort } from "./sort";

const box = (name: string, createdAt = "2026-01-01T00:00:00Z") => ({ name, createdAt });
const names = (list: { name: string }[]) => list.map(l => l.name);

describe("sortLocations", () => {
  const boxes = [
    box("🎁 Box 10 / Geschenke", "2026-03-01T00:00:00Z"),
    box("🛢️Box 2 / Lacke", "2026-01-01T00:00:00Z"),
    box("❓ Kiste Sonstiges", "2026-02-01T00:00:00Z"),
    box("🧺 Box 1 / Haushalt", "2026-04-01T00:00:00Z"),
  ];

  test("by name: ignores the emoji in front and counts numbers by value", () => {
    const expected = ["🧺 Box 1 / Haushalt", "🛢️Box 2 / Lacke", "🎁 Box 10 / Geschenke", "❓ Kiste Sonstiges"];
    expect(names(sortLocations(boxes, "name-asc"))).toEqual(expected);
    expect(names(sortLocations(boxes, "name-desc"))).toEqual(expected.reverse());
  });

  test("by date, names decide between equal dates", () => {
    const list = [...boxes, box("Box 3", "2026-04-01T00:00:00Z")];
    expect(names(sortLocations(list, "newest")).slice(0, 2)).toEqual(["🧺 Box 1 / Haushalt", "Box 3"]);
    expect(names(sortLocations(list, "oldest"))[0]).toBe("🛢️Box 2 / Lacke");
  });

  test("leaves the given list alone and survives an unknown setting", () => {
    const before = names(boxes);
    expect(names(sortLocations(boxes, "gibberish" as LocationSort))[0]).toBe("🧺 Box 1 / Haushalt");
    expect(names(boxes)).toEqual(before);
  });
});

describe("compareNames", () => {
  test("names made of emoji only still have an order", () => {
    expect(compareNames("🎄", "🎄")).toBe(0);
    expect(compareNames("🎄", "🧩")).not.toBe(0);
  });
});
