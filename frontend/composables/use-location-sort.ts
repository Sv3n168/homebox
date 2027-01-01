import { LOCATION_SORTS, type LocationSort } from "~~/lib/places/sort";

/** Chosen order of the location cards, remembered per device and shared by all pages. */
export function useLocationSort() {
  const stored = useLocalStorage<string>("homebox/location/sort", "name-asc");
  return computed<LocationSort>({
    get: () => LOCATION_SORTS.find(s => s === stored.value) ?? "name-asc",
    set: value => {
      stored.value = value;
    },
  });
}
