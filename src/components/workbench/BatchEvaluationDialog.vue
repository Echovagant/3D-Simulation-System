<template>
  <div :class="page ? 'bev-page' : 'bev-backdrop'" @click.self="close">
    <div
      class="bev-dialog"
      :class="{ 'bev-dialog-page': page }"
      role="dialog"
      aria-modal="true"
      aria-label="批量评测"
    >
      <header class="bev-header">
        <div class="bev-header-text">
          <h3 class="bev-title">批量评测</h3>
          <p class="bev-subtitle">
            提交到后端任务执行 → 轮询进度 → 取结果；关掉弹窗任务照常继续，结果可导出 JSON / CSV。
          </p>
        </div>
        <button type="button" class="bev-close" aria-label="关闭" @click="close">×</button>
      </header>

      <div class="bev-body">
        <!-- 左：套件列表与导入导出 -->
        <aside class="bev-suites">
          <h4 class="bev-section-title">任务套件</h4>

          <input
            v-model="newSuiteName"
            class="bev-input"
            type="text"
            placeholder="新套件名称"
            aria-label="新套件名称"
          />
          <button
            type="button"
            class="bev-new-suite-btn"
            :disabled="!currentScene"
            :title="currentScene ? '把当前会话场景内嵌成第一个任务' : '没有当前会话场景'"
            @click="onCreateSuite"
          >
            用当前会话场景新建套件
          </button>
          <p v-if="!currentScene" class="bev-hint">
            当前没有会话场景：先在会话面板建一个会话，建会话时的场景 JSON 会被套件内嵌。
          </p>

          <div class="bev-actions">
            <button type="button" class="bev-mini-btn" @click="triggerImport">导入 JSON</button>
            <button type="button" class="bev-mini-btn" :disabled="!currentSuite" @click="exportSuiteJson">
              导出 JSON
            </button>
            <input
              ref="importInput"
              class="bev-file-input"
              type="file"
              accept=".json,application/json"
              @change="onImportFile"
            />
          </div>
          <p v-if="localError" class="bev-error">{{ localError }}</p>

          <ul class="bev-suite-list">
            <li v-if="evaluation.suites.length === 0" class="bev-empty">还没有任务套件。</li>
            <li v-for="suite in evaluation.suites" :key="suite.id">
              <button
                type="button"
                class="bev-suite-item"
                :class="{ active: suite.id === evaluation.currentSuiteId }"
                @click="onSelectSuite(suite.id)"
              >
                <span class="bev-suite-name">{{ suite.name }}</span>
                <span class="bev-suite-meta">{{ suite.tasks.length }} 个任务</span>
              </button>
            </li>
          </ul>

          <button
            v-if="currentSuite"
            type="button"
            class="bev-danger-btn"
            @click="onDeleteSuite"
          >
            删除当前套件
          </button>

          <p v-if="evaluation.lastError" class="bev-error">{{ evaluation.lastError }}</p>
        </aside>

        <!-- 右：任务、运行与结果 -->
        <section class="bev-main">
          <template v-if="currentSuite">
            <div class="bev-suite-head">
              <h4 class="bev-section-title">{{ currentSuite.name }}</h4>
              <span class="bev-suite-summary">
                {{ currentSuite.tasks.length }} 个任务 · 选中 {{ selectedPolicies.length }} 个策略 →
                {{ runCount }} 次运行
              </span>
            </div>

            <ul class="bev-task-list">
              <li v-if="currentSuite.tasks.length === 0" class="bev-empty">这套里还没有任务。</li>
              <li v-for="task in currentSuite.tasks" :key="task.id" class="bev-task-row">
                <div class="bev-task-main">
                  <span class="bev-task-name">{{ task.name }}</span>
                  <span class="bev-task-meta">
                    目标 ({{ formatNumber(task.target.x) }}, {{ formatNumber(task.target.z) }})
                    · 上限 {{ task.maxSteps }} 步
                    <template v-if="task.params"> · 参数已设</template>
                  </span>
                </div>
                <div class="bev-task-actions">
                  <button type="button" class="bev-mini-btn" @click="startEdit(task)">编辑</button>
                  <button
                    type="button"
                    class="bev-mini-btn danger"
                    @click="onRemoveTask(task.id)"
                  >
                    删除
                  </button>
                </div>
              </li>
            </ul>

            <button
              type="button"
              class="bev-mini-btn"
              :disabled="!currentScene"
              :title="currentScene ? '用当前会话场景追加一个任务' : '没有当前会话场景，无法新增任务'"
              @click="onAddTask"
            >
              新增任务
            </button>

            <!-- 任务编辑：目标 / 步数 / 参数，场景沿用任务里内嵌的那份 -->
            <div v-if="editingTaskId" class="bev-task-editor">
              <h5 class="bev-editor-title">编辑任务</h5>
              <div class="bev-field-row">
                <label class="bev-field">
                  名称
                  <input v-model="taskDraft.name" type="text" />
                </label>
                <label class="bev-field">
                  目标 X
                  <input v-model.number="taskDraft.targetX" type="number" step="0.5" />
                </label>
                <label class="bev-field">
                  目标 Z
                  <input v-model.number="taskDraft.targetZ" type="number" step="0.5" />
                </label>
                <label class="bev-field">
                  步数上限
                  <input v-model.number="taskDraft.maxSteps" type="number" min="1" max="10000" />
                </label>
                <label class="bev-field">
                  目标半径（米，0 = 默认）
                  <input
                    v-model.number="taskDraft.goalRadius"
                    type="number"
                    min="0"
                    step="0.1"
                    data-test="goal-radius"
                  />
                </label>
                <label class="bev-field">
                  无进展停止（步，0 = 不停）
                  <input
                    v-model.number="taskDraft.stallLimit"
                    type="number"
                    min="0"
                    step="1"
                    data-test="stall-limit"
                  />
                </label>
              </div>
              <label class="bev-field">
                物理参数 JSON（可留空；键值对由后端逐键校验）
                <textarea v-model="taskDraft.paramsJson" rows="2" spellcheck="false"></textarea>
              </label>
              <p v-if="editError" class="bev-error">{{ editError }}</p>
              <div class="bev-actions">
                <button type="button" class="bev-primary-btn" @click="saveEdit">保存</button>
                <button type="button" class="bev-mini-btn" @click="cancelEdit">取消</button>
              </div>
            </div>

            <!-- 运行区 -->
            <div class="bev-run-block">
              <h4 class="bev-section-title">运行</h4>
              <div class="bev-policy-row">
                <label class="bev-policy">
                  <input
                    type="checkbox"
                    :checked="hasPolicy('constant')"
                    @change="togglePolicy('constant')"
                  />
                  <span>恒定推力</span>
                  <small>力大小 = 力上限 × 50%</small>
                </label>
                <label class="bev-policy">
                  <input
                    type="checkbox"
                    :checked="hasPolicy('proportional')"
                    @change="togglePolicy('proportional')"
                  />
                  <span>比例控制</span>
                  <small>力大小 = min(力上限 × 80%, 距离 × 2)</small>
                </label>
                <label class="bev-policy" :class="{ disabled: !llmAvailable }">
                  <input
                    type="checkbox"
                    data-test="llm-policy"
                    :checked="hasPolicy('llm')"
                    :disabled="!llmAvailable"
                    @change="togglePolicy('llm')"
                  />
                  <span>LLM 策略</span>
                  <small>每
                    <input
                      v-model.number="decisionInterval"
                      class="bev-inline-number"
                      data-test="llm-interval"
                      type="number"
                      min="1"
                      max="20"
                      :disabled="!llmAvailable"
                      aria-label="LLM 决策间隔"
                    />
                    步决策一次</small>
                </label>
              </div>
              <p v-if="!llmAvailable" class="bev-hint" data-test="llm-unavailable">
                {{
                  llmKeyError ||
                  '先在后端托管 Key（加密保存，刷新不用重填），LLM 策略才可用。'
                }}
              </p>
              <!-- 提交前自检：Key 被口令锁住、额度用完，都在 LLM 策略旁写明原因 -->
              <p
                v-for="warning in llmPrecheckWarnings"
                :key="warning"
                class="bev-hint bev-warn"
                data-test="llm-precheck-warning"
              >
                {{ warning }}
              </p>

              <div class="bev-run-options">
                <label class="bev-field bev-field-inline">
                  并发
                  <select v-model.number="concurrency" data-test="concurrency-select">
                    <option :value="1">1（串行）</option>
                    <option :value="2">2（SQLite 建议）</option>
                    <option :value="3">3</option>
                    <option :value="4">4（上限）</option>
                  </select>
                </label>
                <p class="bev-hint">SQLite 写锁建议 ≤2；物理步仍由后端单把锁串行执行。</p>
              </div>

              <div v-if="hasPolicy('llm')" class="bev-budget" data-test="llm-budget">
                <div class="bev-budget-item">
                  <span>预计 LLM 调用</span>
                  <strong>{{ llmEstimatedCalls }} 次</strong>
                </div>
                <div class="bev-budget-item">
                  <span>预计 token</span>
                  <strong>{{ formatLargeNumber(llmEstimatedTokens) }}</strong>
                </div>
                <div class="bev-budget-item">
                  <span>整批硬上限</span>
                  <strong>240 次</strong>
                </div>
              </div>
              <p v-if="hasPolicy('llm') && budgetExceeded" class="bev-error" data-test="budget-error">
                预计调用 {{ llmEstimatedCalls }} 次，超过整批 240 次硬上限：请减少任务数或调大决策间隔（N）。
              </p>
              <p v-if="checkingBackend" class="bev-hint">正在检查后端…</p>
              <p v-else-if="backendOffline" class="bev-warn">
                后端不在，无法建 Gym 会话；套件编辑与导入导出仍可用。
              </p>

              <div class="bev-run-actions">
                <button
                  type="button"
                  class="bev-primary-btn bev-run-btn"
                  :disabled="!canRun"
                  @click="runEvaluation"
                >
                  {{ evaluation.running ? '评测中…' : '开始评测' }}
                </button>
                <button
                  v-if="evaluation.running"
                  type="button"
                  class="bev-mini-btn bev-cancel-btn"
                  data-test="cancel-btn"
                  :disabled="canceling"
                  @click="cancelEvaluation"
                >
                  {{ canceling ? '取消中…' : '取消' }}
                </button>
              </div>
              <p v-if="sessionNotice" class="bev-hint" data-test="session-notice">{{ sessionNotice }}</p>

              <div
                v-if="evaluation.running || evaluation.progress.total > 0"
                class="bev-progress"
              >
                <div class="bev-progress-bar">
                  <span :style="{ width: `${progressPercent}%` }"></span>
                </div>
                <span class="bev-progress-text">
                  {{ evaluation.progress.completed }} / {{ evaluation.progress.total }}
                  <template v-if="evaluation.progress.currentTaskName">
                    · {{ evaluation.progress.currentTaskName }}（{{
                      policyLabel(evaluation.progress.currentPolicyId)
                    }}）
                  </template>
                </span>
              </div>

              <p v-if="evaluation.running" class="bev-hint" data-test="background-hint">
                任务在后端运行，关掉弹窗不会中断评测。
              </p>

              <p v-if="runError" class="bev-error">{{ runError }}</p>
              <p v-else-if="evaluation.lastRunError" class="bev-error">
                {{ evaluation.lastRunError }}
              </p>
            </div>
          </template>

          <p v-else class="bev-empty">左侧选一套套件，或从当前会话场景新建。</p>

          <!-- 结果区 -->
          <div v-if="summary" class="bev-results">
            <div class="bev-results-head">
              <h4 class="bev-section-title">结果</h4>
              <div class="bev-actions">
                <button
                  type="button"
                  class="bev-mini-btn"
                  :disabled="evaluation.lastResults.length === 0"
                  @click="exportResultsJson"
                >
                  导出 JSON
                </button>
                <button
                  type="button"
                  class="bev-mini-btn"
                  :disabled="evaluation.lastResults.length === 0"
                  @click="exportResultsCsv"
                >
                  导出 CSV
                </button>
              </div>
            </div>

            <div class="bev-summary-cards">
              <div class="bev-card">
                <span>运行</span><strong>{{ summary.totalRuns }}</strong>
              </div>
              <div class="bev-card">
                <span>成功率<small class="bev-trend">越高越好</small></span>
                <strong>{{ formatPercent(summary.successRate) }}</strong>
              </div>
              <div class="bev-card">
                <span>平均步数</span><strong>{{ formatNumber(summary.avgSteps) }}</strong>
              </div>
              <div class="bev-card">
                <span>平均 reward<small class="bev-trend">越高越好</small></span>
                <strong>{{ formatNumber(summary.avgReward) }}</strong>
              </div>
              <div class="bev-card">
                <span>平均耗时<small class="bev-trend">越低越好</small></span>
                <strong>{{ formatDuration(summary.avgLatencyMs) }}</strong>
              </div>
              <!-- LLM 策略的成本与风险：只看成功率会被便宜但鲁莽的策略骗过去 -->
              <template v-if="llmRunStats">
                <div class="bev-card">
                  <span>LLM 调用（每次运行）<small class="bev-trend">越低越好</small></span>
                  <strong>{{ formatNumber(llmRunStats.avgCalls) }}</strong>
                </div>
                <div class="bev-card">
                  <span>token（每次运行）<small class="bev-trend">越低越好</small></span>
                  <strong>{{ formatLargeNumber(llmRunStats.avgTokens) }}</strong>
                </div>
                <div class="bev-card">
                  <span>回落率<small class="bev-trend">越低越好</small></span>
                  <strong>{{ formatPercent(llmRunStats.avgFallbackRate) }}</strong>
                </div>
                <div class="bev-card">
                  <span>被收窄的动作<small class="bev-trend">越低越好</small></span>
                  <strong>{{ llmRunStats.clampedActions }}</strong>
                </div>
                <div class="bev-card">
                  <span>预算耗尽<small class="bev-trend">越低越好</small></span>
                  <strong>{{ llmRunStats.budgetExhausted }}<small class="bev-card-unit">/ {{ llmRunStats.runs }} 次</small></strong>
                </div>
              </template>
            </div>

            <!-- 策略对比：并排指标 + Δ，再按任务拆开看差异来自哪条 -->
            <div v-if="comparison" class="bev-compare">
              <div class="bev-results-head">
                <h4 class="bev-section-title">策略对比</h4>
                <span class="bev-hint">
                  Δ = 当前策略 − 基准（{{ policyLabel(comparison.baselinePolicyId) }}）
                </span>
              </div>

              <table class="bev-table bev-compare-table">
                <thead>
                  <tr>
                    <th>指标</th>
                    <th v-for="row in comparison.policies" :key="row.policyId">
                      {{ policyLabel(row.policyId) }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="metric in compareMetrics" :key="metric.key">
                    <td>
                      {{ metric.label }}
                      <small v-if="metric.better" class="bev-trend">
                        {{ metric.better === 'higher' ? '越高越好' : '越低越好' }}
                      </small>
                    </td>
                    <td
                      v-for="(row, index) in comparison.policies"
                      :key="row.policyId"
                      class="bev-compare-cell"
                    >
                      <span>{{ metric.value(row) }}</span>
                      <span
                        v-if="index > 0 && metric.delta(row)"
                        class="bev-delta"
                        :class="metric.deltaClass(row)"
                      >
                        Δ {{ metric.delta(row) }}
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>

              <h5 class="bev-matrix-title">逐任务对比（成功 / 步数 / 错误）</h5>
              <table class="bev-table bev-matrix-table">
                <thead>
                  <tr>
                    <th>任务</th>
                    <th v-for="row in comparison.policies" :key="row.policyId">
                      {{ policyLabel(row.policyId) }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="task in comparison.matrix" :key="task.taskId">
                    <td>{{ task.taskName }}</td>
                    <td v-for="(cell, index) in task.cells" :key="index" class="bev-matrix-cell">
                      <template v-if="!cell">—</template>
                      <template v-else-if="cell.error">
                        <span class="bev-bad" :title="cell.error">错误</span>
                      </template>
                      <template v-else>
                        <span :class="cell.success ? 'bev-ok' : 'bev-bad'">
                          {{ cell.success ? '成功' : '失败' }}
                        </span>
                        <span class="bev-cell-steps">{{ cell.steps }} 步</span>
                      </template>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <table class="bev-table">
              <thead>
                <tr>
                  <th>策略</th>
                  <th>运行</th>
                  <th>成功</th>
                  <th>成功率</th>
                  <th>平均步数</th>
                  <th>平均 reward</th>
                  <th>平均耗时</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in summary.byPolicy" :key="row.policyId">
                  <td>{{ policyLabel(row.policyId) }}</td>
                  <td>{{ row.runs }}</td>
                  <td>{{ row.successes }}</td>
                  <td>{{ formatPercent(row.successRate) }}</td>
                  <td>{{ formatNumber(row.avgSteps) }}</td>
                  <td>{{ formatNumber(row.avgReward) }}</td>
                  <td>{{ formatDuration(row.avgLatencyMs) }}</td>
                </tr>
              </tbody>
            </table>

            <table class="bev-table bev-detail-table">
              <thead>
                <tr>
                  <th>任务</th>
                  <th>策略</th>
                  <th>成功</th>
                  <th>步数</th>
                  <th>reward</th>
                  <th>耗时</th>
                  <th>LLM（调用 · token · 回落）</th>
                  <th>错误</th>
                  <th>轨迹</th>
                </tr>
              </thead>
              <tbody>
                <template
                  v-for="(result, index) in evaluation.lastResults"
                  :key="`${result.taskId}-${result.policyId}-${index}`"
                >
                <tr>
                  <td>{{ result.taskName }}</td>
                  <td>{{ policyLabel(result.policyId) }}</td>
                  <td :class="{ 'bev-ok': result.success, 'bev-bad': !result.success }">
                    {{ result.success ? '是' : '否' }}
                  </td>
                  <td>{{ result.steps }}</td>
                  <td>{{ formatNumber(result.totalReward) }}</td>
                  <td>{{ formatDuration(result.wallClockMs) }}</td>
                  <td class="bev-llm-cell">
                    <template v-if="typeof result.llmCalls === 'number'">
                      {{ result.llmCalls }} 次 ·
                      {{ formatLargeNumber((result.promptTokens ?? 0) + (result.completionTokens ?? 0)) }} token ·
                      回落 {{ formatPercent(result.fallbackRate ?? 0) }}
                      <span v-if="(result.clampedActions ?? 0) > 0" class="bev-warn">
                        收窄 {{ result.clampedActions }}
                      </span>
                      <span v-if="result.budgetExhausted" class="bev-bad">预算耗尽</span>
                      <div
                        v-if="fallbackReasonsText(result)"
                        class="bev-llm-reasons"
                        data-test="fallback-reasons"
                      >
                        {{ fallbackReasonsText(result) }}
                      </div>
                    </template>
                    <template v-else>—</template>
                  </td>
                  <td class="bev-error-cell">
                    {{ result.error ?? '—' }}
                    <span v-if="result.stopReason === 'stall'" class="bev-warn" data-test="stop-reason">
                      提前停：连续无进展
                    </span>
                  </td>
                  <td class="bev-trail-cell">
                    <button
                      v-if="result.sessionId"
                      type="button"
                      class="bev-mini-btn"
                      @click="toggleTrail(result, index)"
                    >
                      {{ trailKey === trailRowKey(result, index) ? '收起轨迹' : '看轨迹' }}
                    </button>
                    <span
                      v-else
                      class="bev-hint"
                      title="这次运行的结果里没有会话 id（旧版本后端跑的），回看不了轨迹"
                    >
                      —
                    </span>
                  </td>
                </tr>
                  <!-- 逐步轨迹：会话跑完就销毁了，审计行还在后端，现拉现看 -->
                <tr v-if="trailKey === trailRowKey(result, index)">
                  <td colspan="9" class="bev-trail-panel">
                    <div class="bev-trail-actions">
                      <button
                        type="button"
                        class="bev-mini-btn"
                        data-test="replay-in-viewport"
                        @click="replayInViewport(result)"
                      >
                        在视口里回放
                      </button>
                      <span class="bev-hint">场地与快照都留在后端，会话销毁了也能点一步画一步</span>
                    </div>
                    <p v-if="trail.loading" class="bev-hint">正在拉这次运行的逐步轨迹…</p>
                    <p v-else-if="trail.error" class="bev-error">{{ trail.error }}</p>
                    <div v-else class="bev-trail-scroll">
                      <WorkbenchTrail
                        :rows="trail.logs"
                        :expanded-id="trailExpandedId"
                        :note="trailNote"
                        :older-count="trail.olderCount"
                        :older-loading="trail.olderLoading"
                        :older-error="trail.olderError"
                        :snapshot-state-of="trailSnapshotOf"
                        empty-text="这次运行一步都没有走（开局就在目标里）。"
                        @toggle="toggleTrailRow"
                        @jump="expandTrailRow"
                        @load-older="loadOlderTrail"
                        @retry-snapshot="retryTrailSnapshot"
                      />
                    </div>
                  </td>
                </tr>
                </template>
              </tbody>
            </table>

            <p class="bev-hint">
              平均值只统计无错误的运行；成功率分母包含失败运行。success = 最终距离 ≤ 0.5m
              （terminated 也可能是坠落失败，不能只看它）。
            </p>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * Agent 评测台 · 批量评测弹窗。
 *
 * 编排套件（新建 / 导入导出 / 任务增删改）、选择策略、提交后端任务并轮询，
 * 展示汇总、明细与导出。HTTP 细节在 `services/api/gymEvaluations.ts`；
 * 汇总与对比的纯计算仍在 `services/gym/evaluate.ts`。
 *
 * 任务跑在后端进程里：关掉弹窗只会停掉前端轮询，不会中断评测。
 * 后端不在时只禁用「开始评测」：套件编辑与导入导出是纯本地能力，照常可用。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import {
  compareGymEvalResults,
  serializeGymEvalResultsCsv,
  type GymPolicyComparison,
} from '@/services/gym/evaluate'
import { llmCallBudget } from '@/services/gym/llmPolicy'
import { listGymLogs, listGymSessions, type GymStepLogItem } from '@/services/api/gymWorkbench'
import { failureLabel, type StepSnapshotState } from '@/services/gym/stepTrace'
import { getLlmQuota, listLlmKeys, type LlmQuota } from '@/services/api/llm'
import { ApiError, isApiUnavailable } from '@/services/api/client'
import {
  cancelGymEvaluation,
  createGymEvaluation,
  getGymEvaluation,
  getGymEvaluationResults,
  type GymEvaluationJob,
} from '@/services/api/gymEvaluations'
import {
  useGymEvaluationStore,
  type GymEvalPolicyId,
  type GymEvalRunResult,
  type GymTask,
  type GymTaskSuite,
} from '@/stores/gymEvaluationStore'
import { useGymWorkbenchStore } from '@/stores/gymWorkbenchStore'
import WorkbenchTrail from './WorkbenchTrail.vue'
import { useLlmStore } from '@/stores/llmStore'

const props = defineProps<{
  /** 页面模式（/ai-lab/evaluation）：不再 overlay，整页铺开；缺省是弹窗 */
  page?: boolean
}>()

const emit = defineEmits<{ (e: 'close'): void }>()

/** page = true 时以独立页面铺开（/ai-lab/evaluation），不再是 overlay 弹窗 */

const page = props.page === true

const evaluation = useGymEvaluationStore()
const workbench = useGymWorkbenchStore()
const llmStore = useLlmStore()

/** 后端是否不可用（进弹窗时主动探一次） */
const backendOffline = ref(false)
const checkingBackend = ref(true)
/** 本地操作（导入失败 / 运行异常）的提示 */
const localError = ref('')
const runError = ref('')

const newSuiteName = ref('新任务套件')
const importInput = ref<HTMLInputElement | null>(null)

const currentScene = computed(() => workbench.currentScene)
const currentSuite = computed(() => evaluation.currentSuite)
const summary = computed(() => evaluation.lastSummary)

/**
 * 策略对比：只展示本次运行实际参与的策略（汇总里的 byPolicy 顺序），
 * 差值以第一个策略为基准；没有结果时为 null，整个区块不渲染。
 */
const comparison = computed(() => {
  if (!summary.value || evaluation.lastResults.length === 0) return null
  const policyIds = summary.value.byPolicy.map((row) => row.policyId)
  return compareGymEvalResults(evaluation.lastResults, policyIds)
})

const selectedPolicies = ref<GymEvalPolicyId[]>(['constant', 'proportional'])
/** LLM 每 N 步决策一次（1..20） */
const decisionInterval = ref(5)
/** 并发（后端默认 1，界面默认 2；SQLite 建议 ≤2） */
const concurrency = ref(2)
/** 取消请求已发出、等待后端把状态翻成 canceled */
const canceling = ref(false)
const sessionNotice = ref('')

/** 批量评测的会话护栏：≥24 就拒绝开跑（后端上限 32，留余量） */
const SESSION_GUARD_LIMIT = 24
/** 整批 LLM 调用硬上限 */
const LLM_BATCH_CALL_CAP = 240
/** 预算卡的 token 估算（一次决策的提示词 + 输出） */
const LLM_TOKENS_PER_CALL = 600
/** 轮询间隔（毫秒） */
const POLL_INTERVAL_MS = 1000

/** 后端密钥库里是否至少有一家配了 Key（决定 LLM 策略能不能勾） */
const llmKeysConfigured = ref(false)
/** 后端已配置 Key 的厂商 id（提交任务时只指定这些厂商） */
const llmConfiguredProviderIds = ref<string[]>([])
/** 查密钥库失败的提示（后端不可达时 LLM 策略按不可用处理） */
const llmKeyError = ref('')
/** 这些 Key 里口令加密、后端 worker 解不开的那些（提交前必须说清，不能等跑完才发现全回落） */
const llmLockedProviderIds = ref<string[]>([])
/** 今天的托管额度：剩余为 0 时 LLM 策略注定全部回落 */
const llmQuota = ref<LlmQuota | null>(null)

const llmAvailable = computed(() => llmKeysConfigured.value)

/** 提交前自检：配了 Key 也可能跑不成——Key 被口令锁住，或今天的额度已经用完 */
const llmPrecheckWarnings = computed<string[]>(() => {
  const warnings: string[] = []
  if (llmLockedProviderIds.value.length > 0) {
    warnings.push(
      `${llmLockedProviderIds.value.length} 家厂商的 Key 是口令加密的，后端评测 worker 解不开（会报「需要 passphrase」）。` +
        '要跑后端 LLM 评测：在服务端配置 BACKEND_LLM_KEY_MASTER_KEY，并重新托管这些 Key。',
    )
  }
  const quota = llmQuota.value
  if (quota && !quota.unlimited && quota.limit > 0 && quota.remaining <= 0) {
    warnings.push(
      `今天的托管调用额度已用完（每天 ${quota.limit} 次，已用 ${quota.used} 次），` +
        '现在提交 LLM 策略会全部回落为规则。',
    )
  }
  return warnings
})

const runCount = computed(
  () => (currentSuite.value?.tasks.length ?? 0) * selectedPolicies.value.length,
)

/** 预计 LLM 调用：每个任务按自己的 maxSteps 算 ceil(maxSteps / N)，单 run 封顶 60 */
const llmEstimatedCalls = computed(() => {
  if (!selectedPolicies.value.includes('llm') || !currentSuite.value) return 0
  return currentSuite.value.tasks.reduce(
    (sum, task) => sum + llmCallBudget(task.maxSteps, decisionInterval.value),
    0,
  )
})
const llmEstimatedTokens = computed(() => llmEstimatedCalls.value * LLM_TOKENS_PER_CALL)
const budgetExceeded = computed(() => llmEstimatedCalls.value > LLM_BATCH_CALL_CAP)

const canRun = computed(
  () =>
    Boolean(currentSuite.value) &&
    (currentSuite.value?.tasks.length ?? 0) > 0 &&
    selectedPolicies.value.length > 0 &&
    !evaluation.running &&
    !checkingBackend.value &&
    !backendOffline.value &&
    (!selectedPolicies.value.includes('llm') || (llmAvailable.value && !budgetExceeded.value)),
)

const progressPercent = computed(() => {
  const { completed, total } = evaluation.progress
  if (total <= 0) return 0
  return Math.min(100, Math.round((completed / total) * 100))
})

onMounted(async () => {
  // 上一个弹窗关掉时任务还在后端跑：这里只提示，不自动恢复轮询
  if (evaluation.running) {
    sessionNotice.value = '上一次批量评测任务仍在后端运行（关掉弹窗不会中断后端任务）。'
    evaluation.failRun('')
  }
  evaluation.listSuites()
  evaluation.listRuns()
  backendOffline.value = !(await workbench.refreshSessions())
  checkingBackend.value = false

  // LLM 可用性只看后端密钥库：至少一家 configured（与本地托管模式无关）
  try {
    const keys = await listLlmKeys(llmStore.ownerToken)
    llmConfiguredProviderIds.value = keys
      .filter((item) => item.configured)
      .map((item) => item.providerId)
    llmKeysConfigured.value = llmConfiguredProviderIds.value.length > 0
    llmLockedProviderIds.value = keys
      .filter((item) => item.configured && item.workerLocked)
      .map((item) => item.providerId)
    llmKeyError.value = ''
  } catch (error) {
    llmKeysConfigured.value = false
    llmConfiguredProviderIds.value = []
    llmLockedProviderIds.value = []
    llmKeyError.value = isApiUnavailable(error)
      ? '后端不可达，暂时无法确认托管 Key'
      : '读取后端 Key 状态失败，LLM 策略暂不可用'
  }

  // 提交前自检的第二项：今天的托管额度是不是已经用完（拉不到就不猜，不写假警告）
  try {
    llmQuota.value = await getLlmQuota(llmStore.ownerToken)
  } catch {
    llmQuota.value = null
  }
})

const close = (): void => {
  emit('close')
}

const hasPolicy = (id: GymEvalPolicyId): boolean => selectedPolicies.value.includes(id)

const togglePolicy = (id: GymEvalPolicyId): void => {
  if (id === 'llm' && !llmAvailable.value) return
  selectedPolicies.value = selectedPolicies.value.includes(id)
    ? selectedPolicies.value.filter((item) => item !== id)
    : [...selectedPolicies.value, id]
}

const policyLabel = (id: GymEvalPolicyId | null): string => {
  if (id === 'constant') return '恒定推力'
  if (id === 'proportional') return '比例控制'
  if (id === 'llm') return 'LLM 策略'
  return '—'
}

const formatNumber = (value: number): string => {
  if (!Number.isFinite(value)) return '—'
  return String(Math.round(value * 1000) / 1000)
}

/** 大数字（token 估算）：千位用 k 简写，避免预算卡被长数字撑破 */
const formatLargeNumber = (value: number): string => {
  if (!Number.isFinite(value)) return '—'
  if (value >= 10000) return `${(value / 1000).toFixed(1)}k`
  return String(Math.round(value))
}

const formatPercent = (value: number): string => {
  if (!Number.isFinite(value)) return '—'
  return `${(value * 100).toFixed(1)}%`
}

/** 这一 run 的回落原因：按次数从多到少写「厂商拒绝 ×5 · 已降级 ×3」；没有就空 */
const fallbackReasonsText = (result: GymEvalRunResult): string => {
  const reasons = result.fallbackReasons
  if (!reasons) return ''
  const parts = Object.entries(reasons)
    .filter(([, count]) => count > 0)
    .sort((left, right) => right[1] - left[1])
    .map(([kind, count]) => `${failureLabel(kind)} ×${count}`)
  return parts.length > 0 ? `回落原因：${parts.join(' · ')}` : ''
}

const formatDuration = (ms: number): string => {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`
}

const formatDistance = (meters: number | null): string => {
  if (meters === null || !Number.isFinite(meters)) return '—'
  return `${formatNumber(meters)} m`
}

/** 带符号的数字：+1.5 / -2 / ±0（差值展示用） */
const signedNumber = (value: number, digits = 3): string => {
  if (!Number.isFinite(value)) return '—'
  const rounded = Number(value.toFixed(digits))
  if (rounded === 0) return '±0'
  return `${rounded > 0 ? '+' : ''}${rounded}`
}

/** 成功率差值按百分点展示：+12.5% */
const signedPercent = (value: number): string => {
  if (!Number.isFinite(value)) return '—'
  const points = Math.round(value * 1000) / 10
  if (points === 0) return '±0%'
  return `${points > 0 ? '+' : ''}${points}%`
}

const signedOrDash = (value: number | null): string =>
  value === null || !Number.isFinite(value) ? '—' : signedNumber(value)

/** 差值着色只表达方向（正 / 负），不暗示哪个更好 */
const deltaClassOf = (value: number | null): string => {
  if (value === null || !Number.isFinite(value) || value === 0) return ''
  return value > 0 ? 'up' : 'down'
}

interface CompareMetric {
  key: string
  label: string
  /** 这个指标是越大越好还是越小越好；没有明确方向的留空 */
  better: 'higher' | 'lower' | null
  value: (row: GymPolicyComparison) => string
  delta: (row: GymPolicyComparison) => string
  deltaClass: (row: GymPolicyComparison) => string
}

const mean = (values: number[]): number =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0

const finiteOrZero = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0

/** 跑过 LLM 的那几次运行 */
const llmResults = computed(() =>
  evaluation.lastResults.filter((result) => typeof result.llmCalls === 'number'),
)

/** 正在回看轨迹的那一行（任务-策略-序号）；null = 都收起 */
const trailKey = ref<string | null>(null)

/** 某一次运行的逐步轨迹：先取最新的一页，更早的行等用户点「加载更早」 */
interface TrailState {
  loading: boolean
  /** 这次运行的会话 id：取更早的行、取某一步的快照都要它 */
  sessionId: string
  logs: GymStepLogItem[]
  /** 这次运行后端一共有多少行 */
  total: number
  /** 比已加载的更早的行还有多少没取 */
  olderCount: number
  olderLoading: boolean
  olderError: string
  error: string
}

const emptyTrail = (sessionId = ''): TrailState => ({
  loading: false,
  sessionId,
  logs: [],
  total: 0,
  olderCount: 0,
  olderLoading: false,
  olderError: '',
  error: '',
})
const trail = ref<TrailState>(emptyTrail())
const trailExpandedId = ref<number | null>(null)

const trailRowKey = (result: GymEvalRunResult, index: number): string =>
  `${result.taskId}-${result.policyId}-${index}`

/** 更早的行没加载时，在曲线下面写明这里是最近的多少条 */
const trailNote = computed(() => {
  const state = trail.value
  const first = state.logs[0]
  if (state.olderCount === 0 || !first) return ''
  return `共 ${state.total} 条，先显示最近的 ${state.logs.length} 条；曲线从 R${first.roundIndex}·S${first.stepIndex} 画起`
})

/** 某一行的快照取到哪一步了：快照按行号缓存在工作台 store 里 */
const trailSnapshotOf = (row: GymStepLogItem): StepSnapshotState | undefined =>
  workbench.stepSnapshotState(row.id)

/** 在 3D 视口里回放这一 run：场地与最新观测由 store 按 sessionId 取回（会话销毁也能画） */
const replayInViewport = (result: GymEvalRunResult): void => {
  if (!result.sessionId) return
  workbench.selectSession(result.sessionId)
  close()
}

/** 展开 / 收起某一次运行的逐步轨迹 */
const toggleTrail = async (result: GymEvalRunResult, index: number): Promise<void> => {
  const key = trailRowKey(result, index)
  if (trailKey.value === key) {
    trailKey.value = null
    return
  }
  if (!result.sessionId) return
  trailKey.value = key
  trailExpandedId.value = null
  trail.value = { ...emptyTrail(result.sessionId), loading: true }
  try {
    // 先取最新的一页（后端单次上限 1000 行）；这次运行更长的话，表格末尾出「加载更早」
    const page = await listGymLogs(llmStore.ownerToken, result.sessionId, { limit: 1000 })
    // 等待期间可能已经切到别的行：只认当前这一行的结果
    if (trailKey.value === key) {
      trail.value = {
        ...emptyTrail(result.sessionId),
        logs: page.items,
        total: page.total,
        olderCount: page.hasOlder ? Math.max(page.total - page.items.length, 0) : 0,
      }
    }
  } catch (caught) {
    if (trailKey.value === key) {
      trail.value = {
        ...emptyTrail(result.sessionId),
        error: `轨迹拉不到：${caught instanceof Error ? caught.message : String(caught)}`,
      }
    }
  }
}

/** 这次运行超过一页：取更早的一页接在前面 */
const loadOlderTrail = async (): Promise<void> => {
  const state = trail.value
  const oldest = state.logs[0]
  const key = trailKey.value
  if (state.loading || state.olderLoading || !oldest) return
  trail.value = { ...state, olderLoading: true, olderError: '' }
  try {
    const page = await listGymLogs(llmStore.ownerToken, state.sessionId, {
      limit: 1000,
      beforeId: oldest.id,
    })
    if (trailKey.value !== key) return
    const logs = [...page.items, ...state.logs]
    trail.value = {
      ...trail.value,
      logs,
      total: page.total,
      olderCount: page.hasOlder ? Math.max(page.total - logs.length, 0) : 0,
      olderLoading: false,
    }
  } catch (caught) {
    if (trailKey.value !== key) return
    trail.value = {
      ...trail.value,
      olderLoading: false,
      olderError: `更早的条目没取到：${caught instanceof Error ? caught.message : String(caught)}`,
    }
  }
}

/** 展开哪一行就取哪一步的快照：审计列表不带快照，看到才取 */
const loadTrailSnapshot = (id: number): void => {
  const row = trail.value.logs.find((item) => item.id === id)
  if (row) void workbench.loadStepSnapshot(trail.value.sessionId, row)
}

const toggleTrailRow = (id: number): void => {
  trailExpandedId.value = trailExpandedId.value === id ? null : id
  loadTrailSnapshot(id)
}

const expandTrailRow = (id: number): void => {
  trailExpandedId.value = id
  loadTrailSnapshot(id)
}

const retryTrailSnapshot = (id: number): void => {
  const row = trail.value.logs.find((item) => item.id === id)
  if (row) void workbench.retryStepSnapshot(trail.value.sessionId, row)
}

/** LLM 运行的成本与风险：调用、token、回落率取平均，被收窄与预算耗尽按次数合计 */
const llmRunStats = computed(() => {
  const runs = llmResults.value
  if (runs.length === 0) return null
  return {
    runs: runs.length,
    avgCalls: mean(runs.map((result) => finiteOrZero(result.llmCalls))),
    avgTokens: mean(
      runs.map((result) => finiteOrZero(result.promptTokens) + finiteOrZero(result.completionTokens)),
    ),
    avgFallbackRate: mean(runs.map((result) => finiteOrZero(result.fallbackRate))),
    clampedActions: runs.reduce((sum, result) => sum + finiteOrZero(result.clampedActions), 0),
    budgetExhausted: runs.filter((result) => result.budgetExhausted === true).length,
  }
})

/** 每个策略各自的被收窄动作（平均）与预算耗尽次数：汇总里没有这两项，按明细数 */
const llmPolicyExtras = computed(() => {
  const byPolicy = new Map<string, { clamped: number[]; exhausted: number }>()
  for (const result of llmResults.value) {
    const entry = byPolicy.get(result.policyId) ?? { clamped: [], exhausted: 0 }
    if (typeof result.clampedActions === 'number') entry.clamped.push(result.clampedActions)
    if (result.budgetExhausted === true) entry.exhausted += 1
    byPolicy.set(result.policyId, entry)
  }
  return Object.fromEntries(
    [...byPolicy].map(([policyId, entry]) => [
      policyId,
      { avgClamped: entry.clamped.length ? mean(entry.clamped) : null, exhausted: entry.exhausted },
    ]),
  )
})

/** 结果里是否真的跑过 LLM（决定对比表是否追加 LLM 行） */
const hasLlmMetrics = computed(
  () => comparison.value?.policies.some((row) => (row.llmRuns ?? 0) > 0) ?? false,
)

/** 策略对比的固定指标（顺序固定，与需求一致） */
const compareMetrics = computed<CompareMetric[]>(() => {
  const metrics: CompareMetric[] = [
    {
      key: 'runs',
      better: null,
      label: '运行数',
      value: (row) => String(row.runs),
      delta: (row) => signedNumber(row.runsDelta, 0),
      deltaClass: (row) => deltaClassOf(row.runsDelta),
    },
    {
      key: 'successRate',
      better: 'higher',
      label: '成功率',
      value: (row) => formatPercent(row.successRate),
      delta: (row) => signedPercent(row.successRateDelta),
      deltaClass: (row) => deltaClassOf(row.successRateDelta),
    },
    {
      key: 'avgSteps',
      better: null,
      label: '平均步数',
      value: (row) => formatNumber(row.avgSteps),
      delta: (row) => signedNumber(row.avgStepsDelta),
      deltaClass: (row) => deltaClassOf(row.avgStepsDelta),
    },
    {
      key: 'avgReward',
      better: 'higher',
      label: '平均 reward',
      value: (row) => formatNumber(row.avgReward),
      delta: (row) => signedNumber(row.avgRewardDelta),
      deltaClass: (row) => deltaClassOf(row.avgRewardDelta),
    },
    {
      key: 'avgFinalDistance',
      better: 'lower',
      label: '平均最终距离',
      value: (row) => formatDistance(row.avgFinalDistance),
      delta: (row) => signedOrDash(row.avgFinalDistanceDelta),
      deltaClass: (row) => deltaClassOf(row.avgFinalDistanceDelta),
    },
    {
      key: 'errors',
      better: 'lower',
      label: '错误数',
      value: (row) => String(row.errors),
      delta: (row) => signedNumber(row.errorsDelta, 0),
      deltaClass: (row) => deltaClassOf(row.errorsDelta),
    },
  ]

  // 只有真的存在 LLM 结果时才追加这几行，rule-only 对比表保持原样
  if (hasLlmMetrics.value) {
    const extras = (row: GymPolicyComparison) => llmPolicyExtras.value[row.policyId]
    metrics.push(
      {
        key: 'avgLlmCalls',
        label: 'LLM 调用数',
        better: 'lower',
        value: (row) => (typeof row.avgLlmCalls === 'number' ? formatNumber(row.avgLlmCalls) : '—'),
        delta: () => '',
        deltaClass: () => '',
      },
      {
        key: 'avgTokens',
        label: 'LLM token',
        better: 'lower',
        value: (row) => {
          if (typeof row.avgPromptTokens !== 'number') return '—'
          return formatLargeNumber((row.avgPromptTokens ?? 0) + (row.avgCompletionTokens ?? 0))
        },
        delta: () => '',
        deltaClass: () => '',
      },
      {
        key: 'avgFallbackRate',
        label: '回落率',
        better: 'lower',
        value: (row) =>
          typeof row.avgFallbackRate === 'number' ? formatPercent(row.avgFallbackRate) : '—',
        delta: () => '',
        deltaClass: () => '',
      },
      {
        key: 'avgClamped',
        label: '被收窄动作',
        better: 'lower',
        value: (row) => {
          const extra = extras(row)
          return extra?.avgClamped === null || extra === undefined ? '—' : formatNumber(extra.avgClamped)
        },
        delta: () => '',
        deltaClass: () => '',
      },
      {
        key: 'budgetExhausted',
        label: '预算耗尽',
        better: 'lower',
        value: (row) => String(extras(row)?.exhausted ?? 0),
        delta: () => '',
        deltaClass: () => '',
      },
    )
  }

  return metrics
})

/** 场景是 JSON 文档：克隆一份，避免套件与当前会话共享同一个响应式对象 */
const cloneScene = (scene: Record<string, unknown>): Record<string, unknown> => {
  try {
    return JSON.parse(JSON.stringify(scene)) as Record<string, unknown>
  } catch {
    return scene
  }
}

interface TaskDraft {
  name: string
  targetX: number
  targetZ: number
  maxSteps: number
  paramsJson: string
  /** 停损：目标半径（0 = 用后端全局默认） */
  goalRadius: number
  /** 停损：连续多少步无进展就提前停止（0 = 不启用） */
  stallLimit: number
}

const editingTaskId = ref('')
const editError = ref('')
const taskDraft = reactive<TaskDraft>({
  name: '',
  targetX: 0,
  targetZ: 0,
  maxSteps: 300,
  paramsJson: '',
  goalRadius: 0,
  stallLimit: 0,
})

const onCreateSuite = (): void => {
  localError.value = ''
  const scene = currentScene.value
  if (!scene) return

  const target = workbench.lastObservation?.target ?? { x: 3, z: 0 }
  const maxSteps = workbench.lastObservation?.maxSteps ?? 300
  const created = evaluation.createSuite({
    name: newSuiteName.value,
    tasks: [
      {
        name: '任务 1',
        scene: cloneScene(scene),
        target: { x: target.x, z: target.z },
        maxSteps,
      },
    ],
  })
  if (created) newSuiteName.value = '新任务套件'
}

const onSelectSuite = (id: string): void => {
  cancelEdit()
  localError.value = ''
  evaluation.selectSuite(id)
}

const onDeleteSuite = (): void => {
  const suite = currentSuite.value
  if (!suite) return
  cancelEdit()
  evaluation.deleteSuite(suite.id)
}

const onAddTask = (): void => {
  const suite = currentSuite.value
  const scene = currentScene.value
  if (!suite || !scene) return

  const target = workbench.lastObservation?.target ?? { x: 3, z: 0 }
  const maxSteps = workbench.lastObservation?.maxSteps ?? 300
  evaluation.addTask(suite.id, {
    name: `任务 ${suite.tasks.length + 1}`,
    scene: cloneScene(scene),
    target: { x: target.x, z: target.z },
    maxSteps,
  })
}

const onRemoveTask = (taskId: string): void => {
  const suite = currentSuite.value
  if (!suite) return
  if (editingTaskId.value === taskId) cancelEdit()
  evaluation.removeTask(suite.id, taskId)
}

const startEdit = (task: GymTask): void => {
  editingTaskId.value = task.id
  editError.value = ''
  taskDraft.name = task.name
  taskDraft.targetX = task.target.x
  taskDraft.targetZ = task.target.z
  taskDraft.maxSteps = task.maxSteps
  taskDraft.paramsJson = task.params ? JSON.stringify(task.params, null, 2) : ''
  taskDraft.goalRadius = task.goalRadius ?? 0
  taskDraft.stallLimit = task.stallLimit ?? 0
}

const cancelEdit = (): void => {
  editingTaskId.value = ''
  editError.value = ''
}

const saveEdit = (): void => {
  const suite = currentSuite.value
  if (!suite || !editingTaskId.value) return

  const targetX = Number(taskDraft.targetX)
  const targetZ = Number(taskDraft.targetZ)
  const maxSteps = Math.round(Number(taskDraft.maxSteps))
  if (!Number.isFinite(targetX) || !Number.isFinite(targetZ)) {
    editError.value = '目标坐标要是数字'
    return
  }
  if (!Number.isFinite(maxSteps) || maxSteps < 1) {
    editError.value = '步数上限至少为 1'
    return
  }

  let params: Record<string, unknown> | undefined
  const paramsText = taskDraft.paramsJson.trim()
  if (paramsText) {
    try {
      const parsed: unknown = JSON.parse(paramsText)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        editError.value = '参数要是一个 JSON 对象'
        return
      }
      params = parsed as Record<string, unknown>
    } catch {
      editError.value = '参数不是合法 JSON'
      return
    }
  }

  const original = suite.tasks.find((task) => task.id === editingTaskId.value)
  if (!original) {
    editError.value = '任务不存在，可能已被删除'
    return
  }

  const ok = evaluation.updateTask(suite.id, {
    id: original.id,
    name: taskDraft.name.trim() || original.name,
    scene: original.scene,
    target: { x: targetX, z: targetZ },
    maxSteps,
    ...(params ? { params } : {}),
    // 停损可配置：0 表示「用默认半径 / 不启用停损」，不写成后端看不懂的 0
    ...(taskDraft.goalRadius > 0 ? { goalRadius: taskDraft.goalRadius } : {}),
    ...(taskDraft.stallLimit > 0 ? { stallLimit: Math.round(taskDraft.stallLimit) } : {}),
  })
  if (ok) cancelEdit()
}

/** 文件名安全化：Windows 非法字符替换成横线 */
const safeFileName = (name: string): string => {
  const cleaned = name.replace(/[\\/:*?"<>|]+/g, '-').trim()
  return cleaned || 'gym-task-suite'
}

const fileStamp = (): string => new Date().toISOString().replace(/[:.]/g, '-')

const downloadText = (text: string, filename: string, mime: string): void => {
  const blob = new Blob([text], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  // 立刻 revoke 会把还没开始的下载掐掉——延后释放
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const triggerImport = (): void => {
  localError.value = ''
  importInput.value?.click()
}

const onImportFile = async (event: Event): Promise<void> => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const text = await file.text()
    evaluation.importSuiteJson(text)
  } catch (error) {
    console.warn('[BatchEvaluationDialog] 读取导入文件失败', error)
    localError.value = '读取导入文件失败'
  } finally {
    input.value = ''
  }
}

const exportSuiteJson = (): void => {
  localError.value = ''
  const suite = currentSuite.value
  if (!suite) return
  const text = evaluation.exportSuite(suite.id)
  if (!text) return
  downloadText(
    text,
    `${safeFileName(suite.name)}-${fileStamp()}.json`,
    'application/json;charset=utf-8',
  )
}

const exportResultsJson = (): void => {
  const results = evaluation.lastResults
  if (results.length === 0) return
  const payload = {
    suite: currentSuite.value
      ? { name: currentSuite.value.name, tasks: currentSuite.value.tasks }
      : null,
    policies: selectedPolicies.value,
    summary: evaluation.lastSummary,
    // 导出格式保持原样：finalDistance 只用于界面上的策略对比，不写进 JSON；
    // LLM 指标只在结果里真的有的时候才追加，rule-only 导出不变
    results: results.map((result) => ({
      taskId: result.taskId,
      taskName: result.taskName,
      policyId: result.policyId,
      success: result.success,
      steps: result.steps,
      totalReward: result.totalReward,
      wallClockMs: result.wallClockMs,
      ...(typeof result.llmCalls === 'number'
        ? {
            llmCalls: result.llmCalls,
            promptTokens: result.promptTokens ?? 0,
            completionTokens: result.completionTokens ?? 0,
            fallbackSteps: result.fallbackSteps ?? 0,
            fallbackRate: result.fallbackRate ?? 0,
            clampedActions: result.clampedActions ?? 0,
            budgetExhausted: result.budgetExhausted === true,
            degradedAtStep: result.degradedAtStep ?? null,
          }
        : {}),
      ...(result.canceled ? { canceled: true } : {}),
      error: result.error,
    })),
  }
  downloadText(
    JSON.stringify(payload, null, 2),
    `gym-eval-${fileStamp()}.json`,
    'application/json;charset=utf-8',
  )
}

const exportResultsCsv = (): void => {
  const results = evaluation.lastResults
  if (results.length === 0) return
  // BOM：Excel 直接打开中文表头不乱码
  downloadText(
    `\uFEFF${serializeGymEvalResultsCsv(results)}`,
    `gym-eval-${fileStamp()}.csv`,
    'text/csv;charset=utf-8',
  )
}

/* ---- 后端任务：提交 → 轮询 → 取结果 / 取消 ---- */

interface ActiveJob {
  jobId: string
  suite: GymTaskSuite
  policies: GymEvalPolicyId[]
  startedAt: number
}

/** 正在跟随后端任务（null = 当前没有在跑的任务） */
let activeJob: ActiveJob | null = null
/** 下一次轮询的定时器 */
let pollTimer: number | null = null

const stopPolling = (): void => {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer)
    pollTimer = null
  }
}

/** 后端任务失败 / 接口缺失时翻译成能直接显示的话 */
const describeJobError = (error: unknown): string => {
  if (isApiUnavailable(error)) {
    return '后端不可达：批量评测已改为后端任务模式，请确认后端服务已启动'
  }
  if (error instanceof ApiError) {
    if (error.status === 404) {
      return '后端还没有批量评测任务接口（404）：请升级后端到支持 /api/gym/evaluations 的版本'
    }
    return error.message || `请求失败：HTTP ${error.status}`
  }
  if (error instanceof Error && error.message) return error.message
  return '批量评测任务没有跑起来'
}

/** 把任务进度写进 store（后端只回完成数，不再逐条回传任务名 / 策略） */
const applyJobProgress = (job: GymEvaluationJob): void => {
  evaluation.updateProgress({
    completed: Math.max(0, Math.round(job.done)),
    total: Math.max(0, Math.round(job.total)),
    currentTaskName: '',
    currentPolicyId: null,
  })
}

/** 任务结束（succeeded / canceled）：取结果、落库并收尾 */
const concludeJob = async (job: ActiveJob, status: GymEvaluationJob): Promise<void> => {
  try {
    const payload = await getGymEvaluationResults(llmStore.ownerToken, job.jobId)
    if (activeJob !== job) return
    evaluation.finishRun({
      suite: job.suite,
      policies: job.policies,
      results: payload.runs,
      wallClockMs: Date.now() - job.startedAt,
    })
    if (status.status === 'canceled') {
      sessionNotice.value = '评测已取消：后端已停止派发，未开始/中断的作业记为「已取消」。'
    }
  } catch (error) {
    if (activeJob !== job) return
    const message = describeJobError(error)
    runError.value = message
    evaluation.failRun(message)
  } finally {
    if (activeJob === job) {
      activeJob = null
      stopPolling()
    }
  }
}

/** 轮询一次状态；queued / running 时约 1 秒后再来 */
const pollJob = async (job: ActiveJob): Promise<void> => {
  let status: GymEvaluationJob
  try {
    status = await getGymEvaluation(llmStore.ownerToken, job.jobId)
  } catch (error) {
    if (activeJob !== job) return
    const message = describeJobError(error)
    runError.value = message
    evaluation.failRun(message)
    activeJob = null
    stopPolling()
    return
  }

  // 弹窗已关闭或换了任务：这次结果作废
  if (activeJob !== job) return
  applyJobProgress(status)

  if (status.status === 'succeeded' || status.status === 'canceled') {
    await concludeJob(job, status)
    return
  }
  if (status.status === 'failed') {
    const message = status.error?.trim() || '后端评测任务失败'
    runError.value = message
    evaluation.failRun(message)
    activeJob = null
    stopPolling()
    return
  }

  stopPolling()
  pollTimer = window.setTimeout(() => {
    void pollJob(job)
  }, POLL_INTERVAL_MS)
}

/** 取消：请求后端停止派发；状态翻成 canceled 后照常取结果 */
const cancelEvaluation = async (): Promise<void> => {
  const job = activeJob
  if (!job || canceling.value) return
  canceling.value = true
  try {
    await cancelGymEvaluation(llmStore.ownerToken, job.jobId)
  } catch (error) {
    canceling.value = false
    runError.value = describeJobError(error)
  }
}

const runEvaluation = async (): Promise<void> => {
  const suite = currentSuite.value
  if (!suite || !canRun.value || activeJob) return

  runError.value = ''
  sessionNotice.value = ''

  // 会话护栏：后端上限 32，留余量到 24；拿不到会话数时不拦（后端会自己拒绝）
  const before = await listGymSessions(llmStore.ownerToken).catch(() => null)
  if (before && before.length >= SESSION_GUARD_LIMIT) {
    runError.value = `当前有 ${before.length} 个 Gym 会话（上限 32）：请先清理到 ${SESSION_GUARD_LIMIT} 个以下再评测`
    return
  }

  const policies = [...selectedPolicies.value]
  const usesLlm = policies.includes('llm')
  canceling.value = false

  evaluation.beginRun(runCount.value)
  try {
    const created = await createGymEvaluation(llmStore.ownerToken, {
      label: suite.name,
      suite: {
        id: suite.id,
        name: suite.name,
        tasks: suite.tasks.map((task) => ({
          id: task.id,
          name: task.name,
          scene: task.scene,
          target: { x: task.target.x, z: task.target.z },
          maxSteps: task.maxSteps,
          ...(task.params ? { params: task.params } : {}),
          // 停损配置一起提交：缺省就不带（后端用全局 GOAL_RADIUS / 不启用停损）
          ...(task.goalRadius ? { goalRadius: task.goalRadius } : {}),
          ...(task.stallLimit ? { stallLimit: task.stallLimit } : {}),
        })),
      },
      policies,
      concurrency: concurrency.value,
      ...(usesLlm
        ? {
            llm: {
              decisionInterval: decisionInterval.value,
              // 只在当前厂商确实在后端配了 Key 时指定，否则让后端自己挑
              ...(llmConfiguredProviderIds.value.includes(llmStore.providerId)
                ? { providerId: llmStore.providerId, model: llmStore.model }
                : {}),
            },
          }
        : {}),
    })

    const job: ActiveJob = {
      jobId: created.jobId,
      suite,
      policies,
      startedAt: Date.now(),
    }
    activeJob = job
    await pollJob(job)
  } catch (error) {
    evaluation.failRun(describeJobError(error))
    activeJob = null
    stopPolling()
  }
}

onBeforeUnmount(() => {
  // 关掉弹窗只停前端轮询：后端任务继续跑。
  // 不在这里改 store 的 running——重新打开时据它提示「任务仍在后端运行」。
  stopPolling()
  activeJob = null
})
</script>

<style scoped>
.bev-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background-color: rgba(0, 0, 0, 0.62);
}

.bev-dialog {
  display: flex;
  flex-direction: column;
  width: min(1000px, calc(100vw - 32px));
  max-height: 90vh;
  overflow: hidden;
  background-color: var(--bg-panel-raised);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-panel);
}

/* 页面模式（/ai-lab/evaluation）：不再 overlay，整页铺开、高度随内容 */
.bev-page {
  min-height: 100%;
  background: var(--bg-1);
}

.bev-dialog-page {
  width: 100%;
  max-height: none;
  /* 100% 而不是 100vh：AiLab 已经扣掉模块页签的高度，不能重复叠加 */
  min-height: 100%;
  border: 0;
  border-radius: 0;
  box-shadow: none;
}

/* 页面模式（评测升为页面级）：没有 overlay，整页铺开，高度随内容而不是 90vh */
.bev-page {
  min-height: 100%;
  background: var(--bg-1);
}

.bev-dialog-page {
  width: 100%;
  max-width: none;
  max-height: none;
  margin: 0;
  border-radius: 0;
  border-left: none;
  border-right: none;
}

.bev-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 18px 12px;
  border-bottom: 1px solid var(--border-subtle);
}

.bev-header-text {
  min-width: 0;
}

.bev-title {
  margin: 0;
  font-size: 16px;
  color: var(--text-1);
}

.bev-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-3);
}

.bev-close {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  background: transparent;
  color: var(--text-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.bev-close:hover {
  color: var(--text-1);
  background: var(--bg-hover);
}

.bev-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
  gap: 16px;
  padding: 16px 18px 20px;
}

.bev-suites {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding-right: 16px;
  border-right: 1px solid var(--border-subtle);
}

.bev-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bev-section-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
}

.bev-suite-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.bev-suite-summary {
  font-size: 11px;
  color: var(--text-3);
}

.bev-input {
  width: 100%;
  padding: 5px 8px;
  background: var(--bg-inset);
  color: var(--text-1);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 12px;
  color-scheme: dark;
}

.bev-new-suite-btn {
  width: 100%;
  padding: 6px 10px;
  background: var(--accent-soft);
  color: var(--accent);
  border: 1px solid rgba(var(--accent-rgb), 0.35);
  border-radius: var(--radius-sm);
  font-size: 12px;
  cursor: pointer;
}

.bev-new-suite-btn:hover:not(:disabled) {
  border-color: var(--accent);
}

.bev-new-suite-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.bev-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bev-file-input {
  display: none;
}

.bev-suite-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 300px;
  overflow-y: auto;
}

.bev-suite-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  padding: 6px 9px;
  background: var(--bg-inset);
  color: var(--text-1);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  text-align: left;
  cursor: pointer;
}

.bev-suite-item:hover {
  background: var(--bg-hover);
}

.bev-suite-item.active {
  border-color: rgba(var(--accent-rgb), 0.5);
  background: var(--accent-soft);
}

.bev-suite-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}

.bev-suite-meta {
  font-size: 11px;
  color: var(--text-3);
}

.bev-task-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bev-task-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 9px;
  background: var(--bg-inset);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
}

.bev-task-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.bev-task-name {
  font-size: 12px;
  color: var(--text-1);
}

.bev-task-meta {
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.bev-task-actions {
  flex-shrink: 0;
  display: flex;
  gap: 4px;
}

.bev-mini-btn {
  padding: 3px 9px;
  background: transparent;
  color: var(--text-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 11px;
  cursor: pointer;
}

.bev-mini-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-1);
}

.bev-mini-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.bev-mini-btn.danger {
  color: var(--danger);
  border-color: rgba(240, 97, 106, 0.4);
}

.bev-danger-btn {
  padding: 5px 10px;
  background: transparent;
  color: var(--danger);
  border: 1px solid var(--danger);
  border-radius: var(--radius-sm);
  font-size: 11px;
  cursor: pointer;
}

.bev-danger-btn:hover {
  background: rgba(240, 97, 106, 0.12);
}

.bev-task-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  background: var(--bg-inset);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
}

.bev-editor-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-1);
}

.bev-field-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.bev-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--text-3);
}

.bev-field input,
.bev-field textarea {
  width: 100%;
  padding: 4px 7px;
  background: var(--bg-panel);
  color: var(--text-1);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 11px;
  color-scheme: dark;
}

.bev-field textarea {
  resize: vertical;
  line-height: 1.4;
}

.bev-run-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.bev-policy-row {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
}

.bev-policy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-1);
  cursor: pointer;
}

.bev-policy small {
  color: var(--text-3);
  font-size: 10px;
}

.bev-policy input {
  accent-color: var(--accent);
}

.bev-policy.disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.bev-inline-number {
  width: 48px;
  margin: 0 3px;
  padding: 1px 4px;
  background: var(--bg-inset);
  color: var(--text-1);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 11px;
  color-scheme: dark;
}

.bev-run-options {
  display: flex;
  align-items: flex-end;
  gap: 10px;
}

.bev-field-inline {
  flex-direction: row;
  align-items: center;
  gap: 6px;
}

.bev-field-inline select {
  padding: 3px 6px;
  background: var(--bg-inset);
  color: var(--text-1);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 11px;
  color-scheme: dark;
}

.bev-budget {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.bev-budget-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 10px;
  background: var(--bg-inset);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
}

.bev-budget-item span {
  font-size: 10px;
  color: var(--text-3);
}

.bev-budget-item strong {
  font-size: 13px;
  color: var(--text-1);
  font-variant-numeric: tabular-nums;
}

.bev-run-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bev-primary-btn {
  align-self: flex-start;
  padding: 7px 16px;
  background: var(--accent-strong);
  color: var(--accent-on);
  border: none;
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.bev-primary-btn:hover:not(:disabled) {
  background: var(--accent-strong-hover);
}

.bev-primary-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.bev-progress {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bev-progress-bar {
  width: 100%;
  height: 6px;
  overflow: hidden;
  background: var(--bg-inset);
  border-radius: 999px;
}

.bev-progress-bar span {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.2s ease;
}

.bev-progress-text {
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.bev-hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
}

.bev-warn {
  margin: 0;
  font-size: 11px;
  color: var(--accent-2);
}

.bev-error {
  margin: 0;
  font-size: 11px;
  color: var(--danger);
}

.bev-empty {
  padding: 8px 0;
  font-size: 12px;
  color: var(--text-3);
}

.bev-results {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.bev-results-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.bev-summary-cards {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}

.bev-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  background: var(--bg-inset);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
}

.bev-card span {
  font-size: 10px;
  color: var(--text-3);
}

/* 指标的方向标注：这个数是越大越好还是越小越好 */
.bev-trend {
  margin-left: 6px;
  font-size: 10px;
  color: var(--text-3);
}

.bev-card-unit {
  margin-left: 4px;
  font-size: 11px;
  font-weight: 400;
  color: var(--text-3);
}

.bev-llm-cell {
  white-space: nowrap;
}

/* 回落原因 × 次数：单独一行小字，不把上面的调用/token 挤断 */
.bev-llm-reasons {
  margin-top: 2px;
  font-size: 11px;
  white-space: normal;
  color: var(--text-3);
}

.bev-llm-cell .bev-warn,
.bev-llm-cell .bev-bad {
  margin-left: 6px;
}

.bev-trail-cell {
  white-space: nowrap;
}

/* 逐步轨迹的回看区：嵌在结果表的那一行下面，自己滚动 */
.bev-trail-panel {
  padding: 8px 10px 10px;
}

.bev-trail-scroll {
  display: flex;
  height: 340px;
}

.bev-card strong {
  font-size: 16px;
  color: var(--text-1);
  font-variant-numeric: tabular-nums;
}

.bev-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.bev-table th,
.bev-table td {
  padding: 5px 8px;
  text-align: left;
  border-bottom: 1px solid var(--border-subtle);
  white-space: nowrap;
}

.bev-table th {
  color: var(--text-3);
  font-weight: 500;
}

.bev-table td {
  color: var(--text-1);
}

.bev-detail-table td.bev-error-cell {
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-3);
}

/* 策略对比：指标并排 + 差值，下面是逐任务矩阵 */
.bev-compare {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  background: var(--bg-inset);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
}

.bev-compare-cell {
  font-variant-numeric: tabular-nums;
}

.bev-delta {
  margin-left: 6px;
  font-size: 10px;
  color: var(--text-3);
}

.bev-delta.up {
  color: var(--accent);
}

.bev-delta.down {
  color: var(--accent-2);
}

.bev-matrix-title {
  margin: 4px 0 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-1);
}

.bev-matrix-cell {
  font-variant-numeric: tabular-nums;
}

.bev-cell-steps {
  margin-left: 6px;
  font-size: 10px;
  color: var(--text-3);
}

.bev-ok {
  color: var(--success);
}

.bev-bad {
  color: var(--danger);
}

@media (max-width: 820px) {
  .bev-body {
    grid-template-columns: minmax(0, 1fr);
  }

  .bev-suites {
    padding-right: 0;
    padding-bottom: 12px;
    border-right: none;
    border-bottom: 1px solid var(--border-subtle);
  }

  .bev-summary-cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .bev-field-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
