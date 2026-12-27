import { computed, ref, watch } from "vue";
import { curatedSkillRecommendations } from "../skillRecommendations";
import { useImportedSkills } from "../composables/useImportedSkills";
import type { ImportedSkillCatalogItem } from "../importedSkillFormat";
import { mergeSkillCatalogItems } from "../skillCatalogProjection";
import {
  canDeleteFilteredImportedSkills,
  filterImportedSkillItems,
  filterSkillCatalogItems,
} from "../skillCatalogProjection";
import type { ToolPanelRequests } from "./useToolPanelRequests";

export function useToolPanelSkills(requests: ToolPanelRequests) {
  const { beginListRead, listSucceeded, listFailed } = requests;
  type SkillCategoryFilter = "all" | string;

  const skillSearchText = ref("");

  const skillCategoryFilter = ref<SkillCategoryFilter>("all");

  const skillImportInput = ref<HTMLInputElement | null>(null);

  const importedSkillItems = ref<ImportedSkillCatalogItem[]>([]);

  const selectedSkillIds = ref(new Set<string>());

  const loadingImportedSkills = ref(false);

  const savingImportedSkills = ref(false);

  const importedSkillStorageError = ref("");

  const importedSkillBackendReady = ref(false);

  const normalizedSkillSearch = computed(() =>
    skillSearchText.value.trim().toLowerCase(),
  );

  const allSkillItems = computed<ImportedSkillCatalogItem[]>(() =>
    mergeSkillCatalogItems(
      curatedSkillRecommendations,
      importedSkillItems.value,
    ),
  );

  const filteredSkillItems = computed(() =>
    filterSkillCatalogItems(allSkillItems.value, {
      query: normalizedSkillSearch.value,
      category: skillCategoryFilter.value,
    }),
  );

  const hasActiveSkillFilter = computed(
    () =>
      Boolean(normalizedSkillSearch.value) ||
      skillCategoryFilter.value !== "all",
  );

  const filteredImportedSkillItems = computed(() =>
    filterImportedSkillItems(filteredSkillItems.value),
  );

  const filteredImportedSkillIds = computed(() =>
    filteredImportedSkillItems.value.map((skill) => skill.id),
  );

  const canDeleteFilteredSkills = computed(() =>
    canDeleteFilteredImportedSkills(
      hasActiveSkillFilter.value,
      filteredSkillItems.value,
    ),
  );

  const {
    openSkillImport,
    handleSkillFileImport,
    removeImportedSkill,
    loadImportedSkills,
    toggleSkillSelection,
    toggleFilteredSkillSelection,
    selectFilteredImportedSkills,
    clearSkillSelection,
    deleteSelectedSkills,
    deleteFilteredImportedSkills,
    pruneSelectedSkillIds,
  } = useImportedSkills({
    skillImportInput,
    importedSkillItems,
    selectedSkillIds,
    loadingImportedSkills,
    savingImportedSkills,
    importedSkillStorageError,
    importedSkillBackendReady,
    hasActiveSkillFilter,
    filteredImportedSkillIds,
    canDeleteFilteredSkills,
    beginListRead,
    listSucceeded,
    listFailed,
  });

  watch(importedSkillItems, pruneSelectedSkillIds);

  function pause() {
    loadingImportedSkills.value = false;
  }
  return {
    skillSearchText,
    skillCategoryFilter,
    skillImportInput,
    importedSkillItems,
    selectedSkillIds,
    loadingImportedSkills,
    savingImportedSkills,
    importedSkillStorageError,
    importedSkillBackendReady,
    allSkillItems,
    filteredSkillItems,
    filteredImportedSkillItems,
    hasActiveSkillFilter,
    canDeleteFilteredSkills,
    openSkillImport,
    handleSkillFileImport,
    removeImportedSkill,
    toggleSkillSelection,
    toggleFilteredSkillSelection,
    selectFilteredImportedSkills,
    clearSkillSelection,
    deleteSelectedSkills,
    deleteFilteredImportedSkills,
    loadImportedSkills,
    pause,
  };
}
