// Order of the location cards. Box names often start with an emoji
// ("🔌 Box 21 / Elektronik") and a number, so names are compared from the
// first letter or digit on, and numbers by value: Box 2 comes before Box 10.

export const LOCATION_SORTS = ["name-asc", "name-desc", "newest", "oldest"] as const;
export type LocationSort = (typeof LOCATION_SORTS)[number];

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The name without the emoji and symbols in front; the name itself if nothing else is left. */
function sortName(name: string): string {
  return name.replace(/^[^\p{L}\p{N}]+/u, "") || name;
}

export function compareNames(a: string, b: string): number {
  return collator.compare(sortName(a), sortName(b));
}

export function sortLocations<T extends { name: string; createdAt: Date | string }>(
  locations: readonly T[],
  sort: LocationSort
): T[] {
  const byName = (a: T, b: T) => compareNames(a.name, b.name);
  const byDate = (a: T, b: T) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();

  return [...locations].sort((a, b) => {
    switch (sort) {
      case "name-desc":
        return byName(b, a);
      case "newest":
        return byDate(b, a) || byName(a, b);
      case "oldest":
        return byDate(a, b) || byName(a, b);
      default:
        return byName(a, b);
    }
  });
}
