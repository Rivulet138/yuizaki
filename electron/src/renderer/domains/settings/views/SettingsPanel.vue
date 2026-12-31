<template>
  <PanelShell :title="t('settings.title')" tone="admin" hide-header>
    <AsyncState :loading="settingsRequest.loading && !settings" :empty="!settings && !settingsRequest.error" :empty-text="t('settings.empty')">
      <div class="settings-panel">
        <el-alert
          v-if="settingsRequest.error"
          :title="t('settings.status.loadFailed')"
          type="error"
          show-icon
          :closable="false"
        >
          <el-button text :loading="settingsRequest.loading" @click="retrySettingsLoad">{{ t('settings.status.retryLoad') }}</el-button>
        </el-alert>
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

        <div class="settings-workspace">
          <nav class="settings-section-nav" :aria-label="t('settings.sectionNav')">
            <section
              v-for="group in settingSectionGroups"
              :key="group.id"
              class="settings-section-group"
              :aria-labelledby="`settings-group-${group.id}`"
            >
              <h3 :id="`settings-group-${group.id}`" class="settings-section-group-label">{{ t(`settings.groups.${group.id}`) }}</h3>
              <button
                v-for="id in group.sections"
                :key="id"
                type="button"
                class="settings-section-button"
                :class="{ active: activeSection === id }"
                :aria-current="activeSection === id ? 'page' : undefined"
                :aria-controls="`pane-${id}`"
                @click="selectSection(id)"
              >
                {{ sectionLabel(id) }}
              </button>
            </section>
          </nav>

          <el-tabs v-model="activeSection" class="settings-content-tabs">
            <el-button
              v-if="runtimeFailedSections.length"
              text
              size="small"
              :disabled="saveBusy || runtimeStatusRequest.loading"
              :loading="runtimeRetryRequest.loading"
              @click="retryFailedRuntime"
            >{{ t('settings.status.retryRuntime') }}</el-button>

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

          <el-tab-pane :label="t('settings.llm.service')" name="llm" lazy>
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
                        <el-button type="primary" plain :loading="testLlmRequest.loading" :disabled="!hasLlmEndpoint" @click="handleTestLlm">
                          <el-icon><Connection /></el-icon>
                          {{ t('settings.llm.test') }}
                        </el-button>
                        <el-button type="primary" :loading="manualSaveLoading" @click="handleSaveSettings">
                          {{ t('common.save') }}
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
                      <el-button text size="small" :disabled="llmProfileSwitchLocked" :aria-expanded="addingLlmProfile" @click="addingLlmProfile = !addingLlmProfile">
                        {{ t(addingLlmProfile ? 'common.cancel' : 'settings.llm.addProfile') }}
                      </el-button>
                    </div>
                    <el-select
                      v-if="addingLlmProfile"
                      :disabled="llmProfileSwitchLocked"
                      :placeholder="t('settings.llm.chooseProfilePreset')"
                      :aria-label="t('settings.llm.chooseProfilePreset')"
                      @change="addLlmProfile"
                    >
                      <el-option v-for="option in llmProviderOptions" :key="option.value" :label="option.label" :value="option.value" />
                    </el-select>
                    <div class="provider-stack" role="group" :aria-label="t('settings.llm.profileTitle')">
                      <button
                        v-for="profile in llmProfileOptions"
                        :key="profile.id"
                        class="provider-option"
                        :class="{ 'is-active': profile.id === form.llm.profile_id }"
                        type="button"
                        :aria-current="profile.id === form.llm.profile_id ? 'true' : undefined"
                        :disabled="llmProfileSwitchLocked"
                        @click="selectLlmProfile(profile.id)"
                      >
                        <span class="provider-option-label">
                          <strong>{{ profile.label }}</strong>
                          <small>{{ profile.model || t('settings.providerStatus.modelMissing') }}</small>
                        </span>
                      </button>
                    </div>
                  </aside>

                  <div class="llm-main-form">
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
                      <details v-if="llmModelsRequest.error" class="settings-disclosure">
                        <summary>{{ t('settings.status.technicalDetails') }}</summary>
                        <p>{{ llmModelsRequest.error }}</p>
                      </details>
                    </el-form-item>

                    <div class="llm-configuration">
                      <div class="button-row">
                        <el-button plain :loading="llmStatusRequest.loading" @click="refreshLlmStatus">
                          <el-icon><Refresh /></el-icon>
                          {{ t('settings.llm.refreshStatus') }}
                        </el-button>
                        <el-button plain :disabled="llmProfileSwitchLocked" @click="resetCurrentLlmProfile">
                          <el-icon><Refresh /></el-icon>
                          {{ t('settings.llm.resetProfile') }}
                        </el-button>
                      </div>
                      <div class="form-grid">
                        <el-form-item :label="t('workspaceDrawer.capabilities.profileModel')">
                          <el-select v-model="form.llm.fallback_profile_ids" multiple :multiple-limit="8" @change="saveLlmRouting">
                            <el-option v-for="profile in llmProfileOptions" :key="profile.id" :label="[profile.label, profile.model].filter(Boolean).join(' · ')" :value="profile.id" :disabled="profile.id === form.llm.profile_id" />
                          </el-select>
                        </el-form-item>
                        <el-form-item :label="t('shell.retry')">
                          <el-input-number v-model="form.llm.request_max_retries" :min="0" :max="3" @change="saveLlmRouting" />
                        </el-form-item>
                      </div>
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
                  <div class="tts-actions">
                    <template v-if="form.tts.provider === 'genie-tts'">
                      <el-button plain :loading="ttsStatusRequest.loading" :disabled="warmupTtsRequest.loading || testTtsRequest.loading" @click="refreshGenieStatus">
                        <el-icon><Refresh /></el-icon>
                        {{ t('settings.tts.refreshStatus') }}
                      </el-button>
                      <el-button plain :loading="genieCharactersRequest.loading" @click="loadGenieCharacters">
                        <el-icon><Connection /></el-icon>
                        {{ t('settings.tts.detectCharacters') }}
                      </el-button>
                      <el-button plain :loading="warmupTtsRequest.loading" :disabled="!hasTtsVoice || testTtsRequest.loading || genieWarming" @click="handleWarmupGenie">
                        <el-icon><Refresh /></el-icon>
                        {{ t('settings.tts.warmup') }}
                      </el-button>
                    </template>
                    <el-button type="primary" plain :loading="testTtsRequest.loading" :disabled="!hasTtsVoice || warmupTtsRequest.loading" @click="handleTestTts">
                      <el-icon><Connection /></el-icon>
                      {{ t('settings.tts.test') }}
                    </el-button>
                  </div>
                </div>
              </template>
              <el-form label-position="top" @submit.prevent>
                <div class="voice-main-form">
                  <SettingsTtsForm
                    :model-value="form.tts"
                    :api-key-stored="ttsApiKeyStored"
                    :api-key-deleting="isSensitiveDeleting('tts.api_key')"
                    :characters="genieCharacters"
                    :selected-character="selectedGenieCharacter"
                    :no-local-characters="genieCharactersRequest.data !== null && !genieCharactersRequest.loading && !genieCharactersRequest.error && !genieCharacters.length"
                    :character-option-label="genieCharacterOptionLabel"
                    @update-field="saveTtsField"
                    @flush-save="flushTtsSave"
                    @clear-api-key="clearTtsApiKey"
                    @select-genie-character="selectGenieCharacter"
                  >
                    <template #feedback>
                      <SettingsTtsRuntimeDetails v-bind="ttsFeedback" :metrics="genieRuntimeMetrics" />
                      <el-button v-if="ttsPreviewBlocked" text @click="playTtsPreview">
                        {{ t('settings.tts.playPreview') }}
                      </el-button>
                    </template>
                  </SettingsTtsForm>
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
              :opening-index="openingMemoryIndex"
              :default-embedding-model="DEFAULT_EMBEDDING_MODEL"
              :default-qdrant-docker-image="DEFAULT_QDRANT_DOCKER_IMAGE"
              @change-backend="handleMemoryBackendChange"
              @update-field="saveMemoryField"
              @clear-api-key="clearMemoryApiKey"
              @discover-local="applyLocalMemoryDiscovery"
              @open-index="openMemoryIndex"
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
              @open-resources="selectSection('resources')"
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
            <div class="settings-system-controls">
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
              <details class="settings-disclosure settings-panel-links">
                <summary>{{ t('settings.relatedPanels') }}</summary>
                <CompanionSettingsLinks />
                <AdvancedSettingsLinks />
              </details>
            </div>
          </el-tab-pane>
          <el-tab-pane :label="t('settings.admin.title')" name="admin" lazy>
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
import { computed, onBeforeUnmount, onDeactivated, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElForm, ElFormItem, ElMessage, ElOption, ElSelect, ElTabPane, ElTabs } from 'element-plus'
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
import { settingsClient, type GenieCharacterResource, type GenieCharacterResourcesResponse, type SettingsMutationResponse } from '@/api/clients/settings-client'
import { useSettingsLlmConfiguration } from '../composables/useSettingsLlmConfiguration'
import { useSettingsTtsConfiguration } from '../composables/useSettingsTtsConfiguration'
import { useSettingsSave } from '../composables/useSettingsSave'
import { useSettingsBackendToken } from '../composables/useSettingsBackendToken'
import { useSettingsDomain } from '../composables/useSettingsDomain'
import { settingSectionGroups, useSettingsPanelLifecycle, type SettingSectionId } from '../composables/useSettingsPanelLifecycle'
import AdvancedSettingsLinks from '@/navigation/AdvancedSettingsLinks.vue'
import CompanionSettingsLinks from '@/navigation/CompanionSettingsLinks.vue'
import { useSettingsResources } from '../composables/useSettingsResources'
import { useSettingsLlmModelDiscovery } from '../composables/useSettingsLlmModelDiscovery'
import { useSettingsLocalRuntime } from '../composables/useSettingsLocalRuntime'
import { useSettingsRuntimeStatus } from '../composables/useSettingsRuntimeStatus'
import SettingsAdminSection from '../components/SettingsAdminSection.vue'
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
import type { LlmProfile } from '../llmProfile'
import { useSettingsCredentials } from '../composables/useSettingsCredentials'
import { useSettingsAdmin } from '../composables/useSettingsAdmin'
import { buildGenieRuntimeMetrics, presentTtsFailure } from '../ttsRuntimePresentation'
import { buildLlmModelSelectOptions, buildLlmRuntimePresentation, getLlmModelStatusLabel } from '../llmRuntimePresentation'
import { runtimeSectionLabel } from '../runtimeSectionLabel'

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
  warmupTtsRequest,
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
  warmupTts,
  testSvc,
} = useSettingsDomain()

const genieCharacters = ref<GenieCharacterResource[]>([])
const genieCharactersRequest = useDomainRequest<GenieCharacterResourcesResponse>()

const settingsStore = useSettingsStore()
const route = useRoute()
const router = useRouter()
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

const sectionLabels = {
  system: 'settings.tabs.system',
  llm: 'settings.llm.service',
  voice: 'settings.tabs.tts',
  access: 'settings.tabs.access',
  asr: 'settings.tabs.asr',
  memory: 'settings.tabs.memory',
  summary: 'settings.tabs.summary',
  svc: 'settings.tabs.svc',
  resources: 'settings.tabs.resources',
  admin: 'settings.admin.title',
} as const satisfies Record<SettingSectionId, string>
const sectionLabel = (id: SettingSectionId) => t(sectionLabels[id])
const lastSavedAt = ref('')
const lastApplied = ref<string[]>([])
const lastRuntimePending = ref<string[]>([])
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

const svcTestResult = ref<{ ready: boolean; reachable: boolean; message?: string } | null>(null)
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
  isUnmounted: () => isUnmounted(),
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
  isUnmounted: () => isUnmounted(),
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
  isUnmounted: () => isUnmounted(),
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
  resetCurrentLlmProfile,
  handleLlmEndpointChange,
} = useSettingsLlmConfiguration({
  form, llmProviderPreset, llmProfiles, llmApiKeyStored, llmModels,
  llmModelStatus, llmModelAutoSelected, scheduleLlmModelDiscovery,
  scheduleLlmApiKeyDiscovery, debouncedSave, getSavedLlm: () => settings.value?.llm,
})

const {
  applyTtsProfileToForm,
  selectedGenieCharacter,
  genieCharacterOptionLabel,
  selectGenieCharacter,
  flushTtsSave,
  saveTtsField,
  hasTtsVoice,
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

const {
  isCredentialKey, isSensitiveDeleting, setSensitiveDeleting, removeQueuedCredential,
  stripDeletingSensitiveKeys, clearDeletedCredentialDraft, publishCredentialDeletion, clearCredential,
} = useSettingsCredentials({
  form, llmProfiles, storeState: settingsStore.state, settings, saveOwner, deletingSensitiveKeys,
  pendingSavePatch, failedSavePatch, beginSettingsMutation, finishSettingsMutation, finishSubmission,
  debouncedSave, flushPendingSave,
  storedKeys: {
    'llm.api_key': llmApiKeyStored,
    'llm.vision_api_key': visionApiKeyStored,
    'tts.api_key': ttsApiKeyStored,
    'asr.api_key': asrApiKeyStored,
    'memory.qdrant_api_key': memoryApiKeyStored,
  },
})
const clearLlmApiKey = () => clearCredential('llm.api_key')
const clearVisionApiKey = () => clearCredential('llm.vision_api_key')
const clearTtsApiKey = () => clearCredential('tts.api_key')
const clearAsrApiKey = () => clearCredential('asr.api_key')
const clearMemoryApiKey = () => clearCredential('memory.qdrant_api_key')

const loadGenieCharacters = async () => {
  if (form.tts.provider !== 'genie-tts' || genieCharactersRequest.loading) return
  const result = await genieCharactersRequest.execute(() => settingsClient.ttsCharacters())
  if (result) genieCharacters.value = result.characters
  return result
}

const addingLlmProfile = ref(false)
const llmProfileSwitchLocked = computed(() => isSensitiveDeleting('llm.api_key') || testLlmRequest.loading)
const addLlmProfile = (provider: LlmProviderPreset) => {
  createLlmProfile(provider)
  addingLlmProfile.value = false
}
const llmProfileOptions = computed(() => {
  const labels = new Map(llmProviderOptions.value.map(option => [option.value, option.label]))
  const counts = new Map<LlmProviderPreset, number>()
  return Object.entries(llmProfiles).map(([id, profile]) => {
    const index = (counts.get(profile.provider) ?? 0) + 1
    counts.set(profile.provider, index)
    const label = labels.get(profile.provider) ?? t('common.custom')
    return { id, label: index === 1 ? label : `${label} ${index}`, model: profile.model }
  })
})

const hasLlmEndpoint = computed(() => Boolean(form.llm.base_url.trim() && form.llm.model.trim()))
const hasLlmApiKey = computed(() => !llmProviderNeedsApiKey.value || Boolean(form.llm.api_key.trim()) || llmApiKeyStored.value)
const canRequestLlmModels = computed(() => Boolean(normalizeOpenAiBaseUrl(form.llm.base_url) && hasLlmApiKey.value))
const llmModelSelectOptions = computed(() => buildLlmModelSelectOptions(form.llm.model, llmModels.value))
const llmRuntimePresentation = computed(() => buildLlmRuntimePresentation({
  applicationHint: serviceApplicationHint('llm'),
  applicationTag: serviceApplicationTag('llm'),
  loading: llmStatusRequest.loading,
  error: llmStatusRequest.error || '',
  snapshot: llmStatus.value,
}, t))
const llmRuntimeLabel = computed(() => llmRuntimePresentation.value.label)
const llmRuntimeTagType = computed(() => llmRuntimePresentation.value.tagType)
const llmModelStatusLabel = computed(() => getLlmModelStatusLabel({
  loading: llmModelsRequest.loading, error: llmModelsRequest.error || '', status: llmModelStatus.value,
}, t))

const manualSaveLoading = ref(false)
const handleSaveSettings = async () => {
  if (manualSaveLoading.value) return
  manualSaveLoading.value = true
  try {
    if (await flushPendingSave() && !isUnmounted()) {
      ElMessage.success(t('settings.status.saved'))
    }
  } finally {
    manualSaveLoading.value = false
  }
}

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
  if (saveError.value) return t('settings.status.saveUnconfirmed')
  if (runtimeStatusRequest.error) return t('settings.status.runtimeUnknown')
  if (runtimeFailedSections.value.length) return t('settings.status.runtimeFailed', { items: runtimeSectionNames(runtimeFailedSections.value) })
  if (lastRuntimePending.value.length) return t('settings.status.runtimePending', { items: runtimeSectionNames(lastRuntimePending.value) })
  if (lastApplied.value.length) return t('settings.status.serviceApplied', { items: runtimeSectionNames(lastApplied.value) })
  if (lastSavedAt.value) return t('settings.status.recent', { time: lastSavedAt.value })
  return ''
})
const runtimeSectionNames = (sections: string[]) => [...new Set(sections.map(section => runtimeSectionLabel(section, t)))].join(t('settings.status.sectionSeparator'))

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

const openingMemoryIndex = ref(false)
const openMemoryIndex = async () => {
  if (openingMemoryIndex.value) return
  const workspaceId = route.params.workspaceId
  openingMemoryIndex.value = true
  try {
    if (!(await flushPendingSave()) || !isActive() || isUnmounted()) return
    if (route.name !== 'settings' || route.params.workspaceId !== workspaceId) return
    await router.push({ name: 'memory', params: { workspaceId }, query: { view: 'index' } })
  } finally {
    openingMemoryIndex.value = false
  }
}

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
  applyLocalSvcDiscovery,
  applyLocalMemoryDiscovery,
} = useSettingsLocalRuntime({
  form: { asr: form.asr, svc: form.svc, memory: form.memory },
  flushPendingSave,
  isUnmounted: () => isUnmounted(),
  captureFormDraft,
  debouncedSave,
  translate: t,
  notify: ElMessage,
})

const saveSvcField = (field: keyof SvcSettings, value: string | number) => {
  form.svc[field] = value as never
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
  debouncedSave({ svc: defaults })
}

const svcConfigKey = () => JSON.stringify(form.svc)
watch(svcConfigKey, () => {
  testSvcRequest.reset()
  svcTestResult.value = null
}, { flush: 'sync' })

const handleTestLlm = async () => {
  const profileId = form.llm.profile_id
  if (!(await flushPendingSave()) || isUnmounted() || profileId !== form.llm.profile_id) return
  const tested = JSON.stringify(form.llm)
  const res = await testLlm()
  if (isUnmounted() || tested !== JSON.stringify(form.llm)) return
  if (res?.ready ?? res?.ok ?? res?.status === 'ok') {
    ElMessage.success(t('settings.messages.llmOk'))
  } else if (res) {
    console.info('[Settings] Chat model connection test returned an unavailable status:', res.message)
    ElMessage.error(t('settings.status.llmConnectionFailed'))
  } else {
    console.info('[Settings] Chat model connection test request failed:', testLlmRequest.error)
    ElMessage.error(t(res ? 'settings.status.llmConnectionFailed' : 'settings.status.llmTestUnconfirmed'))
  }
}

const refreshLlmStatus = async () => {
  await loadLlmStatus()
}

const ttsTestResult = ref<{ ok: boolean; error: string } | null>(null)
const ttsPreviewBlocked = ref(false)
let ttsPreviewAudio: HTMLAudioElement | null = null
let ttsPreviewRevision = 0
const ttsWarmupError = ref<string | null>(null)
const genieWarmupPolls = ref(0)
const currentGenieStatus = computed(() => {
  const status = ttsStatus.value
  if (form.tts.provider !== 'genie-tts' || status?.provider !== 'genie-tts' || serviceApplicationTag('tts')) return null
  if (form.tts.genie_character && status.character && status.character !== form.tts.genie_character) return null
  return status
})
const genieWarming = computed(() => Boolean(currentGenieStatus.value?.warmup_running || currentGenieStatus.value?.warming_up))
const genieRuntimeMetrics = computed(() => buildGenieRuntimeMetrics(currentGenieStatus.value, t))
let ttsFormRevision = 0
const clearTtsPreview = () => {
  ttsPreviewRevision++
  ttsPreviewAudio?.pause()
  ttsPreviewAudio = null
  ttsPreviewBlocked.value = false
  ttsTestResult.value = null
}
const playTtsPreview = async () => {
  const audio = ttsPreviewAudio
  if (!audio || !isSectionVisible('voice')) return
  try {
    await audio.play()
    if (audio === ttsPreviewAudio) ttsPreviewBlocked.value = false
  } catch {
    if (audio === ttsPreviewAudio) ttsPreviewBlocked.value = true
  }
}
watch(form.tts, () => {
  ttsFormRevision++
  clearTtsPreview()
  ttsWarmupError.value = null
  genieWarmupPolls.value = 0
}, { flush: 'sync' })

const canRunTtsOperation = () => hasTtsVoice.value && isSectionVisible('voice') && !testTtsRequest.loading && !warmupTtsRequest.loading
const prepareTtsOperation = async () => {
  if (!canRunTtsOperation() || !(await flushPendingSave()) || !canRunTtsOperation()) return false
  const tested = ttsFormRevision
  const target = runtimeReload.value?.sections.tts
  if (target && target.state !== 'applied') {
    await refreshRuntimeApplication()
    const current = runtimeReload.value?.sections.tts
    if ((current && current.state !== 'applied') || tested !== ttsFormRevision || !canRunTtsOperation()) return false
  }
  return true
}
const handleTestTts = async () => {
  if (!(await prepareTtsOperation()) || !canRunTtsOperation()) return
  clearTtsPreview()
  const tested = ttsPreviewRevision
  ttsWarmupError.value = null
  const res = await testTts()
  if (!isSectionVisible('voice') || tested !== ttsPreviewRevision) return
  const audio = res?.ok ? res.audio_wav_base64 : undefined
  ttsTestResult.value = {
    ok: Boolean(audio),
    error: res?.ok && !audio
      ? t('settings.tts.status.previewMissing')
      : res?.runtime?.last_error || res?.message || testTtsRequest.error || '',
  }
  if (!res?.runtime) void loadTtsStatus()
  if (audio) {
    ttsPreviewAudio = new Audio(`data:audio/wav;base64,${audio}`)
    await playTtsPreview()
  }
}

const refreshGenieStatus = () => {
  ttsWarmupError.value = null
  return loadTtsStatus()
}
const handleWarmupGenie = async () => {
  if (form.tts.provider !== 'genie-tts' || !(await prepareTtsOperation())
    || form.tts.provider !== 'genie-tts' || !canRunTtsOperation() || genieWarming.value) return
  const requestedRevision = ttsFormRevision
  ttsWarmupError.value = null
  clearTtsPreview()
  const result = await warmupTts()
  if (isUnmounted() || requestedRevision !== ttsFormRevision) return
  if (!result?.ok) {
    ttsWarmupError.value = result?.runtime?.last_error || result?.message || warmupTtsRequest.error || ''
  } else if (genieWarming.value) {
    // Only poll a user-started warmup, with a bounded number of status reads.
    genieWarmupPolls.value = 60
  }
}

const handleTestSvc = async () => {
  const tested = svcConfigKey()
  if (!(await flushPendingSave()) || !isActive() || isUnmounted() || tested !== svcConfigKey() || testSvcRequest.loading) return
  svcTestResult.value = null
  const res = await testSvc()
  if (isUnmounted() || tested !== svcConfigKey() || (!res && !testSvcRequest.error)) return
  const reachable = res?.reachable === true
  const ready = reachable && res?.ready === true && res.ok === true
  const diagnostic = res?.message || testSvcRequest.error || undefined
  svcTestResult.value = { ready, reachable, message: diagnostic }
  if (ready) ElMessage.success(t('settings.svc.modelReady'))
  else console.info('[Settings] SVC service check returned an unavailable status:', diagnostic)
}

const handleLlmModelChange = (value: string | number | boolean) => {
  llmModelAutoSelected.value = false
  saveLlmField('model', String(value ?? ''))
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
const ttsFeedback = computed(() => {
  const show = (key: string, tone: TagType = 'info', diagnostic = '') => ({ label: t(key), tone, diagnostic })
  const genie = form.tts.provider === 'genie-tts'
  const test = ttsTestResult.value
  const failure = (error: string) => {
    const { key, detail } = presentTtsFailure(error, genie)
    return show(key, 'danger', detail)
  }
  if (!hasTtsVoice.value) return show(genie ? 'settings.tts.status.genieConfig' : 'settings.tts.status.remoteConfig', 'warning')
  if (testTtsRequest.loading) return show('settings.tts.status.testing')
  if (genie && warmupTtsRequest.loading) return show('settings.tts.status.warming')
  const applicationTag = serviceApplicationTag('tts')
  if (applicationTag) return {
    label: serviceApplicationHint('tts'),
    tone: applicationTag,
    diagnostic: runtimeReload.value?.sections.tts?.error || '',
  }
  const snapshot = ttsStatus.value
  if ((snapshot?.provider && snapshot.provider !== form.tts.provider)
    || (genie && form.tts.genie_character && snapshot?.character && snapshot.character !== form.tts.genie_character)) {
    return show('settings.tts.status.configChanged', 'warning')
  }
  if (test && !test.ok) return failure(test.error)
  if (ttsPreviewBlocked.value) return show('settings.tts.status.previewPlaybackFailed', 'warning')
  if (genie && ttsWarmupError.value !== null) return show('settings.tts.status.warmupFailed', 'danger', ttsWarmupError.value)
  if (genieWarming.value) return ttsStatusRequest.error
    ? show('settings.tts.status.unreadable', 'warning', ttsStatusRequest.error)
    : show('settings.tts.status.warming')
  if (snapshot?.last_error) return failure(snapshot.last_error)
  if (test?.ok) return show('settings.tts.status.testPassed', 'success')
  if (genie && genieCharactersRequest.error) return show('settings.tts.status.rolesUnreadable', 'warning', genieCharactersRequest.error)
  const role = selectedGenieCharacter.value
  if (genie && role && !role.ready && form.tts.genie_model_dir === role.model_dir
    && form.tts.ref_audio === role.ref_audio && form.tts.ref_text === role.ref_text) {
    return show('settings.tts.status.roleIncomplete', 'warning', role.details.join('\n'))
  }
  if (ttsStatusRequest.loading || snapshot?.loading || snapshot?.warmup_running || snapshot?.warming_up) return show('settings.tts.status.loading')
  if (ttsStatusRequest.error) return show('settings.tts.status.unreadable', 'warning', ttsStatusRequest.error)
  if (genie && snapshot?.inference_running) return show('settings.tts.status.synthesizing')
  if (genie && snapshot?.warmup_done) return show('settings.tts.status.ready', 'success')
  if (genie && snapshot?.available) return show('settings.tts.status.loaded', 'success')
  return show('settings.tts.status.unread')
})

const themeOptions = computed(() => [
  { label: t('settings.theme.light'), value: 'light' },
  { label: t('settings.theme.dark'), value: 'dark' },
  { label: t('settings.theme.system'), value: 'system' },
])

const languageOptions = computed(() => supportedLocales.map((value) => ({ value, label: localeLabel(value) })))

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
  isActive: () => isActive(),
  isUnmounted: () => isUnmounted(),
  isSectionVisible: (section) => isSectionVisible(section),
})

const retryFailedRuntime = async () => {
  const targets = Object.fromEntries(Object.entries(runtimeReload.value?.sections ?? {})
    .filter(([, status]) => status.state === 'failed' || status.state === 'unavailable')
    .map(([section, status]) => [section, status.target_revision]))
  if (!Object.keys(targets).length) return
  await retryRuntimeApplication(targets)
  if (runtimeRetryRequest.error) ElMessage.error(t('settings.status.runtimeRetryFailed'))
}

const {
  adminCollapseNames, settingsMetadata, settingsHistory, rollbackSteps,
  lookupKey, lookupResult, setKey, setValueJson, setValueMode, deleteKey, keyOperation, keyError,
  loadSettingsAdmin, rollbackSettings, clearSettingsHistory, readSettingKey, writeSettingKey, resetSettingKey,
} = useSettingsAdmin({
  settings, settingsRequest, loadSettings, storeState: settingsStore.state,
  saveOwner, captureFormDraft, hydratePreservingDraft,
  beginSettingsMutation, finishSettingsMutation, recordSettingsSaved, refreshRuntimeApplication,
  isCredentialKey, isSensitiveDeleting, setSensitiveDeleting, removeQueuedCredential, publishCredentialDeletion,
  isAdminSectionVisible: () => isSectionVisible('admin'),
})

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
      break
    case 'resources':
      await refreshResourcePanel()
      break
    case 'system':
      await inputBindingsStore.load()
      break
    case 'admin':
      if (adminCollapseNames.value.includes('metadata')) await loadSettingsAdmin()
      break
    case 'svc':
      await refreshRuntimeApplication()
      break
  }
}

const {
  activeSection, selectSection, isActive, isUnmounted, isSectionVisible,
  refreshActivatedSettings, refreshActiveSection, handleResourceProgressVisibility,
} = useSettingsPanelLifecycle({
  route, settings, settingsRequest, loadSettings, captureFormDraft, hydratePreservingDraft,
  saveInFlight, notifySaveIdle, waitForSaveIdle, refreshSettingsSection, refreshRuntimeApplication,
  scheduleRuntimeStatusPoll, stopRuntimeStatusPoll,
  stopResourceProgressPolling, stopLlmModelDiscoveryTimer, invalidateLlmModelDiscovery,
})
watch(activeSection, (section) => {
  if (section !== 'voice') clearTtsPreview()
}, { flush: 'sync' })
onDeactivated(clearTtsPreview)
onBeforeUnmount(clearTtsPreview)
const retrySettingsLoad = async () => {
  await refreshActivatedSettings()
  await refreshActiveSection()
}
void refreshActiveSection
void handleResourceProgressVisibility

watch(() => form.tts.provider, (provider) => {
  if (provider === 'genie-tts' && isSectionVisible('voice')) void loadGenieCharacters()
})

watch([genieWarmupPolls, genieWarming, activeSection, () => ttsStatusRequest.loading, () => ttsStatusRequest.error], (_, __, onCleanup) => {
  if (!genieWarmupPolls.value || !genieWarming.value || !isSectionVisible('voice') || ttsStatusRequest.loading || ttsStatusRequest.error) return
  const timer = setTimeout(() => {
    if (!isSectionVisible('voice')) return
    genieWarmupPolls.value--
    void loadTtsStatus()
  }, 2000)
  onCleanup(() => clearTimeout(timer))
})

watch(currentLocale, (value) => {
  form.system.language = value
})

</script>

<style scoped src="./SettingsPanel.css"></style>
