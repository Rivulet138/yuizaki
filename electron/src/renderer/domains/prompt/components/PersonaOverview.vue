<template>
  <aside
    class="persona-inspector"
    :aria-label="t('promptPanel.persona.configurationOverview')"
  >
    <header>
      <h3>{{ t("promptPanel.persona.overview") }}</h3>
      <span>{{ modeLabel }}</span>
    </header>
    <dl>
      <div v-for="item in characterChecks" :key="item.label">
        <dt>{{ item.label }}</dt>
        <dd :class="{ 'is-empty': !item.ok }">{{ item.value }}</dd>
      </div>
      <div>
        <dt>{{ t("promptPanel.persona.lorebook") }}</dt>
        <dd>
          {{
            context.worldBook.enabled
              ? enabledWorldEntries
              : t("promptPanel.world.filterDisabled")
          }}
        </dd>
      </div>
    </dl>
    <div v-if="greetingReference" class="greeting-reference">
      <strong>{{ t("promptPanel.persona.greetingReference") }}</strong>
      <p>{{ greetingReference }}</p>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { t } from "@/i18n";
import type { WorkspaceContext } from "../../../../shared/workspace";
import { getRoleCardGreeting } from "../character-card";

const { context } = defineProps<{ context: WorkspaceContext }>();

const roleCard = computed(() => context.roleCard);
const greetingReference = computed(() => getRoleCardGreeting(roleCard.value));
const modeLabel = computed(() =>
  t(`promptPanel.mode.${context.promptMode || "auto"}`),
);
const enabledWorldEntries = computed(
  () =>
    context.worldBook.entries.filter(
      (entry) => entry.enabled,
    ).length,
);
const roleFields = computed(() => [
  {
    label: t("promptPanel.persona.name"),
    value: roleCard.value.name,
  },
  {
    label: t("promptPanel.persona.identity"),
    value: roleCard.value.description || "",
  },
  {
    label: t("promptPanel.persona.personality"),
    value: roleCard.value.personality,
  },
  {
    label: t("promptPanel.persona.scenario"),
    value: roleCard.value.scenario,
  },
  {
    label: t("promptPanel.persona.voice"),
    value: roleCard.value.instructions,
  },
  {
    label: t("promptPanel.persona.examples"),
    value: roleCard.value.exampleDialogue || "",
  },
]);
const characterChecks = computed(() => [
  {
    label: t("promptPanel.persona.characterCard"),
    value: roleCard.value.enabled
      ? t("promptPanel.world.filterEnabled")
      : t("promptPanel.world.filterDisabled"),
    ok: roleCard.value.enabled,
  },
  ...roleFields.value.map((field) => ({
    label: field.label,
    value: field.value.trim()
      ? `${field.value.length}`
      : t("promptPanel.persona.empty"),
    ok: Boolean(field.value.trim()),
  })),
]);
</script>

<style scoped>
.persona-inspector {
  position: sticky;
  top: 0;
  padding: 18px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-raised);
  min-width: 0;
}
.persona-inspector header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.persona-inspector h3 {
  margin: 0;
  font-size: 14px;
  color: var(--yui-text);
}
.persona-inspector header > span {
  font-size: 12px;
  color: var(--yui-accent);
}
.persona-inspector dl {
  margin: 18px 0;
  display: grid;
  gap: 13px;
  font-size: 12px;
}
.persona-inspector dl > div {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.persona-inspector dt {
  color: var(--yui-muted);
}
.persona-inspector dd {
  margin: 0;
  color: var(--yui-text);
  font-variant-numeric: tabular-nums;
}
.persona-inspector dd.is-empty {
  color: var(--yui-muted);
}
.greeting-reference {
  border-top: 1px solid var(--yui-border);
  padding-top: 16px;
  margin-bottom: 16px;
  font-size: 12px;
}
.greeting-reference p {
  line-height: 1.7;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
@media (max-width: 1180px) {
  .persona-inspector {
    position: static;
  }
  .persona-inspector dl {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    column-gap: 24px;
  }
}
@media (max-width: 760px) {
  .persona-inspector dl {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
