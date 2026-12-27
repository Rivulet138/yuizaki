<template>
  <PanelShell :title="t('settings.title')" tone="admin">
    <AsyncState :loading="settingsRequest.loading && !settings" :empty="!settings && !settingsRequest.error" :empty-text="t('settings.empty')">
      <div class="settings-panel">
        <el-alert
          v-if="settingsRequest.error"
          :title="settingsRequest.error"
          type="error"
          show-icon
          :closable="false"
        />
        <el-alert
          v-if="(saveBusy || saveError || lastSavedAt) && !failedSavePatch"
          :title="saveStatusLabel"
          :description="saveStatusDetail"
          :type="saveStatusType"
          show-icon
          :closable="false"
        />
        <el-alert
          v-if="failedSavePatch"
          :title="t(settingsReadbackFailed ? 'settings.status.readbackFailed' : 'settings.status.saveFailed')"
          :description="t(settingsReadbackFailed ? 'settings.messages.readbackFailed' : 'settings.status.retrySaveDetail')"
          type="error"
          show-icon
          :closable="false"
        >
          <template #default>
            <el-button type="danger" plain size="small" :loading="saveBusy" @click="retryFailedSave">
              {{ t('settings.status.retrySave') }}
            </el-button>
          </template>
        </el-alert>

        <SettingsRuntimeFeedback
          :status="runtimeReload"
          :status-error="runtimeStatusRequest.error || ''"
          :retry-error="runtimeRetryRequest.error || ''"
          :loading="runtimeStatusRequest.loading || runtimeRetryRequest.loading || saveBusy"
          @refresh="refreshRuntimeApplication"
          @retry="retryRuntimeApplication"
        />

        <div class="settings-workspace">
          <nav
            class="settings-section-nav"
            role="tablist"
            :aria-label="t('settings.sectionNav')"
          >
            <section v-for="group in settingSectionGroups" :key="group.id" class="settings-section-group">
              <span class="settings-section-group-label">{{ group.label }}</span>
              <button
                v-for="item in group.items"
                :key="item.id"
                type="button"
                class="settings-section-button"
                role="tab"
                :class="{ active: activeSection === item.id }"
                :aria-selected="activeSection === item.id"
                :aria-controls="`pane-${item.id}`"
                :aria-current="activeSection === item.id ? 'page' : undefined"
                @click="activeSection = item.id"
              >
                {{ item.label }}
              </button>
            </section>
          </nav>

          <el-tabs v-model="activeSection" class="settings-content-tabs">
          <el-tab-pane :label="t('settings.tabs.access')" name="access" lazy>
            <SettingsAccessSection
              v-model:backend-token="backendTokenInput"
              :backend-token-configured="backendTokenConfigured"
              :backend-token-busy="backendTokenBusy"
              :backend-token-status-known="Boolean(backendTokenStatus)"
              :backend-token-source-label="backendTokenSourceLabel"
              :backend-token-preview="backendTokenPreview"
              :backend-token-requires-restart="backendTokenRequiresRestart"
              @save-backend-token="saveBackendToken"
              @reset-backend-token="resetBackendToken"
            />
          </el-tab-pane>

          <el-tab-pane :label="t('settings.tabs.llm')" name="llm" lazy>
            <el-card class="llm-settings-card" shadow="never">
              <template #header>
                <div class="card-header">
                  <div class="header-title">
                    <span>{{ t('settings.llm.service') }}</span>
                  </div>
                  <div class="llm-toolbar">
                    <div class="llm-status-strip">
                      <el-tag :type="hasLlmApiKey ? 'success' : 'info'">{{ llmApiKeyTagLabel }}</el-tag>
                      <el-tag :type="llmRuntimeTagType">{{ llmRuntimeLabel }}</el-tag>
                    </div>
                    <div class="llm-actions">
                      <div class="llm-action-group">
                        <el-button plain :loading="llmModelsRequest.loading" :disabled="!canRequestLlmModels" @click="discoverLlmModels({ forceAutoSelect: true, manual: true })">
                          <el-icon><Refresh /></el-icon>
                          {{ t('settings.llm.detectModels') }}
                        </el-button>
                        <el-button plain :loading="llmStatusRequest.loading" @click="refreshLlmStatus">
                          <el-icon><Refresh /></el-icon>
                          {{ t('settings.llm.refreshStatus') }}
                        </el-button>
                        <el-button type="primary" plain :loading="testLlmRequest.loading" :disabled="!hasLlmEndpoint" @click="handleTestLlm">
                          <el-icon><Connection /></el-icon>
                          {{ t('settings.llm.test') }}
                        </el-button>
                      </div>
                    </div>
                  </div>
                </div>
              </template>
              <el-form label-position="top" @submit.prevent>
                <div class="llm-workspace">
                  <aside class="llm-profile-rail">
                    <div class="profile-rail-head">
                      <strong>{{ t('settings.llm.profileTitle') }}</strong>
                    </div>
                    <el-select v-model="form.llm.profile_id" :aria-label="t('settings.llm.profileTitle')" @change="selectLlmProfile">
                      <el-option v-for="(profile, id) in llmProfiles" :key="id" :label="`${id} · ${profile.model || profile.provider}`" :value="id" />
                    </el-select>
                    <el-button plain @click="createLlmProfile">{{ t('workspaceDrawer.capabilities.modelProfile') }}</el-button>
                    <div class="provider-stack" role="radiogroup" :aria-label="t('settings.llm.providerPreset')">
                      <button
                        v-for="option in llmProviderOptionRows"
                        :key="option.value"
                        class="provider-option"
                        :class="{ 'is-active': option.value === llmProviderPreset }"
                        type="button"
                        role="radio"
                        :aria-checked="option.value === llmProviderPreset"
                        :aria-label="`${option.label}: ${option.status}`"
                        @click="applyLlmProviderPreset(option.value)"
                      >
                        <span class="provider-option-label">
                          <strong>{{ option.label }}</strong>
                          <small :class="`status-${option.statusClass}`">{{ option.status }}</small>
                        </span>
                      </button>
                    </div>
                    <el-button class="profile-reset-button" plain @click="resetCurrentLlmProfile">
                      <el-icon><Refresh /></el-icon>
                      {{ t('settings.llm.resetProfile') }}
                    </el-button>
                  </aside>

                  <div class="llm-main-form">
                    <div class="form-grid">
                      <el-form-item :label="t('workspaceDrawer.capabilities.profileModel')">
                        <el-select v-model="form.llm.fallback_profile_ids" multiple :multiple-limit="8" @change="saveLlmRouting">
                          <el-option v-for="(profile, id) in llmProfiles" :key="id" :label="`${id} · ${profile.model || profile.provider}`" :value="id" :disabled="id === form.llm.profile_id" />
                        </el-select>
                      </el-form-item>
                      <el-form-item :label="t('shell.retry')">
                        <el-input-number v-model="form.llm.request_max_retries" :min="0" :max="3" @change="saveLlmRouting" />
                      </el-form-item>
                    </div>
                    <div class="subsection-title">{{ t('settings.llm.sectionConnection') }}</div>
                    <div class="form-grid">
                      <el-form-item :label="t('settings.llm.baseUrl')">
                        <el-input v-model="form.llm.base_url" name="llm-base-url" @change="handleLlmEndpointChange('base_url', $event)" @keyup.enter="scheduleLlmModelDiscovery" />
                      </el-form-item>
                      <el-form-item v-if="llmProviderNeedsApiKey" :label="t('settings.llm.apiKeyLabel')">
                        <el-input
                          v-model="form.llm.api_key"
                          :disabled="isSensitiveDeleting('llm.api_key')"
                          type="password"
                          show-password
                          :placeholder="llmApiKeyPlaceholder"
                          @focus="handleLlmApiKeyFocus"
                          @change="handleLlmEndpointChange('api_key', $event)"
                          @keyup.enter="scheduleLlmModelDiscovery"
                        >
                          <template #append>
                            <el-button v-if="llmApiKeyStored" text type="danger" :loading="isSensitiveDeleting('llm.api_key')" :disabled="isSensitiveDeleting('llm.api_key')" @click="clearLlmApiKey">{{ t('settings.llm.apiKeyClear') }}</el-button>
                          </template>
                        </el-input>
                      </el-form-item>
                    </div>

                    <el-form-item :label="t('settings.llm.modelName')">
                      <el-select
                        v-model="form.llm.model"
                        class="full-width"
                        filterable
                        allow-create
                        default-first-option
                        :loading="llmModelsRequest.loading"
                        @change="handleLlmModelChange"
                      >
                        <el-option v-for="model in llmModelSelectOptions" :key="model" :label="model" :value="model" />
                      </el-select>
                      <p v-if="llmModelStatusLabel" class="field-hint" :class="{ error: llmModelsRequest.error }">{{ llmModelStatusLabel }}</p>
                    </el-form-item>

                    <SettingsLlmVisionSection
                      :api-key-stored="visionApiKeyStored"
                      :api-key-deleting="isSensitiveDeleting('llm.vision_api_key')"
                      @clear-api-key="clearVisionApiKey"
                      :model-value="llmVisionSettings"
                      :provider-options="llmProviderOptions"
                      @update="applyLlmVisionPatch"
                    />

                    <SettingsLlmGenerationSection
                      :model-value="form.llm"
                      :generation-capabilities="llmGenerationCapabilities"
                      @update-parameter="updateLlmParameter"
                      @update-limit="updateLlmLimit"
                      @save-field="saveLlmField"
                      @apply-recommended="applyRecommendedLlmSettings"
                    />
                  </div>
                </div>
              </el-form>
            </el-card>
          </el-tab-pane>

          <el-tab-pane :label="t('settings.tabs.tts')" name="voice" lazy>
            <el-card shadow="never">
              <template #header>
                <div class="card-header">
                  <div class="header-title">
                    <span>{{ t('settings.tts.service') }}</span>
                  </div>
                  <div class="tts-toolbar">
                    <div class="tts-status-strip">
                      <el-tag :type="ttsRuntimeTagType">{{ ttsRuntimeLabel }}</el-tag>
                      <el-tag :type="hasTtsVoice ? 'success' : 'warning'">{{ hasTtsVoice ? t('common.ready') : t('settings.tts.incomplete') }}</el-tag>
                      <el-tag v-if="ttsRuntimeError" type="danger">{{ t('settings.tts.status.error') }}</el-tag>
                    </div>
                    <div class="button-row">
                      <el-button plain :loading="ttsStatusRequest.loading" @click="refreshTtsStatus">
                        <el-icon><Refresh /></el-icon>
                        {{ t('settings.tts.refreshStatus') }}
                      </el-button>
                      <el-button plain :loading="genieCharactersRequest.loading" @click="loadGenieCharacters">
                        <el-icon><Connection /></el-icon>
                        {{ t('settings.tts.detectCharacters') }}
                      </el-button>
                      <el-button plain :loading="warmupTtsRequest.loading" :disabled="!hasTtsVoice" @click="handleWarmupTts">
                        <el-icon><Refresh /></el-icon>
                        {{ t('settings.tts.warmup') }}
                      </el-button>
                      <el-button plain :loading="localDiscoveryRequest.loading" @click="applyLocalTtsDiscovery">
                        <el-icon><Connection /></el-icon>
                        {{ t('settings.discovery.detectLocal') }}
                      </el-button>
                      <el-button plain @click="resetCurrentTtsProfile">
                        <el-icon><Refresh /></el-icon>
                        {{ t('settings.tts.resetProfile') }}
                      </el-button>
                      <el-button type="primary" plain :loading="testTtsRequest.loading" @click="handleTestTts">
                        <el-icon><Connection /></el-icon>
                        {{ t('settings.tts.test') }}
                      </el-button>
                    </div>
                  </div>
                </div>
              </template>
              <el-form label-position="top" @submit.prevent>
                <div class="voice-main-form single">
                  <SettingsTtsRuntimeDetails :metric-items="ttsRuntimeMetricItems" :show-details="Boolean(ttsStatus || ttsStatusRequest.loading || ttsRuntimeError)" :runtime-error="ttsRuntimeError" />

                  <SettingsTtsForm
                    :model-value="form.tts"
                    :api-key-stored="ttsApiKeyStored"
                    :api-key-deleting="isSensitiveDeleting('tts.api_key')"
                    :characters="genieCharacters"
                    :selected-character="selectedGenieCharacter"
                    :character-option-label="genieCharacterOptionLabel"
                    @update-field="saveTtsField"
                    @flush-save="flushTtsSave"
                    @clear-api-key="clearTtsApiKey"
                    @select-genie-character="selectGenieCharacter"
                  />
                </div>
              </el-form>
            </el-card>
          </el-tab-pane>

          <el-tab-pane :label="t('settings.tabs.asr')" name="asr" lazy>
            <SettingsAsrSection
              :model-value="form.asr"
              :api-key-stored="asrApiKeyStored"
              :api-key-deleting="isSensitiveDeleting('asr.api_key')"
              :discovery-loading="localDiscoveryRequest.loading"
              :discovery-error="localDiscoveryRequest.error"
              @discover-local="applyLocalAsrDiscovery"
              @update-field="saveAsrField"
              @clear-api-key="clearAsrApiKey"
            />
          </el-tab-pane>

          <el-tab-pane :label="t('settings.tabs.memory')" name="memory" lazy>
            <SettingsMemorySection
              :model-value="form.memory"
              :api-key-stored="memoryApiKeyStored"
              :api-key-deleting="isSensitiveDeleting('memory.qdrant_api_key')"
              :discovery-loading="localDiscoveryRequest.loading"
              :index-status="memoryIndexStatus"
              :index-status-loading="memoryIndexStatusLoading"
              :index-status-error="memoryIndexStatusError"
              @refresh-status="refreshMemoryIndexStatus"
              :rebuild-loading="memoryIndexWorking"
              :rebuild-job="memoryRebuildJob"
              :rebuild-error="memoryRebuildError"
              :rebuild-refreshing="memoryRebuildRefreshing"
              :rebuild-cancelling="memoryRebuildCancelling"
              @refresh-rebuild="refreshMemoryRebuild"
              @cancel-rebuild="cancelMemoryRebuild"
              :default-embedding-model="DEFAULT_EMBEDDING_MODEL"
              :default-qdrant-docker-image="DEFAULT_QDRANT_DOCKER_IMAGE"
              @change-backend="handleMemoryBackendChange"
              @update-field="saveMemoryField"
              @clear-api-key="clearMemoryApiKey"
              @discover-local="applyLocalMemoryDiscovery"
              @rebuild="handleRebuildMemoryIndex"
            />
          </el-tab-pane>

          <el-tab-pane :label="t('settings.tabs.summary')" name="summary" lazy>
            <SettingsSummarySection :model-value="form.summary" @update-field="saveSummaryField" />
          </el-tab-pane>

          <el-tab-pane :label="t('settings.tabs.svc')" name="svc" lazy>
            <SettingsSvcSection
              :model-value="form.svc"
              :discovery-loading="localDiscoveryRequest.loading"
              :discovery-error="localDiscoveryRequest.error"
              :test-loading="testSvcRequest.loading"
              :before-action="flushPendingSave"
              :test-result="svcTestResult"
              @discover-local="applyLocalSvcDiscovery"
              @open-service="openServiceSettings"
              @test-service="handleTestSvc"
              @reset="resetSvcSettings"
              @update-field="saveSvcField"
            />
          </el-tab-pane>

          <el-tab-pane :label="t('settings.tabs.resources')" name="resources" lazy>
            <SettingsResourcesSection
              :resource-message="resourceMessage"
              :resource-message-type="resourceMessageType"
              :resource-loading="resourceLoading"
              :storage-loading="storageLoading"
              :cancellable-resource-ids="cancellableResourceIds"
              :resource-cancel-loading="resourceCancelLoading"
              :active-download-progress="activeDownloadProgress"
              :resource-view="resourceView"
              :selected-resource-ids="selectedResourceIds"
              :resource-download-options="resourceDownloadOptions"
              :storage-status="storageStatus"
              :resource-action-key="resourceActionKey"
              :storage-action-key="storageActionKey"
              @refresh="refreshResourcePanel"
              @cancel-downloads="cancelActiveResourceDownloads"
              @update:selected-resource-ids="selectedResourceIds = $event"
              @download-selected="downloadSelectedResources"
              @prepare-resource="prepareResource"
              @import-soulx-reference="importSoulxReference"
              @remove-resource="removeModelResource"
              @cleanup-storage="cleanupStorage"
              @cleanup-all="cleanupAllStorage"
            />
          </el-tab-pane>
          <el-tab-pane :label="t('settings.tabs.system')" name="system" lazy>
            <SettingsInterfaceSection
              :model-value="form.system"
              :theme-options="themeOptions"
              :language-options="languageOptions"
              @change-theme="handleSystemThemeChange"
              @change-language="handleSystemLanguageChange"
            />

            <SettingsDesktopInputSection
              :state="inputBindingState"
              @reset="resetDesktopInputBindings"
              @set-browser-shortcuts-enabled="setBrowserShortcutsEnabled"
              @set-push-to-talk-enabled="setPushToTalkEnabled"
              @set-push-to-talk-mouse-button="setPushToTalkMouseButton"
              @capture-keyboard="captureKeyboardBinding"
              @clear-keyboard="clearKeyboardBinding"
              @set-keyboard="setKeyboardBinding"
              @retry="retryDesktopInputBindings"
            />

            <SettingsAdminSection
              :admin-collapse-names="adminCollapseNames"
              :settings-metadata="settingsMetadata"
              :settings-history="settingsHistory"
              :rollback-steps="rollbackSteps"
              :delete-key="deleteKey"
              :lookup-key="lookupKey"
              :lookup-result="lookupResult"
              :set-key="setKey"
              :set-value-json="setValueJson"
              :set-value-mode="setValueMode"
              :key-operation="keyOperation"
              :key-error="keyError"
              @update:adminCollapseNames="adminCollapseNames = $event"
              @update:rollbackSteps="rollbackSteps = $event"
              @update:deleteKey="deleteKey = $event"
              @update:lookupKey="lookupKey = $event"
              @update:setKey="setKey = $event"
              @update:setValueJson="setValueJson = $event"
              @update:setValueMode="setValueMode = $event"
              @load="loadSettingsAdmin"
              @clearHistory="clearSettingsHistory"
              @rollback="rollbackSettings"
              @read="readSettingKey"
              @write="writeSettingKey"
              @reset="resetSettingKey"
            />
          </el-tab-pane>
          <el-tab-pane :label="t('settings.tabs.runtimeGuide')" name="runtime-guide" lazy>
            <section class="runtime-guide-section" aria-labelledby="runtime-guide-title">
              <h2 id="runtime-guide-title">{{ t('settings.runtimeGuide.title') }}</h2>
              <el-button type="primary" plain @click="openOnboarding">
                {{ t('settings.runtimeGuide.open') }}
              </el-button>
            </section>
          </el-tab-pane>
          </el-tabs>
        </div>
      </div>
    </AsyncState>
  </PanelShell>
</template>

<script setup lang="ts">
import { ElIcon } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/icon/style/css'
import { ElButton } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import { ElInput } from 'element-plus'
import 'element-plus/es/components/input/style/css'
import { ElTag } from 'element-plus'
import { ElCard } from 'element-plus'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/tag/style/css'
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElForm, ElFormItem, ElMessage, ElMessageBox, ElOption, ElSelect, ElTabPane, ElTabs } from 'element-plus'
import 'element-plus/es/components/table/style/css'
import 'element-plus/es/components/table-column/style/css'
import 'element-plus/es/components/collapse/style/css'
import 'element-plus/es/components/collapse-item/style/css'
import 'element-plus/es/components/tabs/style/css'
import 'element-plus/es/components/form/style/css'
import 'element-plus/es/components/form-item/style/css'
import 'element-plus/es/components/tab-pane/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/option/style/css'
import { Connection, Refresh } from '@element-plus/icons-vue'
import { currentLocale, localeLabel, normalizeLocale, setLocale, supportedLocales, t } from '@/i18n'
import PanelShell from '@/shared/components/panel/PanelShell.vue'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { useDomainRequest } from '@/shared/composables/useDomainRequest'
import { useSettingsStore } from '@/state/settingsStore'
import { DEFAULT_QDRANT_DOCKER_IMAGE } from '@/../shared/runtime-defaults'
import { useSettingsInputBindings } from '../composables/useSettingsInputBindings'
import { createSettingsForm, DEFAULT_EMBEDDING_MODEL, useSettingsForm } from '../composables/useSettingsForm'
import { settingsClient, type GenieCharacterResource, type GenieCharacterResourcesResponse, type TtsRuntimeStatusResponse, type SettingsMutationResponse } from '@/api/clients/settings-client'
import { settingValueAt, snapshotSettingsDraft } from '../settingsDraft'
import { memoryClient, type MemoryIndexRebuildJob, type MemoryIndexStatus } from '@/api/clients/memory-client'
import { useSettingsLlmConfiguration } from '../composables/useSettingsLlmConfiguration'
import { useSettingsTtsConfiguration } from '../composables/useSettingsTtsConfiguration'
import { useSettingsSave } from '../composables/useSettingsSave'
import { useSettingsBackendToken } from '../composables/useSettingsBackendToken'
import { useSettingsDomain } from '../composables/useSettingsDomain'
import { createSectionRefreshCoordinator } from '../composables/sectionRefreshCoordinator'
import { useSettingsResources } from '../composables/useSettingsResources'
import { useMemoryIndexRebuild } from '../composables/useMemoryIndexRebuild'
import { useSettingsKeyOperations } from '../composables/useSettingsKeyOperations'
import { useSettingsLlmModelDiscovery } from '../composables/useSettingsLlmModelDiscovery'
import { useSettingsLocalRuntime } from '../composables/useSettingsLocalRuntime'
import { useSettingsRuntimeStatus } from '../composables/useSettingsRuntimeStatus'
import { settingsSaveState as saveQueue, acknowledgeSettingsFailures } from '../settingsSaveState'
import SettingsRuntimeFeedback from '../components/SettingsRuntimeFeedback.vue'
import SettingsAdminSection from '../components/SettingsAdminSection.vue'
import { openOnboarding } from '@/domains/onboarding/onboardingEvents'
import SettingsAsrSection, { type AsrSettings } from '../components/SettingsAsrSection.vue'
import SettingsTtsForm from '../components/SettingsTtsForm.vue'
import SettingsTtsRuntimeDetails from '../components/SettingsTtsRuntimeDetails.vue'
import SettingsAccessSection from '../components/SettingsAccessSection.vue'
import SettingsLlmVisionSection from '../components/SettingsLlmVisionSection.vue'
import SettingsLlmGenerationSection from '../components/SettingsLlmGenerationSection.vue'
import SettingsMemorySection, { type MemorySettings } from '../components/SettingsMemorySection.vue'
import SettingsSummarySection, { type SummarySettings } from '../components/SettingsSummarySection.vue'
import SettingsSvcSection, { type SvcSettings } from '../components/SettingsSvcSection.vue'
import SettingsDesktopInputSection from '../components/SettingsDesktopInputSection.vue'
import SettingsInterfaceSection from '../components/SettingsInterfaceSection.vue'
import SettingsResourcesSection from '../components/SettingsResourcesSection.vue'
import { normalizeOpenAiBaseUrl } from '../llmDiscovery'
import type { LlmProviderPreset } from '../llmProviders'
import { defaultLlmProfile, llmProfileNeedsApiKey, sanitizeLlmProfile, type LlmProfile } from '../llmProfile'
import { isPlainRecord } from '../resourceStatus'
import { describeFailure } from '@/shared/errors/describe-error'
import { createSettingsAdminActions } from '../settings-admin-operations'
import { buildTtsRuntimeMetricItems } from '../ttsRuntimePresentation'

type SettingSectionId = 'access' | 'llm' | 'voice' | 'asr' | 'memory' | 'summary' | 'svc' | 'resources' | 'system' | 'runtime-guide'
type SettingsPatch = Record<string, unknown>
type AlertType = 'success' | 'warning' | 'info' | 'error'
type LlmProfiles = Record<string, LlmProfile>
type LlmVisionPatch = Partial<{
  enabled: boolean
  provider: LlmProviderPreset
  baseUrl: string
  apiKey: string
  model: string
  timeout: number
  detail: 'low' | 'high' | 'auto' | 'original'
}>
type ProviderStatusClass = 'ready' | 'warning' | 'muted'
type TagType = 'success' | 'warning' | 'info' | 'danger'

const {
  settings,
  settingsRequest,
  settingsReadbackFailed: localSettingsReadbackFailed,
  runtimeReload,
  runtimeStatusRequest,
  runtimeRetryRequest,
  retryRuntime,
  acceptRuntimeStatus,
  loadRuntimeStatus,
  updateRequest,
  llmModels,
  llmModelsRequest,
  llmStatus,
  llmStatusRequest,
  ttsStatus,
  ttsStatusRequest,
  testLlmRequest,
  testTtsRequest,
  testSvcRequest,
  loadSettings,
  patchSettings,
  loadLlmModels,
  loadLlmStatus,
  loadTtsStatus,
  testLlm,
  testTts,
  testSvc,
  warmupTtsRequest,
  warmupTts,
} = useSettingsDomain()

const genieCharacters = ref<GenieCharacterResource[]>([])
const genieCharactersRequest = useDomainRequest<GenieCharacterResourcesResponse>()

const settingsStore = useSettingsStore()
const route = useRoute()
const {
  inputBindingsStore,
  inputBindingState,
  setPushToTalkEnabled,
  setBrowserShortcutsEnabled,
  setPushToTalkMouseButton,
  captureKeyboardBinding,
  clearKeyboardBinding,
  setKeyboardBinding,
  retryDesktopInputBindings,
  resetDesktopInputBindings,
} = useSettingsInputBindings()

const form = createSettingsForm()

const settingSectionGroups = computed(() => [
  {
    id: 'connection',
    label: t('settings.groups.connection'),
    items: [
      { id: 'access' as const, label: t('settings.tabs.access') },
      { id: 'llm' as const, label: t('settings.tabs.llm') },
    ],
  },
  {
    id: 'voice',
    label: t('settings.groups.voice'),
    items: [
      { id: 'voice' as const, label: t('settings.tabs.tts') },
      { id: 'asr' as const, label: t('settings.tabs.asr') },
      { id: 'svc' as const, label: t('settings.tabs.svc') },
    ],
  },
  {
    id: 'memory',
    label: t('settings.groups.memory'),
    items: [
      { id: 'memory' as const, label: t('settings.tabs.memory') },
      { id: 'summary' as const, label: t('settings.tabs.summary') },
    ],
  },
  {
    id: 'application',
    label: t('settings.groups.application'),
    items: [
      { id: 'resources' as const, label: t('settings.tabs.resources') },
      { id: 'system' as const, label: t('settings.tabs.system') },
      { id: 'runtime-guide' as const, label: t('settings.tabs.runtimeGuide') },
    ],
  },
])
const activeSection = ref<SettingSectionId>('llm')
const settingSectionIds: SettingSectionId[] = ['access', 'llm', 'voice', 'asr', 'memory', 'summary', 'svc', 'resources', 'system', 'runtime-guide']
const syncSectionFromRoute = () => {
  const requested = Array.isArray(route.query.section) ? route.query.section[0] : route.query.section
  if (typeof requested === 'string' && settingSectionIds.includes(requested as SettingSectionId)) {
    activeSection.value = requested as SettingSectionId
  }
}
const adminCollapseNames = ref<string[]>([])
const lastSavedAt = ref('')
const lastApplied = ref<string[]>([])
const lastRuntimePending = ref<string[]>([])
let unmounted = false
const settingsMetadata = ref<Record<string, unknown> | null>(null)
const settingsHistory = ref<Record<string, unknown>[]>([])
const memoryRebuildRequest = useDomainRequest<Awaited<ReturnType<typeof memoryClient.rebuildIndex>>>()
const memoryIndexStatus = ref<MemoryIndexStatus | null>(null)
const memoryIndexStatusLoading = ref(false)
const memoryIndexStatusError = ref('')
const memoryRebuildJob = ref<MemoryIndexRebuildJob | null>(null)
const memoryRebuildError = ref('')
const memoryRebuildStarting = ref(false)
const memoryRebuildCancelling = ref(false)
const memoryRebuildRefreshing = ref(false)
const rollbackSteps = ref(1)
const deleteKey = ref('')
const lookupKey = ref('')
const lookupResult = ref('')
const setKey = ref('')
const setValueJson = ref('')
const setValueMode = ref<'json' | 'string'>('json')
const keyOperation = ref<'read' | 'write' | 'reset' | 'rollback' | ''>('')
const keyError = ref('')
const {
  backendTokenInput,
  backendTokenStatus,
  backendTokenConfigured,
  backendTokenRequiresRestart,
  backendTokenBusy,
  backendTokenPreview,
  backendTokenSourceLabel,
  refreshBackendTokenStatus,
  saveBackendToken,
  resetBackendToken
} = useSettingsBackendToken()

const svcTestResult = ref<{ ok: boolean; message?: string } | null>(null)
const llmProviderPreset = ref<LlmProviderPreset>('custom')
const llmProfiles = reactive<LlmProfiles>({})
const llmApiKeyStored = ref(false)
const visionApiKeyStored = ref(false)
const ttsApiKeyStored = ref(false)
const asrApiKeyStored = ref(false)
const memoryApiKeyStored = ref(false)
const {
  resourceStatus,
  resourceLoading,
  resourceActionKey,
  resourceMessage,
  resourceMessageType,
  selectedResourceIds,
  activeResourceIds,
  resourceCancelLoading,
  cancellingResourceIds,
  storageStatus,
  storageLoading,
  storageActionKey,
  resourceView,
  cancellableResourceIds,
  activeDownloadProgress,
  pollResourceStatus,
  stopResourceProgressPolling,
  resourceDownloadOptions,
  settleResourceCancellation,
  runResourceCommand,
  cancelActiveResourceDownloads,
  prepareResource,
  importSoulxReference,
  removeModelResource,
  prepareResourcesForSettingsPatch,
  downloadSelectedResources,
  refreshResourcePanel,
  cleanupStorage,
  cleanupAllStorage,
} = useSettingsResources({
  isUnmounted: () => unmounted,
  isResourceSectionVisible: () => isSectionVisible('resources'),
  getTtsProvider: () => form.tts.provider,
})
void pollResourceStatus
void runResourceCommand
void settleResourceCancellation
void resourceStatus
void activeResourceIds
void cancellingResourceIds

const {
  saveOwner,
  pendingSavePatch,
  failedSavePatch,
  settingsReadbackFailed,
  deletingSensitiveKeys,
  saveInFlight,
  saveError,
  saveSending,
  saveBusy,
  captureFormDraft,
  hydratePreservingDraft,
  debouncedSave,
  retryFailedSave,
  flushPendingSave,
  beginSettingsMutation,
  finishSettingsMutation,
  notifySaveIdle,
  waitForSaveIdle,
  finishSubmission
} = useSettingsSave({
  form, llmProfiles, llmProviderPreset, settings, patchSettings, updateRequest,
  localSettingsReadbackFailed,
  isUnmounted: () => unmounted,
  hydrateForm: (source) => hydrateForm(source),
  stripDeletingSensitiveKeys: (patch) => stripDeletingSensitiveKeys(patch),
  recordSettingsSaved: (result) => recordSettingsSaved(result),
  prepareResourcesForSettingsPatch: (patch) => prepareResourcesForSettingsPatch(patch),
  clearDeletedCredentialDraft: (key) => clearDeletedCredentialDraft(key),
})

const {
  llmModelStatus,
  llmModelAutoSelected,
  suppressModelDiscovery,
  invalidateLlmModelDiscovery,
  discoverLlmModels,
  scheduleLlmModelDiscovery,
  scheduleLlmApiKeyDiscovery,
  stopLlmModelDiscoveryTimer,
} = useSettingsLlmModelDiscovery({
  form,
  llmProviderPreset,
  llmProviderNeedsApiKey: computed(() => llmProviderNeedsApiKey.value),
  llmApiKeyStored,
  llmModels,
  llmModelsRequest,
  loadLlmModels,
  flushPendingSave: () => flushPendingSave(),
  isUnmounted: () => unmounted,
  isSectionVisible: () => isSectionVisible('llm'),
  saveLlmField: (field, value) => saveLlmField(field, value),
  translate: t,
})

const {
  llmGenerationCapabilities,
  updateLlmParameter,
  updateLlmLimit,
  llmProviderOptions,
  llmProviderNeedsApiKey,
  llmApiKeyTagLabel,
  llmApiKeyPlaceholder,
  applyLlmProfileToForm,
  saveActiveLlmPatch,
  saveLlmRouting,
  selectLlmProfile,
  createLlmProfile,
  applyRecommendedLlmSettings,
  saveLlmField,
  handleLlmApiKeyFocus,
  applyLlmProviderPreset,
  resetCurrentLlmProfile,
  handleLlmEndpointChange,
  snapshotLlmProfile
} = useSettingsLlmConfiguration({
  form, llmProviderPreset, llmProfiles, llmApiKeyStored, llmModels,
  llmModelStatus, llmModelAutoSelected, scheduleLlmModelDiscovery,
  scheduleLlmApiKeyDiscovery, debouncedSave,
})

const {
  applyTtsProfileToForm,
  saveActiveTtsPatch,
  selectedGenieCharacter,
  genieCharacterOptionLabel,
  selectGenieCharacter,
  flushTtsSave,
  saveTtsField,
  hasTtsVoice,
  resetCurrentTtsProfile,
} = useSettingsTtsConfiguration({ form, genieCharacters, debouncedSave, flushPendingSave })

const { hydrateForm } = useSettingsForm({
  form,
  settings,
  llmProfiles,
  llmProviderPreset,
  visionApiKeyStored,
  ttsApiKeyStored,
  asrApiKeyStored,
  memoryApiKeyStored,
  llmModelAutoSelected,
  suppressModelDiscovery,
  applyLlmProfileToForm,
  saveActiveLlmPatch,
  applyTtsProfileToForm,
})

const clearLlmApiKey = async () => {
  const key = 'llm.api_key'
  if (deletingSensitiveKeys.value.has(key)) return
  setSensitiveDeleting(key, true)
  pendingSavePatch.value = stripPatchPath(pendingSavePatch.value, key)
  failedSavePatch.value = stripPatchPath(failedSavePatch.value, key)
  let acquired = false
  try {
    acquired = await beginSettingsMutation()
    if (!acquired) return
    await settingsClient.deleteSetting(`llm.profiles.${form.llm.profile_id}.api_key`)
    await settingsClient.deleteSetting(key)
    publishCredentialDeletion(key)
    form.llm.api_key = ''
    llmApiKeyStored.value = false
    if (llmProfiles[form.llm.profile_id]) llmProfiles[form.llm.profile_id].api_key = ''
    clearSettingValue(settingsStore.state, key)
    clearSettingValue(settings.value, key)
    pendingSavePatch.value = stripPatchPath(pendingSavePatch.value, key)
    failedSavePatch.value = stripPatchPath(failedSavePatch.value, key)
    // The DELETE endpoint removes the vault value, but the backend settings
    // document may still contain legacy nested profile keys. Persist the
    // scrubbed profile payload immediately so a later reload cannot restore it.
    finishSettingsMutation()
    acquired = false
    debouncedSave({
      llm: {
        api_key: '',
        profiles: { [form.llm.profile_id]: { api_key: '' } },
      },
    })
    if (!(await flushPendingSave())) {
      throw new Error(t('settings.messages.saveFailed'))
    }
    ElMessage.success(t('settings.llm.apiKeyCleared'))
  } catch (error) {
    ElMessage.error(describeFailure(error, t('common.error.unknown')))
  } finally {
    if (acquired) finishSettingsMutation()
    setSensitiveDeleting(key, false)
  }
}

const loadGenieCharacters = async () => {
  const result = await genieCharactersRequest.execute(() => settingsClient.ttsCharacters())
  if (result) genieCharacters.value = result.characters
}

const readLlmProfileForStatus = (provider: LlmProviderPreset): LlmProfile => {
  if (provider === llmProviderPreset.value) {
    return snapshotLlmProfile()
  }
  return sanitizeLlmProfile(provider, llmProfiles[provider] || defaultLlmProfile(provider))
}

const getLlmProviderStatus = (provider: LlmProviderPreset): { status: string; statusClass: ProviderStatusClass } => {
  const profile = readLlmProfileForStatus(provider)
  if (!profile.base_url.trim()) {
    return { status: t('settings.providerStatus.missing'), statusClass: 'muted' }
  }
  const hasStoredKey = provider === llmProviderPreset.value && llmApiKeyStored.value
  if (llmProfileNeedsApiKey(profile) && !profile.api_key.trim() && !hasStoredKey) {
    return { status: t('settings.providerStatus.missingKey'), statusClass: 'warning' }
  }
  if (!profile.model.trim()) {
    return { status: t('settings.providerStatus.modelMissing'), statusClass: 'warning' }
  }
  return { status: t('settings.providerStatus.ready'), statusClass: 'ready' }
}

const llmProviderOptionRows = computed(() => llmProviderOptions.value.map((option) => ({
  ...option,
  ...getLlmProviderStatus(option.value),
})))

const hasLlmEndpoint = computed(() => Boolean(form.llm.base_url.trim() && form.llm.model.trim()))
const hasLlmApiKey = computed(() => !llmProviderNeedsApiKey.value || Boolean(form.llm.api_key.trim()) || llmApiKeyStored.value)
const canRequestLlmModels = computed(() => Boolean(normalizeOpenAiBaseUrl(form.llm.base_url) && hasLlmApiKey.value))
const llmModelSelectOptions = computed(() => {
  const current = form.llm.model.trim()
  const options = [...llmModels.value]
  if (current && !options.includes(current)) {
    options.unshift(current)
  }
  return options
})

const llmRuntimeLabel = computed(() => {
  if (serviceApplicationHint('llm')) return serviceApplicationHint('llm')
  if (llmStatusRequest.loading) return t('settings.llm.runtime.reading')
  if (llmStatusRequest.error) return t('settings.llm.runtime.failed')
  const snapshot = llmStatus.value
  if (!snapshot) return t('settings.llm.runtime.unread')
  if (snapshot.preconnect_running) return t('settings.llm.runtime.checking')
  if (snapshot.available && snapshot.last_preconnect_ok !== false) return t('settings.llm.runtime.ready')
  return t('settings.llm.runtime.offline')
})

const llmRuntimeTagType = computed<TagType>(() => {
  const applicationTag = serviceApplicationTag('llm')
  if (applicationTag) return applicationTag
  if (llmStatusRequest.error || (llmStatus.value && !llmStatus.value.available)) return 'danger'
  if (llmStatusRequest.loading || llmStatus.value?.preconnect_running) return 'warning'
  if (llmStatus.value?.available && llmStatus.value.last_preconnect_ok !== false) return 'success'
  return 'info'
})

const llmModelStatusLabel = computed(() => {
  if (llmModelsRequest.loading) return t('settings.llm.modelsReading')
  if (llmModelsRequest.error) return llmModelsRequest.error
  return llmModelStatus.value
})

const saveStatusType = computed<AlertType>(() => {
  if (saveBusy.value) return 'warning'
  if (failedSavePatch.value) return 'error'
  if (saveError.value) return 'error'
  if (runtimeFailedSections.value.length || runtimeStatusRequest.error) return 'error'
  if (lastRuntimePending.value.length) return 'warning'
  if (lastSavedAt.value) return 'success'
  return 'info'
})

const saveStatusLabel = computed(() => {
  if (saveSending.value) return t('settings.status.saving')
  if (pendingSavePatch.value) return t('settings.status.pending')
  if (settingsReadbackFailed.value) return t('settings.status.readbackFailed')
  if (failedSavePatch.value) return t('settings.status.saveFailed')
  if (saveError.value) return t('settings.status.saveFailed')
  if (lastSavedAt.value) return t('settings.status.saved')
  return ''
})

const saveStatusDetail = computed(() => {
  if (saveSending.value) return t(pendingSavePatch.value ? 'settings.status.savingQueued' : 'settings.status.savingShort')
  if (pendingSavePatch.value) return t('settings.status.pendingDetail')
  if (settingsReadbackFailed.value) return t('settings.messages.readbackFailed')
  if (failedSavePatch.value) return t('settings.status.retrySaveDetail')
  if (saveError.value) return saveError.value
  if (runtimeStatusRequest.error) return t('settings.status.runtimeUnknown')
  if (runtimeFailedSections.value.length) return t('settings.status.runtimeFailed', { items: runtimeFailedSections.value.join(' / ') })
  if (lastRuntimePending.value.length) return t('settings.status.runtimePending', { items: lastRuntimePending.value.join(' / ') })
  if (lastApplied.value.length) return t('settings.status.serviceApplied', { items: lastApplied.value.join(' / ') })
  if (lastSavedAt.value) return t('settings.status.recent', { time: lastSavedAt.value })
  return ''
})

const recordSettingsSaved = (result: Pick<SettingsMutationResponse, 'runtime_applied' | 'runtime_changed' | 'runtime_reload'>) => {
  const applied = result.runtime_applied || []
  lastSavedAt.value = new Date().toLocaleTimeString(undefined, { hour12: false })
  if (result.runtime_reload) {
    acceptRuntimeStatus(result.runtime_reload)
    syncRuntimeReloadDisplay()
  } else {
    // Older backends acknowledge config only; service application is unknown.
    lastApplied.value = []
    lastRuntimePending.value = result.runtime_changed || []
  }
  scheduleRuntimeStatusPoll()
  if (!result.runtime_reload && applied.includes('tts') && isSectionVisible('voice')) void loadTtsStatus()
}

const applyLlmVisionPatch = (patch: LlmVisionPatch) => {
  const settingsPatch: Record<string, unknown> = {}
  if (patch.enabled !== undefined) {
    form.llm.vision_enabled = patch.enabled
    settingsPatch.vision_enabled = patch.enabled
  }
  if (patch.provider !== undefined) {
    form.llm.vision_provider = patch.provider
    settingsPatch.vision_provider = patch.provider
  }
  if (patch.baseUrl !== undefined) {
    form.llm.vision_base_url = patch.baseUrl
    settingsPatch.vision_base_url = patch.baseUrl
  }
  if (patch.apiKey !== undefined) {
    form.llm.vision_api_key = patch.apiKey
    settingsPatch.vision_api_key = patch.apiKey
  }
  if (patch.model !== undefined) {
    form.llm.vision_model = patch.model
    settingsPatch.vision_model = patch.model
  }
  if (patch.timeout !== undefined) {
    form.llm.vision_timeout = patch.timeout
    settingsPatch.vision_timeout = patch.timeout
  }
  if (patch.detail !== undefined) {
    form.llm.vision_detail = patch.detail
    settingsPatch.vision_detail = patch.detail
  }
  if (Object.keys(settingsPatch).length) debouncedSave({ llm: settingsPatch })
}

const setMemoryBackend = (backend: string) => {
  if (form.memory.backend === backend) return
  form.memory.backend = backend
  debouncedSave({ memory: { backend } })
}

const handleMemoryBackendChange = (value: string | number | boolean) => {
  setMemoryBackend(String(value))
}

const {
  memoryIndexWorking,
  refreshMemoryIndexStatus,
  stopMemoryRebuildPolling,
  applyMemoryRebuildJob,
  refreshMemoryRebuild,
  cancelMemoryRebuild,
  handleRebuildMemoryIndex,
} = useMemoryIndexRebuild({
  state: {
    indexStatus: memoryIndexStatus,
    indexStatusLoading: memoryIndexStatusLoading,
    indexStatusError: memoryIndexStatusError,
    rebuildJob: memoryRebuildJob,
    rebuildError: memoryRebuildError,
    rebuildStarting: memoryRebuildStarting,
    rebuildCancelling: memoryRebuildCancelling,
    rebuildRefreshing: memoryRebuildRefreshing,
  },
  isUnmounted: () => unmounted,
  isSectionVisible: (section) => isSectionVisible(section),
  getBackend: () => form.memory.backend,
  flushPendingSave: () => flushPendingSave(),
  executeRebuild: () => memoryRebuildRequest.execute(() => memoryClient.rebuildIndex()),
  getRebuildRequestError: () => memoryRebuildRequest.error,
  translate: t,
  notifySuccess: (message) => ElMessage.success(message),
  notifyWarning: (message) => ElMessage.warning(message),
  describeFailure,
})
void applyMemoryRebuildJob

const handleSystemThemeChange = (value: string | number | boolean) => {
  const rawTheme = String(value || 'light')
  const nextTheme = ['light', 'dark', 'system'].includes(rawTheme) ? rawTheme : 'light'
  form.system.theme = nextTheme
  settingsStore.state.system.theme = nextTheme
  debouncedSave({ system: { theme: nextTheme } })
}

const handleSystemLanguageChange = async (value: string | number | boolean) => {
  const nextLocale = normalizeLocale(String(value ?? ''))
  form.system.language = nextLocale
  try {
    await setLocale(nextLocale)
    ElMessage.success(t('language.changed'))
  } catch {
    ElMessage.warning(t('common.localOnly'))
  }
}

const {
  localDiscoveryRequest,
  applyLocalAsrDiscovery,
  applyLocalTtsDiscovery,
  applyLocalSvcDiscovery,
  applyLocalMemoryDiscovery,
} = useSettingsLocalRuntime({
  form: { asr: form.asr, tts: form.tts, svc: form.svc, memory: form.memory },
  flushPendingSave,
  isUnmounted: () => unmounted,
  captureFormDraft,
  debouncedSave,
  saveActiveTtsPatch,
  translate: t,
  notify: ElMessage,
})

const saveSvcField = (field: keyof SvcSettings, value: string | number) => {
  form.svc[field] = value as never
  svcTestResult.value = null
  debouncedSave({ svc: { [field]: value } })
}

const resetSvcSettings = () => {
  const defaults: SvcSettings = {
    provider: 'soulx-service',
    base_url: '',
    speaker_id: 0,
    pitch: 0,
    timeout: 120,
  }
  Object.assign(form.svc, defaults)
  svcTestResult.value = null
  debouncedSave({ svc: defaults })
}

const openServiceSettings = async (section: 'llm' | 'voice' | 'asr') => {
  if (!(await flushPendingSave()) || unmounted) return
  activeSection.value = section
}

const handleTestLlm = async () => {
  if (!(await flushPendingSave()) || unmounted) return
  const tested = JSON.stringify(form.llm)
  const res = await testLlm()
  if (unmounted || tested !== JSON.stringify(form.llm)) return
  if (res?.ready ?? res?.ok ?? res?.status === 'ok') {
    ElMessage.success(t('settings.messages.llmOk'))
  } else if (res) {
    ElMessage.error(t('settings.messages.llmFailed', { message: res.message || t('common.error.unknown') }))
  } else {
    ElMessage.error(testLlmRequest.error || t('common.error.unknown'))
  }
}

const refreshLlmStatus = async () => {
  await loadLlmStatus()
}

const refreshTtsStatus = async (): Promise<TtsRuntimeStatusResponse | null> => {
  return loadTtsStatus()
}

const queueTtsWarmup = async () => {
  if (!isSectionVisible('voice')) return
  if (unmounted || !settings.value || !hasTtsVoice.value || !(await flushPendingSave())) return
  if (!isSectionVisible('voice')) return
  const snapshot = ttsStatus.value
  if (warmupTtsRequest.loading || snapshot?.warmup_done || snapshot?.warmup_running || snapshot?.warming_up) return
  const result = await warmupTts()
  if (!result && !unmounted) ElMessage.error(warmupTtsRequest.error || t('settings.messages.ttsWarmupFailed'))
  if (result?.ok && isSectionVisible('voice')) {
    void loadTtsStatus()
  }
}

const handleWarmupTts = async () => {
  if (!hasTtsVoice.value) {
    ElMessage.warning(t('settings.messages.ttsWarmupNeedsConfig'))
    return
  }
  if (!(await flushPendingSave()) || unmounted) return
  const result = await warmupTts()
  void refreshTtsStatus()
  if (unmounted) return
  if (result?.ok || result?.queued) {
    ElMessage.success(t('settings.messages.ttsWarmupQueued'))
  } else if (result) {
    ElMessage.error(result.message || t('settings.messages.ttsWarmupFailed'))
  } else {
    ElMessage.error(warmupTtsRequest.error || t('settings.messages.ttsWarmupFailed'))
  }
}

const handleTestTts = async () => {
  if (!(await flushPendingSave()) || unmounted) return
  const tested = JSON.stringify(form.tts)
  const res = await testTts()
  void refreshTtsStatus()
  if (unmounted || tested !== JSON.stringify(form.tts)) return
  if (res?.ready ?? res?.ok ?? res?.status === 'ok') {
    ElMessage.success(t('settings.messages.ttsOk'))
  } else if (res) {
    ElMessage.error(t('settings.messages.ttsFailed', { message: res.message || t('settings.messages.ttsHint') }))
  } else {
    ElMessage.error(testTtsRequest.error || t('common.error.unknown'))
  }
}

const handleTestSvc = async () => {
  if (!(await flushPendingSave()) || unmounted) return
  svcTestResult.value = null
  const tested = JSON.stringify(form.svc)
  const res = await testSvc()
  if (unmounted || tested !== JSON.stringify(form.svc)) return
  if (res?.ready ?? res?.ok ?? res?.status === 'ok') {
    svcTestResult.value = { ok: true, message: res.message }
    ElMessage.success(res.message || t('settings.messages.svcOk'))
  } else if (res) {
    svcTestResult.value = { ok: false, message: res.message }
    ElMessage.error(t('settings.messages.svcFailed', { message: res.message || t('common.error.unknown') }))
  } else {
    svcTestResult.value = { ok: false, message: testSvcRequest.error || t('common.error.unknown') }
  }
}

const handleResourceProgressVisibility = () => {
  if (document.hidden || !settingsActive) {
    stopRuntimeStatusPoll()
    stopMemoryRebuildPolling()
    stopResourceProgressPolling()
    invalidateLlmModelDiscovery({ preserveLast: true })
    return
  }
  void refreshActivatedSettings().then(() => {
    void refreshRuntimeApplication()
    return refreshActiveSection()
  })
  scheduleRuntimeStatusPoll()
}

const handleLlmModelChange = (value: string | number | boolean) => {
  llmModelAutoSelected.value = false
  saveLlmField('model', String(value ?? ''))
}

const refreshSettingsPreservingDraft = async (before: ReturnType<typeof captureFormDraft>, updatedKey?: string) => {
  const normalized = await loadSettings()
  if (!normalized) throw new Error([t('settings.messages.readbackFailed'), settingsRequest.error].filter(Boolean).join(' '))
  for (const [section, values] of Object.entries(normalized)) {
    const target = settingsStore.state[section as keyof typeof settingsStore.state]
    if (target && typeof target === 'object' && isPlainRecord(values)) Object.assign(target, values)
  }
  const submitted = updatedKey
    ? updatedKey.split('.').reduceRight<unknown>((value, part) => ({ [part]: value }), settingValueAt(normalized, updatedKey)) as SettingsPatch
    : {}
  saveQueue.completion.value = { status: 'ok', normalizedSettings: normalized, submitted, owner: saveOwner }
  hydratePreservingDraft(before, normalized, submitted, true)
  await loadSettingsAdmin()
}

const llmVisionSettings = computed(() => ({
  enabled: form.llm.vision_enabled,
  provider: form.llm.vision_provider,
  baseUrl: form.llm.vision_base_url,
  apiKey: form.llm.vision_api_key,
  model: form.llm.vision_model,
  timeout: form.llm.vision_timeout,
  detail: form.llm.vision_detail,
}))
const saveAsrField = (field: keyof AsrSettings, value: string | number) => {
  Object.assign(form.asr, { [field]: value })
  debouncedSave({ asr: { [field]: value } })
}

const clearSettingValue = (target: unknown, key: string) => {
  const [section, field] = key.split('.', 2)
  if (!section || !field || !target || typeof target !== 'object') return
  const sectionValue = (target as Record<string, unknown>)[section]
  if (sectionValue && typeof sectionValue === 'object') {
    ;(sectionValue as Record<string, unknown>)[field] = ''
  }
}

const stripPatchPath = (patch: SettingsPatch | null, fieldPath: string, prefix = ''): SettingsPatch | null => {
  if (!patch) return null
  const next: SettingsPatch = {}
  for (const [key, value] of Object.entries(patch)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (path === fieldPath) continue
    if (isPlainRecord(value)) {
      const child = stripPatchPath(value, fieldPath, path)
      if (child && Object.keys(child).length) next[key] = child
      continue
    }
    next[key] = value
  }
  return Object.keys(next).length ? next : null
}

const stripDeletingSensitiveKeys = (patch: SettingsPatch | null): SettingsPatch | null => {
  let next = patch
  for (const key of deletingSensitiveKeys.value) {
    next = stripPatchPath(next, key)
  }
  return next
}

const setSensitiveDeleting = (key: string, deleting: boolean) => {
  const next = new Set(deletingSensitiveKeys.value)
  if (deleting) next.add(key)
  else next.delete(key)
  deletingSensitiveKeys.value = next
}

const isSensitiveDeleting = (key: string) => deletingSensitiveKeys.value.has(key)

const clearDeletedCredentialDraft = (key: string) => {
  clearSettingValue(form, key)
  if (key === 'llm.api_key') {
    llmApiKeyStored.value = false
    if (llmProfiles[form.llm.profile_id]) llmProfiles[form.llm.profile_id].api_key = ''
  }
  if (key === 'llm.vision_api_key') visionApiKeyStored.value = false
  if (key === 'tts.api_key') ttsApiKeyStored.value = false
  if (key === 'asr.api_key') asrApiKeyStored.value = false
  if (key === 'memory.qdrant_api_key') memoryApiKeyStored.value = false
}

const publishCredentialDeletion = (key: string) => {
  const normalized = snapshotSettingsDraft(settings.value || settingsStore.state)
  clearSettingValue(normalized, key)
  if (key === 'llm.api_key') {
    const activeProfile = normalized.llm.profiles?.[form.llm.profile_id]
    if (activeProfile) activeProfile.api_key = ''
  }
  const recoveredFailures = acknowledgeSettingsFailures([JSON.stringify(key.split('.'))])
  saveQueue.completion.value = { status: 'ok', normalizedSettings: normalized, submitted: {}, owner: saveOwner, deletedKeys: [key], recoveredFailures }
  finishSubmission(new Map(), recoveredFailures)
}

const { readSettingKey, writeSettingKey, resetSettingKey } = useSettingsKeyOperations({
  state: {
    lookupKey,
    lookupResult,
    setKey,
    setValueJson,
    setValueMode,
    deleteKey,
    operation: keyOperation,
    error: keyError,
    settings,
    pendingSavePatch,
    failedSavePatch,
  },
  beginMutation: beginSettingsMutation,
  finishMutation: finishSettingsMutation,
  captureFormDraft,
  refreshSettingsPreservingDraft,
  recordSettingsSaved,
  isSensitiveDeleting,
  setSensitiveDeleting,
  stripPatchPath,
  publishCredentialDeletion,
  translate: t,
  confirmDelete: async (key) => {
    await ElMessageBox.confirm(
      t('settings.confirm.deleteKeyMessage', { key }),
      t('settings.confirm.deleteKeyTitle'),
      { confirmButtonText: t('common.delete'), cancelButtonText: t('common.cancel'), type: 'warning' },
    )
  },
  notifySuccess: (message) => ElMessage.success(message),
})

const clearSensitiveSetting = async (key: string, clearLocal: () => void) => {
  if (deletingSensitiveKeys.value.has(key)) return
  setSensitiveDeleting(key, true)
  pendingSavePatch.value = stripPatchPath(pendingSavePatch.value, key)
  failedSavePatch.value = stripPatchPath(failedSavePatch.value, key)
  let acquired = false
  try {
    acquired = await beginSettingsMutation()
    if (!acquired) return
    await settingsClient.deleteSetting(key)
    publishCredentialDeletion(key)
    clearLocal()
    clearSettingValue(settingsStore.state, key)
    clearSettingValue(settings.value, key)
    pendingSavePatch.value = stripPatchPath(pendingSavePatch.value, key)
    failedSavePatch.value = stripPatchPath(failedSavePatch.value, key)
    ElMessage.success(t('settings.apiKeyCleared'))
  } catch (error) {
    ElMessage.error(describeFailure(error, t('common.error.unknown')))
  } finally {
    if (acquired) finishSettingsMutation()
    setSensitiveDeleting(key, false)
  }
}

const clearVisionApiKey = () => clearSensitiveSetting('llm.vision_api_key', () => {
  form.llm.vision_api_key = ''
  visionApiKeyStored.value = false
})

const clearTtsApiKey = () => clearSensitiveSetting('tts.api_key', () => {
  form.tts.api_key = ''
  ttsApiKeyStored.value = false
})

const clearAsrApiKey = () => clearSensitiveSetting('asr.api_key', () => {
  form.asr.api_key = ''
  asrApiKeyStored.value = false
})

const clearMemoryApiKey = () => clearSensitiveSetting('memory.qdrant_api_key', () => {
  form.memory.qdrant_api_key = ''
  memoryApiKeyStored.value = false
})

const saveMemoryField = (field: keyof MemorySettings, value: MemorySettings[keyof MemorySettings]) => {
  Object.assign(form.memory, { [field]: value })
  debouncedSave({ memory: { [field]: value } })
}
const saveSummaryField = (field: keyof SummarySettings, value: number | string) => {
  Object.assign(form.summary, { [field]: value })
  debouncedSave({ summary: { [field]: value } })
}
const serviceApplicationHint = (section: string): string => {
  const status = runtimeReload.value?.sections[section]
  if (!status || status.state === 'applied') return ''
  return t(status.state === 'failed' || status.state === 'unavailable' ? 'settings.status.serviceFailed' : 'settings.status.servicePending')
}
const serviceApplicationTag = (section: string): TagType | null => {
  const status = runtimeReload.value?.sections[section]
  if (!status || status.state === 'applied') return null
  return status.state === 'failed' || status.state === 'unavailable' ? 'danger' : 'warning'
}
const ttsRuntimeError = computed(() => ttsStatusRequest.error || ttsStatus.value?.last_error || '')
const ttsRuntimeLabel = computed(() => {
  if (serviceApplicationHint('tts')) return serviceApplicationHint('tts')
  const snapshot = ttsStatus.value
  if (ttsStatusRequest.loading) return t('settings.tts.status.refreshing')
  if (ttsStatusRequest.error) return t('settings.tts.status.unreadable')
  if (!snapshot) return t('settings.tts.status.unread')
  if ((snapshot.provider && snapshot.provider !== form.tts.provider)
    || (form.tts.provider === 'genie-tts' && snapshot.character && snapshot.character !== form.tts.genie_character)) return t('settings.tts.status.configChanged')
  if (snapshot.loading) return t('settings.tts.status.loading')
  if (snapshot.warmup_running || snapshot.warming_up) return t('settings.tts.status.warming')
  if (snapshot.inference_running) return t('settings.tts.status.synthesizing')
  if (snapshot.warmup_done) return t('settings.tts.status.ready')
  if (snapshot.available) return t('settings.tts.status.loaded')
  return t('settings.tts.status.cold')
})
const ttsRuntimeTagType = computed<TagType>(() => {
  const applicationTag = serviceApplicationTag('tts')
  if (applicationTag) return applicationTag
  const snapshot = ttsStatus.value
  if (ttsStatusRequest.error || snapshot?.last_error) return 'danger'
  if (ttsStatusRequest.loading || snapshot?.loading || snapshot?.warmup_running || snapshot?.warming_up || snapshot?.inference_running) return 'warning'
  if ((snapshot?.provider && snapshot.provider !== form.tts.provider)
    || (form.tts.provider === 'genie-tts' && snapshot?.character && snapshot.character !== form.tts.genie_character)) return 'warning'
  if (snapshot?.warmup_done || snapshot?.available) return 'success'
  return 'info'
})

const ttsRuntimeMetricItems = computed(() => buildTtsRuntimeMetricItems(ttsStatus.value, t))

const themeOptions = computed(() => [
  { label: t('settings.theme.light'), value: 'light' },
  { label: t('settings.theme.dark'), value: 'dark' },
  { label: t('settings.theme.system'), value: 'system' },
])

const languageOptions = computed(() => supportedLocales.map((value) => ({ value, label: localeLabel(value) })))

let settingsActive = true
let initialActivation = true
const isSectionVisible = (section: SettingSectionId) => settingsActive && !unmounted && !document.hidden && activeSection.value === section

const {
  runtimeFailedSections,
  syncRuntimeReloadDisplay,
  stopRuntimeStatusPoll,
  scheduleRuntimeStatusPoll,
  refreshRuntimeApplication,
  retryRuntimeApplication,
} = useSettingsRuntimeStatus({
  runtimeReload, runtimeStatusRequest, runtimeRetryRequest, loadRuntimeStatus, retryRuntime,
  llmStatus, llmStatusRequest, loadLlmStatus, ttsStatus, ttsStatusRequest, loadTtsStatus,
  lastApplied, lastRuntimePending,
  isActive: () => settingsActive,
  isUnmounted: () => unmounted,
  isSectionVisible,
})

const { loadSettingsAdmin, rollbackSettings, clearSettingsHistory } = createSettingsAdminActions({
  client: settingsClient,
  metadata: settingsMetadata,
  history: settingsHistory,
  rollbackSteps,
  keyOperation,
  keyError,
  beginMutation: beginSettingsMutation,
  finishMutation: finishSettingsMutation,
  captureDraft: captureFormDraft,
  refreshSettingsPreservingDraft: (before) => refreshSettingsPreservingDraft(before),
  recordSettingsSaved,
  refreshRuntimeApplication,
  describeFailure,
  translate: t,
})
const loadPanelSettings = async () => {
  const completionBefore = saveQueue.completion.value
  const loaded = await loadSettings()
  // A write from another panel may finish while this GET is still returning an older snapshot.
  const completion = saveQueue.completion.value
  if (completion && completion !== completionBefore) {
    settings.value = completion.normalizedSettings
    return completion.normalizedSettings
  }
  return loaded
}
const refreshActivatedSettings = async () => {
  if (!settingsActive || unmounted || document.hidden) return
  if (saveQueue.adminInFlight) await new Promise<void>((resolve) => saveQueue.adminResolvers.push(resolve))
  if (saveInFlight.value) await waitForSaveIdle()
  if (!settingsActive || unmounted || document.hidden) return
  const before = captureFormDraft()
  const loaded = await loadPanelSettings()
  if (!loaded || unmounted) return
  hydratePreservingDraft(before, loaded)
}

// Only the visible subpage starts auxiliary requests. The coordinator deduplicates
// overlapping mount, route, and activation notifications per section.
const refreshSettingsSection = async (section: SettingSectionId): Promise<void> => {
  switch (section) {
    case 'access':
      await refreshBackendTokenStatus()
      break
    case 'llm':
      scheduleLlmModelDiscovery({ manual: false })
      await Promise.all([refreshRuntimeApplication(), loadLlmStatus()])
      break
    case 'voice':
      await Promise.all([refreshRuntimeApplication(), loadTtsStatus(), loadGenieCharacters()])
      if (isSectionVisible('voice')) await queueTtsWarmup()
      break
    case 'memory':
      await Promise.all([refreshMemoryIndexStatus(), memoryIndexWorking.value ? refreshMemoryRebuild() : undefined])
      break
    case 'resources':
      await refreshResourcePanel()
      break
    case 'system':
      await Promise.all([inputBindingsStore.load(), adminCollapseNames.value.includes('metadata') ? loadSettingsAdmin() : undefined])
      break
    case 'svc':
    case 'runtime-guide':
      await refreshRuntimeApplication()
      break
  }
}

const refreshActiveSection = createSectionRefreshCoordinator<SettingSectionId>({
  getSection: () => activeSection.value,
  isReady: () => Boolean(settings.value) && !settingsRequest.loading,
  isVisible: isSectionVisible,
  refreshSection: refreshSettingsSection,
  onError: (error) => console.info('[Settings] Section refresh unavailable:', error),
})

onActivated(() => {
  settingsActive = true
  if (initialActivation) {
    initialActivation = false
    return
  }
  syncSectionFromRoute()
  void refreshActivatedSettings().then(() => {
    void refreshRuntimeApplication()
    return refreshActiveSection()
  })
})
onDeactivated(() => {
  settingsActive = false
  invalidateLlmModelDiscovery({ preserveLast: true })
  stopRuntimeStatusPoll()
  stopResourceProgressPolling()
  stopMemoryRebuildPolling()
})

onMounted(async () => {
  syncSectionFromRoute()
  const before = captureFormDraft()
  document.addEventListener('visibilitychange', handleResourceProgressVisibility)
  const loaded = await loadPanelSettings()
  if (!loaded || unmounted) return
  hydratePreservingDraft(before, loaded)
  void refreshRuntimeApplication()
  void refreshActiveSection()
})

onUnmounted(() => {
  unmounted = true
  stopRuntimeStatusPoll()
  stopLlmModelDiscoveryTimer()
  stopResourceProgressPolling()
  stopMemoryRebuildPolling()
  document.removeEventListener('visibilitychange', handleResourceProgressVisibility)
  notifySaveIdle()
})

watch(lookupKey, () => { lookupResult.value = '' })
watch([lookupKey, setKey, setValueJson, setValueMode, deleteKey], () => { keyError.value = '' })

watch(currentLocale, (value) => {
  form.system.language = value
})

watch(() => route.query.section, syncSectionFromRoute)

watch(activeSection, () => {
  invalidateLlmModelDiscovery({ preserveLast: true })
  stopResourceProgressPolling()
  stopMemoryRebuildPolling()
  void refreshActiveSection()
})

watch(adminCollapseNames, (names) => {
  if (isSectionVisible('system') && names.includes('metadata')) void loadSettingsAdmin()
})

</script>

<style scoped src="./SettingsPanel.css"></style>
