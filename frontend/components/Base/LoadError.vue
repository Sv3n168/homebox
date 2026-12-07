<template>
  <!-- Fork: a failed load must not look like an empty list. -->
  <Card class="flex flex-col items-center gap-3 p-6 text-center" role="alert" data-testid="load-error">
    <MdiAlertCircleOutline class="size-10 text-destructive" />
    <p class="font-medium">{{ $t("global.load_failed") }}</p>
    <Button variant="outline" size="sm" @click="emit('retry')">{{ $t("global.retry") }}</Button>
  </Card>
</template>

<script setup lang="ts">
  import { Button } from "@/components/ui/button";
  import { Card } from "@/components/ui/card";
  import MdiAlertCircleOutline from "~icons/mdi/alert-circle-outline";

  const emit = defineEmits<{ retry: [] }>();
</script>
