<template>
  <Select v-model="sort">
    <SelectTrigger
      class="ml-auto w-auto gap-2 font-normal"
      :aria-label="$t('locations.sort.label')"
      data-testid="location-sort"
    >
      <MdiSort class="size-4 shrink-0" />
      <SelectValue />
    </SelectTrigger>
    <SelectContent align="end">
      <SelectItem v-for="option in LOCATION_SORTS" :key="option" :value="option">
        {{ $t(`locations.sort.${option.replace("-", "_")}`) }}
      </SelectItem>
    </SelectContent>
  </Select>
</template>

<script setup lang="ts">
  import MdiSort from "~icons/mdi/sort";
  import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
  import { LOCATION_SORTS } from "~~/lib/places/sort";

  const sort = useLocationSort();
</script>
