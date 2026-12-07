<template>
  <!-- 批量评测升为页面级：有独立 URL（/ai-lab/evaluation），不再是弹窗。
       复用同一个组件（page 模式）：套件编排、提交后端任务、轮询与结果全部保留 -->
  <BatchEvaluationDialog page @close="onClose" />
</template>

<script setup lang="ts">
import { useRouter } from 'vue-router'
import BatchEvaluationDialog from '@/components/workbench/BatchEvaluationDialog.vue'

const router = useRouter()

/** 点「关闭」= 回到评测审计工作台（弹窗里的关闭语义在页面里就是返回） */
const onClose = (): void => {
  router.push('/ai-lab/workbench')
}
</script>