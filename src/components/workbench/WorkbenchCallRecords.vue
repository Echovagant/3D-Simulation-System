<template>
  <div class="wb-call-records" data-testid="wb-call-records">
    <template v-if="records.length > 0">
      <!-- 每条记录两行：行号与成败耗时 / 哪家哪个模型与用量 -->
      <dl
        v-for="record in records"
        :key="record.id"
        class="wb-call-record"
        :class="{ failed: !record.ok }"
      >
        <template v-for="line in callRecordLines(record)" :key="line.label">
          <dt>{{ line.label }}</dt>
          <dd>{{ line.value }}</dd>
        </template>
      </dl>
      <p v-if="missing > 0" class="wb-call-note">另有 {{ missing }} 条记录查不到。</p>
    </template>
    <p v-else-if="error" class="wb-call-note">
      {{ error }}
      <button type="button" class="wb-call-retry" @click="load">重试</button>
    </p>
    <p v-else-if="settled" class="wb-call-note">这几条调用记录已经不在了。</p>
    <p v-else class="wb-call-note">读取调用记录…</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ApiError, isApiUnavailable } from '@/services/api/client'
import { listLlmCalls, type LlmCallRecord } from '@/services/api/llm'
import { callRecordLines } from '@/services/gym/stepTrace'
import { useLlmStore } from '@/stores/llmStore'

/**
 * 一步对应的托管调用记录：按行号取回来，列成「哪次、成败、耗时、哪家哪个模型」。
 *
 * 这一小份数据由它自己拉（步详情本身不拉）。记录写下后不会再变，
 * 所以只在行号变了的时候重新取。
 */
const props = defineProps<{
  /** 这一步对应的调用记录行号（写在审计行的来源里） */
  ids: number[]
}>()

const llmStore = useLlmStore()
const records = ref<LlmCallRecord[]>([])
const error = ref('')
const settled = ref(false)

/* 行号变了或组件已卸载时，上一次还没回来的应答不再作数 */
let requestNo = 0

const load = async (): Promise<void> => {
  if (props.ids.length === 0) return
  const no = ++requestNo
  records.value = []
  error.value = ''
  settled.value = false
  try {
    const rows = await listLlmCalls(llmStore.ownerToken, props.ids)
    if (no !== requestNo) return
    records.value = rows
  } catch (err) {
    if (no !== requestNo) return
    error.value = describeError(err)
  } finally {
    if (no === requestNo) settled.value = true
  }
}

/** 读不到的原因：后端不在与后端拒答分开说 */
const describeError = (err: unknown): string => {
  if (isApiUnavailable(err)) return '调用记录暂时读不到：后端不可达。'
  if (err instanceof ApiError) return `调用记录读不到：${err.message}`
  return '调用记录读不到。'
}

/* 要的行号里有几条没回来（不是自己的、或者已经不存在） */
const missing = computed(() =>
  settled.value && !error.value ? Math.max(0, props.ids.length - records.value.length) : 0,
)

watch(
  () => props.ids.join(','),
  () => {
    void load()
  },
  { immediate: true },
)
</script>

<style scoped>
.wb-call-records {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-left: 4px;
  padding-left: 8px;
  border-left: 1px solid var(--border-subtle);
}

.wb-call-record {
  margin: 0;
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px 10px;
}

.wb-call-record dt {
  color: var(--text-3);
}

.wb-call-record dd {
  margin: 0;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text-1);
  overflow-wrap: anywhere;
}

/* 失败的那次只把状态一行标红，下一行的「哪家哪个模型」照常 */
.wb-call-record.failed dd:first-of-type {
  color: var(--danger);
}

.wb-call-note {
  margin: 0;
  font-size: 12px;
  color: var(--text-3);
}

.wb-call-retry {
  margin-left: 6px;
  padding: 1px 8px;
  background: transparent;
  color: var(--text-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 12px;
  cursor: pointer;
}

.wb-call-retry:hover {
  color: var(--text-1);
  border-color: var(--border-strong);
}
</style>
