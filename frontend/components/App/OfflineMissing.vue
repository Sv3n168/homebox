<template>
  <div
    class="mx-auto my-8 flex max-w-md flex-col items-center gap-3 rounded-lg border p-6 text-center"
    data-testid="offline-missing"
  >
    <MdiCloudOffOutline class="size-8 text-muted-foreground" />
    <p class="font-medium">{{ $t("offline.missing_title") }}</p>
    <p class="text-sm text-muted-foreground">
      <template v-if="offlineState.lastSnapshotAt">{{ $t("offline.missing_body") }}</template>
      <template v-else>{{ $t("offline.never_synced") }}</template>
    </p>
    <p v-if="offlineState.lastError" class="text-xs text-muted-foreground">
      {{ $t("offline.last_error", { error: offlineState.lastError.message }) }}
    </p>
    <div class="flex gap-2">
      <Button variant="outline" @click="goBack">{{ $t("offline.missing_back") }}</Button>
      <Button @click="retry">{{ $t("offline.missing_retry") }}</Button>
    </div>
  </div>
</template>

<script setup lang="ts">
  import MdiCloudOffOutline from "~icons/mdi/cloud-off-outline";
  import { Button } from "@/components/ui/button";
  import { offlineState } from "~~/lib/offline/state";
  import { offlineHooks } from "~~/lib/offline/adapter";

  const emit = defineEmits<{ retry: [] }>();
  const router = useRouter();

  // Ask the server first: while known offline a reload is answered from the device again.
  async function retry() {
    await offlineHooks.checkConnection();
    emit("retry");
  }

  function goBack() {
    if (window.history.length > 1) router.back();
    else navigateTo("/home");
  }
</script>
