<template>
  <ToolStreamConnectionStatus :panel="panel" />
  <ToolStreamTwitchCredentials :panel="panel" />
  <ToolStreamObsConnectionControls :panel="panel" />
  <ToolStreamSafetyControls :panel="panel" />
</template>

<script setup lang="ts">
import type { UnwrapNestedRefs } from "vue";
import type { useToolPanelStream } from "../composables/useToolPanelStream";
import ToolStreamConnectionStatus from "./ToolStreamConnectionStatus.vue";
import ToolStreamTwitchCredentials from "./ToolStreamTwitchCredentials.vue";
import ToolStreamObsConnectionControls from "./ToolStreamObsConnectionControls.vue";
import ToolStreamSafetyControls from "./ToolStreamSafetyControls.vue";

defineProps<{
  panel: UnwrapNestedRefs<ReturnType<typeof useToolPanelStream>>;
}>();
</script>

<style scoped>
.stream-probe-note {
  margin-top: 10px;
  color: var(--yui-muted);
  font-size: 11px;
}
</style>
