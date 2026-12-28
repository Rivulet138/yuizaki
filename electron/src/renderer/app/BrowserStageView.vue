<template>
  <div class="browser-stage" :style="stageStyle">
    <div class="stage-content">
      <main
        ref="mainEl"
        class="stage-main"
        :style="layoutStyle"
      >
        <aside class="stage-window stage-chat-window" :aria-label="t('chat.title')">
          <header class="stage-window-header">
            <strong>{{ t("chat.title") }}</strong>
          </header>
          <slot name="status" />
          <div class="stage-window-body chat-mode">
            <router-view v-slot="{ Component, route }"
              ><component
                :is="Component"
                v-if="Component && route.name === 'chat'"
                class="stage-route-component"
            /></router-view>
          </div>
        </aside>
        <div
          class="stage-splitter"
          role="separator"
          tabindex="0"
          aria-orientation="vertical"
          :aria-label="t('chat.stage.resize')"
          :aria-valuemin="MIN_AVATAR_WIDTH"
          :aria-valuemax="maxAvatarWidth"
          :aria-valuenow="Math.round(avatarWidth)"
          @pointerdown="startResize"
          @pointermove="resizeAvatar"
          @pointerup="finishResize"
          @pointercancel="finishResize"
          @lostpointercapture="finishResize"
          @keydown.left.prevent="setAvatarWidth(avatarWidth + 20)"
          @keydown.right.prevent="setAvatarWidth(avatarWidth - 20)"
          @keydown.home.prevent="setAvatarWidth(MIN_AVATAR_WIDTH)"
          @keydown.end.prevent="setAvatarWidth(maxAvatarWidth)"
        >
          <span></span>
        </div>
        <section class="stage-display" :aria-label="t('chat.stage.modelLabel')">
          <BrowserPetStage
            ref="petStageRef"
            @zoom-change="modelZoom = $event"
          />
          <div class="stage-scene-actions" role="group" :aria-label="t('chat.stage.controls')">
            <button
              class="stage-icon-button"
              type="button"
              :aria-label="t('chat.stage.mute')"
              :aria-pressed="muted"
              :title="t(muted ? 'chat.stage.unmute' : 'chat.stage.mute')"
              @click="togglePlaybackMute"
            >
              <el-icon aria-hidden="true"><MuteNotification v-if="muted" /><Headset v-else /></el-icon>
            </button>
            <details class="stage-model-menu" @keydown.esc="closeModelMenu" @focusout="closeModelMenuOnBlur">
              <summary
                :title="t('chat.stage.modelOptions')"
                :aria-label="t('chat.stage.modelOptions')"
              >
                <el-icon><MoreFilled /></el-icon>
              </summary>
              <div
                class="stage-display-zoom-controls"
                role="group"
                :aria-label="t('chat.stage.modelZoom')"
              >
                <span class="stage-model-menu-label">{{ t("chat.stage.modelZoom") }}</span>
                <div class="stage-model-zoom-row">
                  <button
                    class="stage-icon-button"
                    type="button"
                    :title="t('chat.stage.zoomOut')"
                    :aria-label="t('chat.stage.zoomOut')"
                    :disabled="modelZoom <= MODEL_ZOOM_MIN"
                    @click="petStageRef?.adjustZoom(-0.1)"
                  >
                    <el-icon><ZoomOut /></el-icon>
                  </button>
                  <output class="stage-model-zoom-value">{{ Math.round(modelZoom * 100) }}%</output>
                  <button
                    class="stage-icon-button"
                    type="button"
                    :title="t('chat.stage.zoomIn')"
                    :aria-label="t('chat.stage.zoomIn')"
                    :disabled="modelZoom >= MODEL_ZOOM_MAX"
                    @click="petStageRef?.adjustZoom(0.1)"
                  >
                    <el-icon><ZoomIn /></el-icon>
                  </button>
                  <button
                    class="stage-icon-button"
                    type="button"
                    :title="t('chat.stage.zoomReset')"
                    :aria-label="t('chat.stage.zoomReset')"
                    @click="petStageRef?.resetZoom()"
                  >
                    <el-icon><Refresh /></el-icon>
                  </button>
                </div>
              </div>
            </details>
          </div>
          <div class="stage-presence" role="status">
            <span
              class="stage-presence-dot"
              :class="{ active: busy || chatStore.state.isRecording }"
            ></span
            ><span>{{ statusLabel }}</span>
          </div>
        </section>
      </main>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ElIcon } from "element-plus";
import "element-plus/es/components/icon/style/css";
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from "vue";
import {
  Headset,
  MoreFilled,
  MuteNotification,
  Refresh,
  ZoomIn,
  ZoomOut,
} from "@element-plus/icons-vue";
import { useI18n } from "@/i18n";
import { useChatStore } from "@/stores/chatStore";
import { getSocketClient } from "@/net/socketClient";
import { playbackMuted as muted, togglePlaybackMute } from "@/audio/playback-mute";
import BrowserPetStage from "./BrowserPetStage.vue";

const props = defineProps<{
  currentWallpaper: string;
}>();
const { t } = useI18n();
const chatStore = useChatStore();
const realtimeConnected = getSocketClient().connected;
const mainEl = ref<HTMLElement | null>(null);
const mainWidth = ref(1000);
const preferredAvatarWidth = ref<number | null>(null);
const MIN_AVATAR_WIDTH = 220;
const WIDTH_STORAGE_KEY = "yuizaki.chat.avatar-width";
const MODEL_ZOOM_MIN = 0.7;
const MODEL_ZOOM_MAX = 1.8;
const modelZoom = ref(1);
const petStageRef = ref<{
  adjustZoom: (delta: number) => void;
  resetZoom: () => void;
} | null>(null);
const maxAvatarWidth = computed(() =>
  Math.max(MIN_AVATAR_WIDTH, Math.min(440, mainWidth.value * 0.45)),
);
const avatarWidth = computed(() =>
  Math.max(
    MIN_AVATAR_WIDTH,
    Math.min(
      maxAvatarWidth.value,
      preferredAvatarWidth.value ?? mainWidth.value * 0.3,
    ),
  ),
);
const layoutStyle = computed(() => ({
  "--stage-avatar-width": `${avatarWidth.value}px`,
}));
const stageStyle = computed(() => ({
  "--stage-wallpaper": props.currentWallpaper
    ? `url("${props.currentWallpaper}")`
    : 'url("/assets/chat-home-bg.jpg")',
}));
const busy = computed(
  () =>
    chatStore.state.isGenerating ||
    chatStore.state.isTTSPlaying ||
    chatStore.state.isSpeaking,
);
const statusLabel = computed(() => {
  if (!realtimeConnected.value)
    return t("chat.status.channelOffline");
  if (chatStore.state.isRecording) return t("chat.status.listening");
  if (chatStore.state.isTTSPlaying || chatStore.state.isSpeaking)
    return t("chat.status.playing");
  if (chatStore.state.isGenerating) return t("chat.status.thinking");
  return t("chat.stage.idle");
});
const closeModelMenu = (event: KeyboardEvent): void => {
  const menu = event.currentTarget as HTMLDetailsElement;
  if (!menu.open) return;
  event.preventDefault();
  event.stopPropagation();
  menu.open = false;
  menu.querySelector("summary")?.focus();
};
const closeModelMenuOnBlur = (event: FocusEvent): void => {
  const menu = event.currentTarget as HTMLDetailsElement;
  if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget)) menu.open = false;
};
let resizeObserver: ResizeObserver | null = null;
let dragging = false;
let active = false;
const setAvatarWidth = (width: number): void => {
  preferredAvatarWidth.value = Math.max(
    MIN_AVATAR_WIDTH,
    Math.min(maxAvatarWidth.value, width),
  );
  try {
    localStorage.setItem(WIDTH_STORAGE_KEY, String(preferredAvatarWidth.value));
  } catch {
    /* Resizing remains available when browser storage is disabled. */
  }
};
const startResize = (event: PointerEvent): void => {
  if (event.button !== 0) return;
  dragging = true;
  const target = event.currentTarget as HTMLElement;
  target.setPointerCapture(event.pointerId);
  event.preventDefault();
};
const resizeAvatar = (event: PointerEvent): void => {
  if (!dragging || !mainEl.value) return;
  preferredAvatarWidth.value = Math.max(
    MIN_AVATAR_WIDTH,
    Math.min(
      maxAvatarWidth.value,
      mainEl.value.getBoundingClientRect().right - event.clientX,
    ),
  );
};
const finishResize = (): void => {
  if (!dragging) return;
  dragging = false;
  setAvatarWidth(avatarWidth.value);
};
onMounted(() => {
  try {
    const stored = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
    if (Number.isFinite(stored) && stored >= MIN_AVATAR_WIDTH)
      preferredAvatarWidth.value = stored;
  } catch {
    /* Use the default split when storage is unavailable. */
  }
  resizeObserver = new ResizeObserver(([entry]) => {
    if (active && entry && entry.contentRect.width > 0)
      mainWidth.value = entry.contentRect.width;
  });
  activateStage();
});
const activateStage = (): void => {
  if (active) return;
  active = true;
  void nextTick(() => {
    if (!active || !mainEl.value) return;
    const width = mainEl.value.clientWidth;
    if (width > 0) mainWidth.value = width;
    resizeObserver?.observe(mainEl.value);
  });
};
const deactivateStage = (): void => {
  active = false;
  dragging = false;
  resizeObserver?.disconnect();
};
onActivated(activateStage);
onDeactivated(deactivateStage);
onBeforeUnmount(deactivateStage);
</script>

<style scoped>
.stage-display,
.stage-window,
.stage-window-header,
.stage-icon-button {
  box-sizing: border-box;
}
.browser-stage {
  position: relative;
  display: flex;
  isolation: isolate;
  width: 100%;
  height: 100%;
  overflow: hidden;
  color: var(--yui-text);
  --stage-border: var(--yui-border);
  --stage-chrome-surface: rgba(255, 255, 255, 0.74);
  --stage-window-surface: var(--yui-chat-surface, #fff);
}
:global(:root[data-theme="dark"] .browser-stage) {
  --stage-chrome-surface: rgba(15, 23, 42, 0.86);
}
.browser-stage::before {
  position: absolute;
  inset: 0;
  z-index: 0;
  content: "";
  background: #edf2f7 var(--stage-wallpaper) center / cover no-repeat;
}
.stage-content {
  position: relative;
  z-index: 1;
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
}
.stage-main {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 16px var(--stage-avatar-width);
  grid-template-areas: "chat splitter model";
  flex: 1;
  min-width: 0;
  min-height: 0;
  margin: 16px;
}
.stage-display {
  grid-area: model;
  position: relative;
  display: flex;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  isolation: isolate;
  border: 1px solid var(--stage-border);
  border-radius: 16px;
  background: #edf2f7 url("/assets/echobot-reference-bg.jpg") center / cover
    no-repeat;
}
.stage-scene-actions {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 4;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--stage-border);
  border-radius: 12px;
  background: var(--stage-chrome-surface);
  backdrop-filter: blur(10px);
}
.stage-model-menu {
  position: relative;
}
.stage-model-menu summary {
  display: grid;
  width: 32px;
  height: 32px;
  place-items: center;
  list-style: none;
  cursor: pointer;
  border-radius: 8px;
  color: var(--yui-text);
}
.stage-model-menu summary::-webkit-details-marker {
  display: none;
}
.stage-display-zoom-controls {
  position: absolute;
  top: 40px;
  right: -3px;
  display: grid;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--stage-border);
  border-radius: 10px;
  background: var(--stage-window-surface);
  box-shadow: var(--yui-shadow-card);
}
.stage-model-menu-label {
  color: var(--yui-muted);
  font-size: 12px;
}
.stage-model-zoom-row {
  display: flex;
  align-items: center;
  gap: 4px;
}
.stage-model-zoom-value {
  min-width: 3.5em;
  text-align: center;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.stage-icon-button {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  width: 32px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  color: var(--yui-text);
  background: transparent;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.stage-icon-button:hover:not(:disabled),
.stage-icon-button[aria-pressed="true"],
.stage-model-menu summary:hover,
.stage-model-menu[open] > summary {
  background: var(--yui-surface-raised);
}
.stage-icon-button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.stage-icon-button:focus-visible,
summary:focus-visible,
.stage-splitter:focus-visible {
  outline: 2px solid var(--yui-accent, #477aab);
  outline-offset: 3px;
}
.stage-presence {
  position: absolute;
  bottom: 16px;
  left: 50%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 12px;
  transform: translateX(-50%);
  white-space: nowrap;
  border: 1px solid var(--stage-border);
  border-radius: 20px;
  color: var(--yui-text);
  background: var(--stage-chrome-surface);
  font-size: 12px;
}
.stage-presence-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--yui-muted);
}
.stage-presence-dot.active {
  background: var(--yui-accent, #477aab);
}
.stage-splitter {
  grid-area: splitter;
  display: grid;
  place-items: center;
  cursor: col-resize;
  touch-action: none;
  border-radius: 6px;
}
.stage-splitter span {
  width: 3px;
  height: 36px;
  border-radius: 3px;
  background: var(--yui-border-strong);
}
.stage-splitter:hover span,
.stage-splitter:focus-visible span {
  background: var(--yui-accent, #477aab);
}
.stage-window {
  grid-area: chat;
  position: relative;
  z-index: 3;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--stage-border);
  border-radius: 16px;
  color: var(--yui-text);
  background: var(--stage-window-surface);
  box-shadow: 0 4px 20px rgba(15, 23, 42, 0.06);
}
.stage-window-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 52px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--stage-border);
  background: transparent;
}
.stage-window-header strong {
  font-size: 14px;
  font-weight: 600;
}
.stage-window-body {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: transparent;
}
.stage-route-component {
  width: 100%;
  height: 100%;
}
.stage-window-body :deep(.chat-workspace) {
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}
.stage-window-body :deep(.session-rail-pane) {
  background: var(--yui-surface);
}
@media (max-width: 860px) {
  .stage-main {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: 170px minmax(0, 1fr);
    grid-template-areas: "model" "chat";
    gap: 10px;
    margin: 10px;
  }
  .stage-splitter {
    display: none;
  }
  .stage-display,
  .stage-window {
    border-radius: 12px;
  }
  .stage-presence {
    left: auto;
    right: 12px;
    bottom: 12px;
    transform: none;
  }
  .stage-window-header {
    padding: 8px 12px;
  }
}
@media (max-width: 860px) and (max-height: 640px) {
  .stage-main {
    grid-template-rows: 110px minmax(0, 1fr);
  }
  .stage-display-zoom-controls {
    top: 0;
    right: calc(200% + 12px);
  }
}
</style>
