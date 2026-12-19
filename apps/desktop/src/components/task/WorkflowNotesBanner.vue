<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import { TriangleAlert } from 'lucide-vue-next';

/**
 * What to know about a workflow's sub-workflow steps (Core's WorkflowNotes): a workflow it
 * calls that was changed here, is gone, or no longer takes what the step passes it.
 */
export type WorkflowNote =
  | {
      kind: 'modified_child';
      step: string;
      stepIdentifier?: string;
      child: { identifier: string; name: string };
    }
  | {
      kind: 'missing_child';
      step: string;
      stepIdentifier?: string;
      name: string;
      hub?: string;
      inTrash?: true;
    }
  | {
      kind: 'child_contract';
      step: string;
      stepIdentifier?: string;
      child: { identifier: string; name: string };
      issues: { kind: string; name: string }[];
    };

defineProps<{ notes?: WorkflowNote[] | null }>();

const { t } = useI18n();

const issuesText = (note: Extract<WorkflowNote, { kind: 'child_contract' }>) =>
  note.issues
    .map((issue) => t(`hub.review.issue.${issue.kind}`, { name: issue.name }))
    .join(', ');
</script>

<template>
  <div
    v-if="notes?.length"
    class="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
    data-testid="workflow-notes"
  >
    <TriangleAlert
      class="size-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400"
    />
    <ul class="m-0 p-0 list-none space-y-1 min-w-0">
      <li v-for="(note, index) in notes" :key="index" class="break-words">
        <template v-if="note.kind === 'modified_child'">
          {{ t('workflowNotes.modifiedBefore') }}
          <RouterLink
            :to="`/tasks/${note.child.identifier}`"
            class="font-medium hover:underline"
            >{{ note.child.name }}</RouterLink>.
          {{ t('workflowNotes.modifiedAfter') }}
        </template>
        <template v-else-if="note.kind === 'missing_child'">
          {{
            t(
              note.inTrash
                ? 'workflowNotes.missingInTrash'
                : 'workflowNotes.missing',
              {
                step: note.step,
                name: note.name,
              }
            )
          }}
        </template>
        <template v-else>
          {{ t('workflowNotes.contractBefore', { step: note.step }) }}
          <RouterLink
            :to="`/tasks/${note.child.identifier}`"
            class="font-medium hover:underline"
            >{{ note.child.name }}</RouterLink>:
          {{ issuesText(note) }}
        </template>
      </li>
    </ul>
  </div>
</template>
