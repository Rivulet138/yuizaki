<template>
  <section class="merged-deploy-section" aria-labelledby="merged-deploy-title">
    <div class="merged-deploy-heading">
      <div>
        <strong id="merged-deploy-title">{{ t('navigation.deploy.title') }}</strong>
        <span>{{ t('navigation.deploy.desc') }}</span>
      </div>
    </div>
    <DeployPanel embedded />
  </section>
</template>

<script setup lang="ts">
import DeployPanel from '@/domains/deploy/views/DeployPanel.vue'
import { t } from '@/i18n'
</script>

<style scoped>
.merged-deploy-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 24px;
  padding-top: 20px;
  border-top: 1px solid var(--yui-border);
}

.merged-deploy-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.merged-deploy-heading > div {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.merged-deploy-heading strong {
  color: var(--yui-text);
  font-size: 16px;
}

.merged-deploy-heading span {
  color: var(--yui-muted);
  font-size: 12px;
}
</style>
