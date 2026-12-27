<template>
  <div class="stream-safety-controls stream-obs-config">
    <div>
      <strong>OBS WebSocket</strong>
      <small
        >{{
          panel.streamSnapshot?.adapter?.passwordConfigured
            ? t("tools.stream.obsPasswordConfigured")
            : t("tools.stream.obsPasswordNotConfigured")
        }}
        路 {{ t("tools.stream.obsPasswordTemporary") }}</small
      >
    </div>
    <div class="stream-obs-fields">
      <el-input
        v-model="panel.obsEndpointDraft"
        size="small"
        placeholder="ws://127.0.0.1:4455"
        clearable
      />
      <el-input
        v-model="panel.obsPasswordDraft"
        size="small"
        type="password"
        show-password
        clearable
        :placeholder="t('tools.stream.obsPasswordPlaceholder')"
      />
      <el-checkbox v-model="panel.obsAllowRemote" size="small">{{
        t("tools.stream.panel.obsAllowRemote")
      }}</el-checkbox>
      <el-button
        size="small"
        plain
        :loading="panel.configuringObs"
        @click="panel.configureObs"
        >{{ t("tools.stream.obsSaveAndProbe") }}</el-button
      >
      <el-button
        v-if="panel.streamSnapshot?.adapter?.passwordConfigured"
        size="small"
        text
        type="danger"
        :loading="panel.configuringObs"
        @click="panel.clearObsPassword"
        >{{ t("tools.stream.obsClearPassword") }}</el-button
      >
    </div>
  </div>
  <div class="stream-safety-controls stream-profile-controls">
    <div>
      <strong>{{ t("tools.stream.obsProfileTitle") }}</strong>
      <small>{{
        panel.obsProfiles.length
          ? `${panel.obsCurrentProfile || t("tools.state.notSelected")} 路 ${t("tools.stream.obsProfileCount", { count: panel.obsProfiles.length })}`
          : t("tools.state.notLoaded")
      }}</small>
    </div>
    <div class="stream-profile-fields">
      <el-select
        v-model="panel.obsProfileDraft"
        size="small"
        filterable
        allow-create
        clearable
        :placeholder="t('tools.stream.obsProfileNamePlaceholder')"
      >
        <el-option
          v-for="profile in panel.obsProfiles"
          :key="profile.profileName"
          :label="profile.profileName"
          :value="profile.profileName"
        />
      </el-select>
      <el-button
        size="small"
        plain
        :loading="panel.loadingObsProfiles"
        @click="panel.loadObsProfiles"
        >{{ t("tools.stream.obsReadProfiles") }}</el-button
      >
      <el-button
        size="small"
        type="warning"
        plain
        :loading="panel.previewingStreamCapability === 'stream.profile_switch'"
        :disabled="
          !panel.obsProfileDraft.trim() ||
          Boolean(panel.previewingStreamCapability)
        "
        @click="panel.previewObsProfileSwitch"
        >{{ t("tools.stream.obsPreviewSwitch") }}</el-button
      >
    </div>
  </div>
</template>

<script setup lang="ts">
import { ElButton, ElCheckbox, ElInput, ElOption, ElSelect } from "element-plus";
import "element-plus/es/components/button/style/css";
import "element-plus/es/components/checkbox/style/css";
import "element-plus/es/components/input/style/css";
import "element-plus/es/components/option/style/css";
import "element-plus/es/components/select/style/css";
import { t } from "@/i18n";
import { toRef } from "vue";
import type { UnwrapNestedRefs } from "vue";
import type { useToolPanelStream } from "../composables/useToolPanelStream";
type Props = { panel: UnwrapNestedRefs<ReturnType<typeof useToolPanelStream>> };
const props = defineProps<Props>();
const panel = toRef(props, "panel");
</script>

<style scoped>
.stream-safety-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
}

.stream-safety-controls > div {
  display: grid;
  gap: 3px;
}

.stream-safety-controls small {
  color: var(--yui-muted);
  font-size: 11px;
}
.stream-obs-config {
  align-items: flex-start;
  flex-wrap: wrap;
}

.stream-obs-fields {
  display: grid;
  grid-template-columns: minmax(190px, 1fr) minmax(190px, 1fr) auto auto;
  align-items: center;
  flex: 1 1 520px;
  gap: 8px;
  min-width: 0;
}

.stream-profile-controls {
  align-items: flex-start;
  flex-wrap: wrap;
}

.stream-profile-fields {
  display: grid !important;
  grid-template-columns: minmax(180px, 1fr) auto auto;
  align-items: center;
  flex: 1 1 520px;
  gap: 8px;
  min-width: 0;
}

@media (max-width: 760px) {
  .stream-obs-fields,
  .stream-profile-fields {
    grid-template-columns: 1fr;
  }
}
</style>
