# 后端 API 契约

> **本文档是生成物，不要手改。**
> 由 `npm run gen:api-contract` 从 FastAPI 应用生成；
> CI 用 `npm run verify:api-contract` 校验它与代码一致。

后端版本：0.1.0　端点总数：56

## 端点

`*` 表示必填字段；请求体字段只列顶层字段，嵌套结构见后端 schema。

| 方法 | 路径 | 操作 id | 说明 |
| --- | --- | --- | --- |
| `POST` | `/api/gym/evaluations` | `create_gym_evaluation_api_gym_evaluations_post` | 提交一次批量评测 |
| `GET` | `/api/gym/evaluations/{jobId}` | `get_gym_evaluation_api_gym_evaluations__jobId__get` | 读取一个评测任务的状态 |
| `POST` | `/api/gym/evaluations/{jobId}/cancel` | `cancel_gym_evaluation_api_gym_evaluations__jobId__cancel_post` | 取消一个评测任务 |
| `GET` | `/api/gym/evaluations/{jobId}/results` | `get_gym_evaluation_results_api_gym_evaluations__jobId__results_get` | 读取一个评测任务的全部结果 |
| `GET` | `/api/gym/sessions` | `list_gym_sessions_api_gym_sessions_get` | 列出在场会话 |
| `POST` | `/api/gym/sessions` | `create_gym_session_api_gym_sessions_post` | 建一个 Gym 会话 |
| `DELETE` | `/api/gym/sessions/{sessionId}` | `delete_gym_session_api_gym_sessions__sessionId__delete` | 销毁会话 |
| `GET` | `/api/gym/sessions/{sessionId}/logs` | `list_gym_logs_api_gym_sessions__sessionId__logs_get` | 取一个会话的动作审计日志（会话销毁后仍可读） |
| `GET` | `/api/gym/sessions/{sessionId}/logs/{logId}` | `get_gym_log_api_gym_sessions__sessionId__logs__logId__get` | 取一条审计行，带这一步之后的快照 |
| `POST` | `/api/gym/sessions/{sessionId}/reset` | `reset_gym_session_api_gym_sessions__sessionId__reset_post` | 重建世界回到初始状态 |
| `GET` | `/api/gym/sessions/{sessionId}/scene` | `get_gym_session_scene_api_gym_sessions__sessionId__scene_get` | 取一个会话的场地留档（销毁 / 重启后仍能回放） |
| `POST` | `/api/gym/sessions/{sessionId}/step` | `step_gym_session_api_gym_sessions__sessionId__step_post` | 推进一步（施加水平冲量） |
| `GET` | `/api/health` | `health_api_health_get` | 存活探针 |
| `GET` | `/api/knowledge/entries` | `list_entries_api_knowledge_entries_get` | 列表或检索资料（多关键词 OR，命中按权重+时间衰减排序） |
| `POST` | `/api/knowledge/entries` | `create_entry_api_knowledge_entries_post` | 写一条领域资料 |
| `DELETE` | `/api/knowledge/entries/{entryId}` | `delete_entry_api_knowledge_entries__entryId__delete` | 删除一条资料 |
| `GET` | `/api/llm/calls` | `list_calls_api_llm_calls_get` | 按编号取托管调用记录（只回自己的） |
| `POST` | `/api/llm/complete` | `complete_api_llm_complete_post` | 托管调用 |
| `GET` | `/api/llm/keys` | `list_keys_api_llm_keys_get` | 查各厂商密钥配没配 |
| `POST` | `/api/llm/keys` | `upsert_key_api_llm_keys_post` | 托管一把厂商密钥 |
| `DELETE` | `/api/llm/keys/{providerId}` | `delete_key_api_llm_keys__providerId__delete` | 删掉一把托管密钥 |
| `GET` | `/api/llm/quota` | `quota_api_llm_quota_get` | 查今天的托管额度 |
| `GET` | `/api/memory` | `list_memories_api_memory_get` | 检索记忆（无 query 最近优先，有 query 走衰减打分） |
| `POST` | `/api/memory` | `create_memory_api_memory_post` | 写一条记忆 |
| `DELETE` | `/api/memory/{memoryId}` | `delete_memory_api_memory__memoryId__delete` | 删除一条记忆 |
| `POST` | `/api/memory/consolidate` | `consolidate_memories_api_memory_consolidate_post` | 把 gym 审计中重复出现的失败模式提炼为程序性记忆 |
| `GET` | `/api/model3d/cloud/jobs` | `list_cloud_jobs_api_model3d_cloud_jobs_get` | 列出自己最近的云端生成任务 |
| `POST` | `/api/model3d/cloud/jobs` | `create_cloud_job_api_model3d_cloud_jobs_post` | 提交一次云端生成 3D（混元 / 百炼） |
| `GET` | `/api/model3d/cloud/jobs/{jobId}` | `get_cloud_job_api_model3d_cloud_jobs__jobId__get` | 读取一个云端生成任务的状态 |
| `GET` | `/api/model3d/cloud/jobs/{jobId}/model.glb` | `get_cloud_model_api_model3d_cloud_jobs__jobId__model_glb_get` | 下载生成的模型 |
| `GET` | `/api/model3d/keys` | `list_keys_api_model3d_keys_get` | 查各供应商密钥配没配 |
| `POST` | `/api/model3d/keys` | `upsert_key_api_model3d_keys_post` | 托管一把云端 3D 密钥 |
| `DELETE` | `/api/model3d/keys/{providerId}` | `delete_key_api_model3d_keys__providerId__delete` | 删掉一把托管密钥 |
| `GET` | `/api/model3d/providers` | `list_providers_api_model3d_providers_get` | 云端 3D 供应商目录（计费 / 授权 / 限制如实标注） |
| `GET` | `/api/models` | `list_models_api_models_get` | 列出当前 owner 的上传模型（created_at 倒序） |
| `DELETE` | `/api/models/{publicId}` | `delete_model_api_models__publicId__delete` | 删除一个上传模型（记录与文件一起删） |
| `GET` | `/api/models/{publicId}/file` | `get_model_file_api_models__publicId__file_get` | 下载上传的模型文件 |
| `POST` | `/api/models/upload` | `upload_model_api_models_upload_post` | 上传一个模型文件（multipart） |
| `GET` | `/api/render` | `list_renders_api_render_get` | 列出最近的服务端渲染 |
| `POST` | `/api/render` | `create_render_api_render_post` | 提交一次服务端渲染 |
| `GET` | `/api/render/{jobId}` | `get_render_api_render__jobId__get` | 读取一个渲染任务的状态 |
| `GET` | `/api/render/{jobId}/video.mp4` | `get_render_video_api_render__jobId__video_mp4_get` | 下载渲染产物 |
| `GET` | `/api/scenes` | `list_scenes_api_scenes_get` | 列出场景摘要 |
| `POST` | `/api/scenes` | `create_scene_api_scenes_post` | 新建场景 |
| `DELETE` | `/api/scenes/{scene_id}` | `delete_scene_api_scenes__scene_id__delete` | 删除场景 |
| `GET` | `/api/scenes/{scene_id}` | `get_scene_api_scenes__scene_id__get` | 读取场景详情 |
| `PUT` | `/api/scenes/{scene_id}` | `update_scene_api_scenes__scene_id__put` | 更新场景 |
| `GET` | `/api/simulations` | `list_simulations_api_simulations_get` | 列出最近的批量仿真 |
| `POST` | `/api/simulations` | `create_simulation_api_simulations_post` | 提交一次批量仿真 |
| `GET` | `/api/simulations/{jobId}` | `get_simulation_api_simulations__jobId__get` | 读取一个批量仿真任务的状态 |
| `GET` | `/api/simulations/{jobId}/results` | `get_simulation_results_api_simulations__jobId__results_get` | 读取一个批量仿真的全部结果 |
| `POST` | `/api/telemetry` | `ingest_api_telemetry_post` | 上报一批遥测事件 |
| `GET` | `/api/triposr` | `list_triposr_jobs_api_triposr_get` | 列出最近的 TripoSR 任务 |
| `POST` | `/api/triposr` | `create_triposr_job_api_triposr_post` | 提交一次单图生成 3D |
| `GET` | `/api/triposr/{jobId}` | `get_triposr_job_api_triposr__jobId__get` | 读取一个 TripoSR 任务的状态 |
| `GET` | `/api/triposr/{jobId}/model.glb` | `get_triposr_model_api_triposr__jobId__model_glb_get` | 下载生成的模型 |

## 请求体字段

- `POST /api/gym/evaluations`：label、suite*、policies*、concurrency、llm
- `POST /api/gym/sessions`：scene*、params、agentUuid、target、maxSteps、agents
- `POST /api/gym/sessions/{sessionId}/step`：forceX、forceZ、actions、source
- `POST /api/knowledge/entries`：title*、content*、tags、importance
- `POST /api/llm/complete`：providerId、model、messages、maxTokens、passphrase
- `POST /api/llm/keys`：providerId*、apiKey*、passphrase
- `POST /api/memory`：kind*、content*、importance、source
- `POST /api/model3d/keys`：providerId*、secretId、secretKey、apiKey、workspaceId、passphrase
- `POST /api/render`：label、scene*、actions、frames、fps、width、height
- `POST /api/scenes`：name*、document*
- `PUT /api/scenes/{scene_id}`：name*、document*
- `POST /api/simulations`：label、scene*、params、sweep、sweeps、seeds、randomization
- `POST /api/telemetry`：events*

## 请求头

`*` 表示必填请求头；没有列出的端点不需要自定义请求头。

- `POST /api/gym/evaluations`：X-Owner-Token
- `GET /api/gym/evaluations/{jobId}`：X-Owner-Token
- `POST /api/gym/evaluations/{jobId}/cancel`：X-Owner-Token
- `GET /api/gym/evaluations/{jobId}/results`：X-Owner-Token
- `GET /api/gym/sessions`：X-Owner-Token
- `POST /api/gym/sessions`：X-Owner-Token
- `DELETE /api/gym/sessions/{sessionId}`：X-Owner-Token
- `GET /api/gym/sessions/{sessionId}/logs`：X-Owner-Token
- `GET /api/gym/sessions/{sessionId}/logs/{logId}`：X-Owner-Token
- `POST /api/gym/sessions/{sessionId}/reset`：X-Owner-Token
- `GET /api/gym/sessions/{sessionId}/scene`：X-Owner-Token
- `POST /api/gym/sessions/{sessionId}/step`：X-Owner-Token
- `GET /api/knowledge/entries`：X-Owner-Token
- `POST /api/knowledge/entries`：X-Owner-Token
- `DELETE /api/knowledge/entries/{entryId}`：X-Owner-Token
- `GET /api/llm/calls`：X-Owner-Token
- `POST /api/llm/complete`：X-Owner-Token
- `GET /api/llm/keys`：X-Owner-Token
- `POST /api/llm/keys`：X-Owner-Token
- `DELETE /api/llm/keys/{providerId}`：X-Owner-Token
- `GET /api/llm/quota`：X-Owner-Token
- `GET /api/memory`：X-Owner-Token
- `POST /api/memory`：X-Owner-Token
- `DELETE /api/memory/{memoryId}`：X-Owner-Token
- `POST /api/memory/consolidate`：X-Owner-Token
- `GET /api/model3d/cloud/jobs`：X-Owner-Token
- `POST /api/model3d/cloud/jobs`：X-Owner-Token
- `GET /api/model3d/cloud/jobs/{jobId}`：X-Owner-Token
- `GET /api/model3d/cloud/jobs/{jobId}/model.glb`：X-Owner-Token
- `GET /api/model3d/keys`：X-Owner-Token
- `POST /api/model3d/keys`：X-Owner-Token
- `DELETE /api/model3d/keys/{providerId}`：X-Owner-Token
- `GET /api/model3d/providers`：X-Owner-Token
- `GET /api/models`：X-Owner-Token
- `DELETE /api/models/{publicId}`：X-Owner-Token
- `GET /api/models/{publicId}/file`：X-Owner-Token
- `POST /api/models/upload`：X-Owner-Token
- `POST /api/render`：X-Owner-Token

## 响应字段（顶层对象）

`*` 表示必填字段；只列顶层字段，数组响应与无 body 的端点不列。

- `POST /api/gym/evaluations`：jobId*
- `GET /api/gym/evaluations/{jobId}`：jobId*、status*、total*、done*、error、label、createdAt*
- `POST /api/gym/evaluations/{jobId}/cancel`：jobId*、status*
- `GET /api/gym/evaluations/{jobId}/results`：runs、summary*
- `GET /api/gym/sessions`：sessionId*、agentUuid*、agentUuids、step*、maxSteps*、terminated*、truncated*
- `POST /api/gym/sessions`：sessionId*、observation*、reward*、terminated*、truncated*、effectiveParams*、droppedParamKeys*、defaultedParamKeys*、forceLimit*、forceLimits
- `GET /api/gym/sessions/{sessionId}/logs`：items*、total*、hasOlder*、hasNewer*
- `GET /api/gym/sessions/{sessionId}/logs/{logId}`：id*、ts*、ownerToken*、sessionId*、agentUuid、roundIndex*、stepIndex*、forceX*、forceZ*、forceLimit*、applied*、errorCode*、distance*、reward*、terminated*、truncated*、latencyMs*、source、sourceMeta、agentPosition、hasSnapshot、snapshot
- `POST /api/gym/sessions/{sessionId}/reset`：observation*、reward*、terminated*、truncated*、effectiveParams*、droppedParamKeys*、defaultedParamKeys*、forceLimit*、forceLimits
- `GET /api/gym/sessions/{sessionId}/scene`：scene*、agentUuid、target*、maxSteps*、agents
- `POST /api/gym/sessions/{sessionId}/step`：observation*、reward*、terminated*、truncated*、info*
- `GET /api/knowledge/entries`：items*
- `POST /api/knowledge/entries`：id*、title*、content*、tags*、importance*、createdAt*、updatedAt*、lastAccessedAt*
- `GET /api/llm/calls`：id*、ts*、providerId*、model*、ok*、latencyMs*、promptTokens、completionTokens、errorCode、providerStatusCode、providerMessage、failureKind、attemptNo
- `POST /api/llm/complete`：content*、usage、providerId*、model*、finishReason、auditIds
- `GET /api/llm/keys`：providerId*、configured*、updatedAt、workerLocked
- `POST /api/llm/keys`：providerId*、configured*
- `GET /api/llm/quota`：limit*、used*、remaining*、unlimited、resetAt*
- `GET /api/memory`：items*
- `POST /api/memory`：id*、kind*、content*、source*、importance*、dedupeKey、createdAt*、lastAccessedAt*
- `POST /api/memory/consolidate`：scannedLogs*、created*、updated*、patterns
- `GET /api/model3d/cloud/jobs`：jobId*、providerId*、status*、label、prompt、imageName*、createdAt*、durationMs
- `POST /api/model3d/cloud/jobs`：jobId*
- `GET /api/model3d/cloud/jobs/{jobId}`：jobId*、providerId*、status*、label、prompt、imageName*、remoteTaskId、error、errorCode、artifactUrl、durationMs、createdAt*
- `GET /api/model3d/keys`：providerId*、configured*、updatedAt
- `POST /api/model3d/keys`：providerId*、configured*
- `GET /api/model3d/providers`：providerId*、name*、authKind*、available*、supportsPrompt*、supportsImageUpload*、freeTier、costNote、licenseNote、note、docsUrl、configured
- `GET /api/models`：items*
- `POST /api/models/upload`：id*、name*、category*、format*、size*、modelUrl*、createdAt*、polyCount、materialCount、hasAnimation、persisted
- `GET /api/render`：jobId*、status*、label、createdAt*、durationMs
- `POST /api/render`：jobId*
- `GET /api/render/{jobId}`：jobId*、status*、progress*、error、artifactUrl、durationMs、createdAt*
- `GET /api/scenes`：id*、name*、objectCount*、createdAt*、updatedAt*
- `POST /api/scenes`：id*、name*、objectCount*、createdAt*、updatedAt*
- `GET /api/scenes/{scene_id}`：id*、name*、objectCount*、createdAt*、updatedAt*、document*
- `PUT /api/scenes/{scene_id}`：id*、name*、objectCount*、createdAt*、updatedAt*
- `GET /api/simulations`：jobId*、status*、total*、done*、error、createdAt*、label
- `POST /api/simulations`：jobId*、ignoredKeys
- `GET /api/simulations/{jobId}`：jobId*、status*、total*、done*、error、createdAt*、label
- `GET /api/simulations/{jobId}/results`：runs、summary
- `POST /api/telemetry`：accepted*
- `GET /api/triposr`：jobId*、status*、label、imageName*、createdAt*、durationMs
- `POST /api/triposr`：jobId*
- `GET /api/triposr/{jobId}`：jobId*、status*、label、imageName*、error、artifactUrl、durationMs、createdAt*

## 统一错误形状

所有非 2xx 响应的 body 都是这个形状：

```json
{ "error": { "code": "scene_not_found", "message": "场景不存在：s1", "detail": null } }
```

`code` 由抛出点自己定（见 `backend/app/errors.py`），前端只需要认这一种结构。
