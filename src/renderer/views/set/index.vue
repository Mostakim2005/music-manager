<template>
  <div class="h-full w-full bg-white dark:bg-black transition-colors duration-500 flex flex-col">
    <div
      class="flex-shrink-0 border-b border-gray-100 dark:border-gray-800 bg-white dark:bg-black z-10 page-padding pt-6 pb-2"
    >
      <div class="flex flex-wrap items-center justify-between gap-3 mb-5">
        <h1 class="text-2xl md:text-3xl font-bold text-neutral-900 dark:text-white">
          {{ t('common.settings') }}
        </h1>
        <div class="w-full sm:w-72">
          <n-input
            v-model:value="settingsSearchQuery"
            clearable
            round
            size="medium"
            placeholder="Search all settings..."
          >
            <template #prefix>
              <i class="ri-search-line text-neutral-400" />
            </template>
          </n-input>
        </div>
      </div>

      <n-scrollbar x-scrollable class="w-full">
        <div role="tablist" class="flex items-center pl-2 pb-2 whitespace-nowrap">
          <button
            v-for="section in navSections"
            :key="section.id"
            type="button"
            role="tab"
            :aria-selected="currentSection === section.id"
            class="py-1.5 px-4 mr-3 inline-block rounded-full cursor-pointer transition-all duration-300 text-sm font-medium select-none border-0"
            :class="
              currentSection === section.id
                ? 'bg-primary text-white shadow-lg shadow-primary/25 scale-105'
                : 'bg-gray-100 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 hover:bg-gray-200 dark:hover:bg-neutral-800 hover:text-neutral-900 dark:hover:text-white'
            "
            @click="currentSection = section.id"
          >
            {{ section.title }}
          </button>
        </div>
      </n-scrollbar>
    </div>

    <n-scrollbar class="flex-1">
      <div class="w-full mx-auto pb-32 pt-6 page-padding">
        <div v-show="isSearchingSettings || currentSection === 'basic'" class="animate-fade-in">
          <basic-tab />
        </div>

        <div v-show="isSearchingSettings || currentSection === 'playback'" class="animate-fade-in">
          <playback-tab />
        </div>

        <div
          v-show="(isSearchingSettings && isElectron) || currentSection === 'application'"
          class="animate-fade-in"
        >
          <application-tab />
        </div>

        <div
          v-show="(isSearchingSettings && isElectron) || currentSection === 'network'"
          class="animate-fade-in"
        >
          <network-tab />
        </div>

        <div
          v-show="(isSearchingSettings && isElectron) || currentSection === 'system'"
          class="animate-fade-in"
        >
          <system-tab />
        </div>

        <div v-show="isSearchingSettings || currentSection === 'about'" class="animate-fade-in">
          <about-tab />
        </div>

        <div class="h-20"></div>
        <play-bottom />
      </div>
    </n-scrollbar>
  </div>
</template>

<script setup lang="ts">
import { useDebounceFn } from '@vueuse/core';
import { useDialog, useMessage } from 'naive-ui';
import { computed, onMounted, onUnmounted, provide, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import PlayBottom from '@/components/common/PlayBottom.vue';
import { useSettingsStore } from '@/store/modules/settings';
import { isElectron } from '@/utils';

import config from '../../../../package.json';
import { createDefaultAppUpdateState } from '../../../shared/appUpdate';
import {
  SETTINGS_DATA_KEY,
  SETTINGS_DIALOG_KEY,
  SETTINGS_MESSAGE_KEY,
  SETTINGS_SEARCH_KEY
} from './keys';
import AboutTab from './tabs/AboutTab.vue';
import ApplicationTab from './tabs/ApplicationTab.vue';
import BasicTab from './tabs/BasicTab.vue';
import NetworkTab from './tabs/NetworkTab.vue';
import PlaybackTab from './tabs/PlaybackTab.vue';
import SystemTab from './tabs/SystemTab.vue';

const settingsStore = useSettingsStore();
const message = useMessage();
const dialog = useDialog();
const { t } = useI18n();

const saveSettings = useDebounceFn((data) => {
  settingsStore.setSetData(data);
}, 500);

const localSetData = ref({ ...settingsStore.setData });

const setData = computed({
  get: () => localSetData.value,
  set: (newData) => {
    localSetData.value = newData;
  }
});

watch(
  () => localSetData.value,
  (newValue) => saveSettings(newValue),
  { deep: true }
);

watch(
  () => settingsStore.setData,
  (newValue) => {
    if (JSON.stringify(localSetData.value) !== JSON.stringify(newValue)) {
      localSetData.value = { ...newValue };
    }
  },
  { deep: true, immediate: true }
);

onUnmounted(() => {
  settingsStore.setSetData(localSetData.value);
});

const settingsSearchQuery = ref('');
const isSearchingSettings = computed(() => settingsSearchQuery.value.trim().length > 0);

// ==================== Provide ====================
provide(SETTINGS_DATA_KEY, setData);
provide(SETTINGS_MESSAGE_KEY, message);
provide(SETTINGS_DIALOG_KEY, dialog);
provide(SETTINGS_SEARCH_KEY, settingsSearchQuery);

type SettingSectionConfig = {
  id: string;
  electron?: boolean;
};

const settingSections: SettingSectionConfig[] = [
  { id: 'basic' },
  { id: 'playback' },
  { id: 'application', electron: true },
  { id: 'network', electron: true },
  { id: 'system', electron: true },
  { id: 'about' }
];

const navSections = computed(() => {
  return settingSections
    .filter((section) => !section.electron || isElectron)
    .map((section) => ({
      id: section.id,
      title: t(`settings.sections.${section.id}`)
    }));
});

const currentSection = ref('basic');

onMounted(() => {
  if (isElectron && settingsStore.appUpdateState.currentVersion === '') {
    settingsStore.setAppUpdateState(createDefaultAppUpdateState(config.version));
  }
  if (setData.value.proxyConfig) {
    // proxy form init moved to NetworkTab
  }
  if (setData.value.enableRealIP === undefined) {
    setData.value = { ...setData.value, enableRealIP: false };
  }
  if (setData.value.enableDiskCache === undefined) {
    setData.value = { ...setData.value, enableDiskCache: true };
  }
  if (!setData.value.diskCacheMaxSizeMB) {
    setData.value = { ...setData.value, diskCacheMaxSizeMB: 4096 };
  }
  if (!['lru', 'fifo'].includes(setData.value.diskCacheCleanupPolicy)) {
    setData.value = { ...setData.value, diskCacheCleanupPolicy: 'lru' };
  }
});
</script>

<style scoped>
:deep(.n-select .n-base-selection) {
  border-radius: 10px;
}

.animate-fade-in {
  animation: fadeIn 0.3s ease-out;
}

@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
</style>
