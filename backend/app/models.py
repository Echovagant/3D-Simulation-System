"""全部 ORM 模型。

表结构只在这一处定义：Alembic 的 autogenerate 对比的就是这份元数据，
模型与迁移不一致时以模型为准，改完模型补一条迁移。

场景类表（scenes / simulation_jobs / render_jobs）存的都是**前端给的原始 JSON**，
服务端不做第二套结构化建模——解释权在前端，后端只存与转发。
"""

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Index, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base

# Postgres 用 JSONB（可索引、体积小），其它数据库退回 JSON。
JSONType = JSON().with_variant(JSONB, "postgresql")


def utcnow() -> datetime:
    """全库统一的时间戳：UTC、带时区（DateTime(timezone=True) 的列别喂 naive 值）。"""
    return datetime.now(UTC)


class Scene(Base):
    """一个场景。

    `document` 存**完整的前端 SceneDocument JSON**，服务端不理解里面每个字段。
    这样前端零改造即可对接，也不会在后端造出第二套场景格式。
    """

    __tablename__ = "scenes"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    document: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class TelemetryEvent(Base):
    """一条遥测（错误或行为事件）。"""

    __tablename__ = "telemetry_events"

    # 显式给了类型就不会再从 Mapped[int] 推断主键，primary_key 必须写出来
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, nullable=False)
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    kind: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    path: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    message: Mapped[str] = mapped_column(Text, nullable=False, default="")
    payload: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False, default="", index=True)

    __table_args__ = (Index("ix_telemetry_events_kind_fingerprint", "kind", "fingerprint"),)


class LlmKeyVault(Base):
    """一把托管的厂商密钥。

    表里**没有** api_key 这样的明文列——不是「约定不写」，是根本没有这个列。
    落库的只有密文、nonce、盐与 KDF 名；明文 key 从不落盘。
    """

    __tablename__ = "llm_key_vault"

    # 复合主键 (provider_id, owner_token)：
    # 同一个厂商，不同 owner 各自托管一把 key，互不覆盖。
    # owner_token 是「配额 / 审计 / 密钥库」的归属键，这三处必须同一个口径。
    provider_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner_token: Mapped[str] = mapped_column(String(128), primary_key=True)
    ciphertext: Mapped[str] = mapped_column(Text, nullable=False)
    nonce: Mapped[str] = mapped_column(String(64), nullable=False)
    salt: Mapped[str] = mapped_column(String(64), nullable=False)
    # "host"（部署者模式）或 "argon2id"（用户口令模式）
    kdf: Mapped[str] = mapped_column(String(32), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class LlmCallAudit(Base):
    """一次对厂商的尝试。

    故障转移中换厂家的失败尝试**也各写一行**——事后才看得出「为什么慢」。
    配额从这里数出来，不另建计数表（多一个真相源就会漂移）。
    """

    __tablename__ = "llm_call_audit"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, nullable=False)
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    owner_token: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    # 实际服务的那一家（故障转移时可能不是请求里指定的那家）
    provider_id: Mapped[str] = mapped_column(String(64), nullable=False)
    model: Mapped[str] = mapped_column(String(128), nullable=False)
    ok: Mapped[bool] = mapped_column(Boolean, nullable=False)
    latency_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    # 有 usage 才填
    prompt_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    completion_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # 失败时的分类（网络失败 / 限流 / 服务端错误 / 请求本身有问题）
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # 厂商的 HTTP 状态码；网络层失败（没拿到应答）与出网前的失败为 NULL
    provider_status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # 厂商原话：去掉明文 key、截到 240 字符。**只留这一句摘要**，不留整段返回
    provider_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 统一的失败分类（services/llm_failures.FailureKind）；成功与旧行为 NULL
    failure_kind: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # 同一次请求里对这家厂商的第几次尝试：网络类失败自动重试一次时是 2
    attempt_no: Mapped[int | None] = mapped_column(Integer, nullable=True)


class SimulationJob(Base):
    """一次批量仿真任务。

    ``scene`` 存**完整的前端 SceneDocument JSON**（与 ``scenes`` 表一样的口径），
    ``params`` / ``sweep`` 存这次运行的物理参数与扫描维度。

    ``done`` 是**已经跑完的次数**，不是「进度百分比」——
    百分比是前端拿 ``done / total`` 自己算的。
    """

    __tablename__ = "simulation_jobs"

    job_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    # queued -> running -> succeeded | failed
    status: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    scene: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False)
    params: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    sweep: Mapped[dict[str, Any] | None] = mapped_column(JSONType, nullable=True)
    # 一共要跑几次（各扫描维度取值数相乘 × seeds 数）
    total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # 已经跑完几次
    done: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class SimulationResult(Base):
    """批量仿真里**一次运行**的明细。

    每次运行一行：扫了几个取值就有几行。
    配额（每天最多跑多少次）就是从这里数出来的——
    不另建计数表，多一个真相源就会漂移。
    """

    __tablename__ = "simulation_results"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, nullable=False)
    job_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("simulation_jobs.job_id"), nullable=False, index=True
    )
    run_index: Mapped[int] = mapped_column(Integer, nullable=False)
    params: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    duration_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class GymEvaluationJob(Base):
    """一次 Agent 批量评测任务（任务套件 × 策略）。

    ``request_json`` 存**前端给的原始请求**（suite / policies / concurrency / llm）：
    服务端不另建一套任务结构，worker 从这一份重建「任务 × 策略」的运行计划。
    ``done`` 是**已经跑完的 run 数**（含失败与取消），百分比由前端自己算。
    """

    __tablename__ = "gym_evaluation_jobs"

    job_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner_token: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    # queued -> running -> succeeded | failed | canceled
    status: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    done: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    request_json: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class GymEvaluationRun(Base):
    """批量评测里**一次「任务 × 策略」**的明细。

    每次运行一行：``payload_json`` 就是对外返回的 Run 形状（camelCase），
    结果端点原样读出，不在读的时候重新解释。
    """

    __tablename__ = "gym_evaluation_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, nullable=False)
    job_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("gym_evaluation_jobs.job_id"), nullable=False, index=True
    )
    run_index: Mapped[int] = mapped_column(Integer, nullable=False)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class RenderJob(Base):
    """一次服务端渲染任务（场景 → 视频）。

    ``scene`` / ``actions`` 存**前端给的原始数据**：服务端不理解里面每个字段，
    只负责把场景与动作脚本原样交给录制器——不在后端造第二套场景格式。

    ``progress`` 是百分比（0-100）。录制器只在结束时写摘要，
    中途的帧数拿不到，所以渲染过程中就是 0——不猜。
    """

    __tablename__ = "render_jobs"

    job_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    # queued -> rendering -> succeeded | failed
    status: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    scene: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False)
    actions: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, nullable=False, default=list)
    # 上传模型的暂存清单：[{id, path, format}]。
    # 提交任务时就把文件复制进任务目录，录制器按这份清单提供文件；
    # 用户随后删除原模型不会让已排队的渲染失效。
    models: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, nullable=False, default=list)
    # 请求的总帧数、帧率与画面尺寸
    frames: Mapped[int] = mapped_column(Integer, nullable=False, default=180)
    fps: Mapped[int] = mapped_column(Integer, nullable=False, default=30)
    width: Mapped[int] = mapped_column(Integer, nullable=False, default=1280)
    height: Mapped[int] = mapped_column(Integer, nullable=False, default=720)
    # 进度百分比（0-100）
    progress: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # 失败时的原因（给人看）与错误码（给程序看）
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # 最后一步的 stderr 摘要：出错时最有用的是最后几行
    error_detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 产物（MP4）的落盘路径
    video_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class TripoJob(Base):
    """一次 TripoSR 本地推理任务（单图 → GLB）。

    「单图生成 3D」跑在**本机 venv** 里：不依赖任何第三方云 API，
    输入图不出本机——界面上必须如实告诉用户这一点。
    输入图与产物都落盘（``backend_data/triposr/<job_id>/``），
    库里只存路径与状态——与渲染任务同一口径。
    """

    __tablename__ = "tripo_jobs"

    job_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    # queued -> running -> succeeded | failed
    status: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # 原始文件名：只用来展示，推理读的是落盘后的 input.*
    image_name: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    image_path: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # 最后一步的 stderr 摘要：出错时最有用的是最后几行
    error_detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 产物（GLB）的落盘路径
    model_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class Model3dCloudJob(Base):
    """一次云端「生成 3D」任务（混元生 3D / 百炼 Tripo）。

    与本地 TripoSR 同一套状态机（``queued → running → succeeded | failed``），
    但跑在**供应商侧**：输入（文本 / 图片）要出本机发给厂商，
    产物 URL 有时效（混元 24h、百炼 2h）——轮询到终态就立即下载落盘。

    ``owner_token`` 是密钥库的归属键：后台任务拿它去 key_vault 解出
    这家 owner 托管的 key（只在内存），列表也按它过滤——
    别人的任务和任务里用过的 key 都不外泄。
    """

    __tablename__ = "model3d_cloud_jobs"

    job_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    provider_id: Mapped[str] = mapped_column(String(64), nullable=False)
    owner_token: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # 文生 3D 的提示词；图生 3D 时为空
    prompt: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 上传的本地文件（混元 ImageBase64）；公网 URL 方式时为空
    image_name: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    image_path: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    # 公网图片 URL（百炼图生 3D 只收这个形态）；上传文件方式时为空
    image_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # 厂商侧的任务 id（混元 JobId / 百炼 task_id）——对账与排障用
    remote_task_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    error_detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    model_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class ModelUpload(Base):
    """一次用户上传的模型文件。

    文件本体落盘（``backend_data/models/{owner_hash}/{public_id}.{ext}``），
    库里只存元数据与归属——与 TripoSR / 渲染任务的产物同一口径。

    ``public_id`` 是对外唯一标识（uuid4.hex）：文件端点的 URL 用它拼，
    文件名里不出现原始文件名，避免把用户本地路径带进存储布局。

    ``owner_hash`` 只存 sha256 前 16 位，**不存 owner_token 原文**——
    落盘目录与列表过滤都按它分区，泄露面比原文小得多。
    """

    __tablename__ = "model_uploads"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, nullable=False)
    public_id: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # characters / environments / props
    category: Mapped[str] = mapped_column(String(32), nullable=False)
    # glb / gltf / obj / fbx（小写）
    format: Mapped[str] = mapped_column(String(16), nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    poly_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    material_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    has_animation: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    owner_hash: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class AgentMemory(Base):
    """一条智能体记忆。

    ``owner_hash`` 沿用 model_uploads 的口径（sha256 前 16 位，不存 token 原文）；
    ``kind`` 存字符串（episodic / semantic / procedural），枚举语义由服务层校验，
    不上 DB 约束——加一种 kind 不用动迁移。

    ``dedupe_key`` 只给审计提炼的记忆用（``{session_id}:{error_code}``），
    与 ``owner_hash`` 组成唯一索引：同一 (owner, 错误码, 会话) 组合重跑提炼
    是更新而不是重复插入。手动写入的记忆为 NULL——SQLite 与 Postgres 的
    唯一索引都把 NULL 当互不相同的值，多条手动记忆互不干扰。
    """

    __tablename__ = "agent_memories"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, nullable=False)
    owner_hash: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    # manual（用户手写）/ audit_distilled（从 gym 审计提炼）
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    # 0~1，默认 0.5
    importance: Mapped[float] = mapped_column(Float, nullable=False, default=0.5)
    dedupe_key: Mapped[str | None] = mapped_column(String(160), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    # 检索命中时刷新；「最近优先」与时间衰减打分都按它算
    last_accessed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )

    __table_args__ = (
        Index("ix_agent_memories_owner_kind", "owner_hash", "kind"),
        Index("ix_agent_memories_owner_importance", "owner_hash", "importance"),
        Index("ix_agent_memories_owner_dedupe", "owner_hash", "dedupe_key", unique=True),
    )


class KnowledgeEntry(Base):
    """一条领域资料。

    ``owner_hash`` 与记忆/模型上传同一口径（sha256 前 16 位，不存 token 原文）。
    ``tags`` 用逗号分隔的短标签（服务层归一化），检索时与标题/正文一起做
    关键词匹配；``importance`` 与时间衰减共同决定排序。
    """

    __tablename__ = "knowledge_entries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, nullable=False)
    owner_hash: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    # 归一化后的逗号分隔标签（如 "gym, 力控"），没有标签时为空串
    tags: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    # 0~1，默认 0.5
    importance: Mapped[float] = mapped_column(Float, nullable=False, default=0.5)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    # 检索命中时刷新；时间衰减打分按它算
    last_accessed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )

    __table_args__ = (
        Index("ix_knowledge_entries_owner_updated", "owner_hash", "updated_at"),
        Index("ix_knowledge_entries_owner_importance", "owner_hash", "importance"),
    )


class GymSessionScene(Base):
    """一个 Gym 会话的场地留档（建会话时写入）。

    会话本身是内存态：进程重启即清空，评测 run 跑完也会销毁。把场地
    （场景文档 + 目标点 + 步数上限）留在库里，之后凭 sessionId 就能在 3D 视口
    回放——外部程序建的会话、后端重启后的会话、评测销毁后的会话都一样。
    """

    __tablename__ = "gym_session_scenes"

    session_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner_token: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    # 完整的前端场景文档（物体位置、几何类型、尺寸）；序列化大小有上限（gym_scenes）
    scene: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False)
    agent_uuid: Mapped[str | None] = mapped_column(String(64), nullable=True)
    target_x: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    target_z: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    max_steps: Mapped[int] = mapped_column(Integer, nullable=False, default=300)
    # 多智能体的目标点清单：[{uuid, target: {x, z}}]；单智能体为空数组
    agents: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class GymStepLog(Base):
    """gym 的一步动作留档。

    拦截与推进都写行——「物理推进了但没有审计行」不允许发生。
    回合摘要从这里聚合，不另建计数表（与 llm_call_audit 同一原则）。
    """

    __tablename__ = "gym_step_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, nullable=False)
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    owner_token: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    session_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    # 多智能体：这一行动作属于哪个受控物体；旧行（多智能体上线前）为 NULL
    agent_uuid: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    round_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    step_index: Mapped[int] = mapped_column(Integer, nullable=False)
    force_x: Mapped[float] = mapped_column(Float, nullable=False)
    force_z: Mapped[float] = mapped_column(Float, nullable=False)
    force_limit: Mapped[float] = mapped_column(Float, nullable=False)
    applied: Mapped[bool] = mapped_column(Boolean, nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    distance: Mapped[float | None] = mapped_column(Float, nullable=True)
    reward: Mapped[float | None] = mapped_column(Float, nullable=True)
    terminated: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    truncated: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    latency_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    # 这一步的动作是谁定的：manual（人工输入）/ llm / rule（规则策略）/ client（没带来源的调用）。
    # 补这两类留档之前写的旧行为 NULL
    source: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # 来源明细：模型、服务商、提示词版本、是否被收窄 / 回落、token、模型原话、评测任务号……
    source_meta: Mapped[dict[str, Any] | None] = mapped_column(JSONType, nullable=True)
    # 这一步之后的全场观测（物体位置与速度、各智能体的目标与距离）：回放与画轨迹用
    snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONType, nullable=True)
