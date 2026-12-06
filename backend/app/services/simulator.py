"""离线批量仿真器：场景 → 物理世界 → 步进 → 采样。

这一层**只管物理**：不碰数据库、不碰队列（那是 ``simulation_service`` 的事）。

参数逐项对齐前端（``src/composables/useSceneEditor.ts``）：

============================  ==========================================
项                             值
============================  ==========================================
世界重力                       ``(0, gravityY, 0)``，默认 ``-9.81``
步长                           ``1/60`` 秒（前端是固定步长累加器，步长与帧率无关）
地面                           固定刚体平移 ``(0, -0.1, 0)`` + ``cuboid(half, 0.1, half)``
                               ``half = worldSize / 2``（缺省 10×10）
                               → 碰撞体顶面在 ``y=0``，与可见地面齐平
立方体                         动态/静态刚体 + ``cuboid(halfExtents)``，
                               ``halfExtents = (size/2) * |scale|``
球体                           动态/静态刚体 + ``ball(radius)``，
                               ``radius = (size/2) * 三轴 scale 均值``
斜坡（ramp）                   动态/静态/运动学刚体 + ``convex_hull(楔形顶点 * scale)``，
                               顶点来自 ``src/data/wedgeGeometry.json``
模型（model）                  用场景文档里的 ``physics.halfExtents * scale`` 建盒状碰撞体；
                               旧文档没有包围盒时跳过并标注原因
运动学（kinematic）            按初始位姿停住、不受重力，但参与碰撞
未知类型                       跳过并标注原因
============================  ==========================================

⚠️ **摩擦/弹性只在文档或全局覆盖里出现时才下发**。
逐物体 ``physics.friction/restitution`` 优先读取；全局参数仍然覆盖逐物体值。
两者都没有时用 Rapier 默认值（0.5 / 0.0），后端不擅自设——否则与浏览器对不上。
基准测试 ``tests/test_consistency.py`` 锁的就是这件事。
"""

from __future__ import annotations

import json
import math
import random
import time
from collections.abc import Mapping
from dataclasses import dataclass, field
from itertools import product
from pathlib import Path
from typing import Any

import rapier3d as rp

# ---- 默认值（与前端一致） ------------------------------------------------

DEFAULT_GRAVITY_Y = -9.81
DEFAULT_DT = 1.0 / 60.0
DEFAULT_STEPS = 240

# 水平加速度上限（m/s²）。与前端 useAI.ts 的 MAX_ACCELERATION 同口径，
# 对账表登记在 docs/simulation-spec.md，改一侧必须改另一侧。
MAX_ACCELERATION = 30.0

# 请求体里认识的参数键。不在这里的键会被忽略，并如实报告给调用方。
_KNOWN_PARAM_KEYS = frozenset(
    {"gravityY", "friction", "restitution", "dt", "steps", "trace", "initialVelocityY"}
)

# 地面：固定刚体下移 0.1，碰撞体顶面因此落在 y=0
GROUND_TRANSLATION = (0.0, -0.1, 0.0)
GROUND_HALF_EXTENTS = (5.0, 0.1, 5.0)
GROUND_TOP_Y = 0.0

# 落地静止判定：速度低于 0.05 m/s 且与地面有接触
RESTING_SPEED = 0.05

# 穿透容差：位置低于「半高 - 0.01」才算真的穿进地面了。
# Rapier 允许一点点下沉（基准里静止高度是 0.4987，比半高低 1.3mm），
# 那不是穿透，是求解器的正常误差。
PENETRATION_TOLERANCE = 0.01

# trace 关闭时的采样间隔：每 10 步 + 最后一步
SAMPLE_INTERVAL = 10

SUPPORTED_TYPES = ("cube", "sphere", "ramp", "model")

# 楔形基准顶点/索引：与前端 `src/data/wedgeGeometry.json` 同一份文件。
# 前后端各写一份常量迟早会漂；这里直接读仓库里的共享数据。
_WEDGE_GEOMETRY_PATH = Path(__file__).resolve().parents[3] / "src" / "data" / "wedgeGeometry.json"


def _load_wedge_geometry() -> tuple[tuple[float, ...], tuple[int, ...]]:
    data = json.loads(_WEDGE_GEOMETRY_PATH.read_text(encoding="utf-8"))
    return tuple(float(v) for v in data["vertices"]), tuple(int(i) for i in data["indices"])


WEDGE_VERTICES, WEDGE_INDICES = _load_wedge_geometry()

# 前端立方体是 BoxGeometry(1,1,1)、球体是 SphereGeometry(0.5)，
# 基准尺寸都是 1（碰撞体半长/半径 = size/2）。
DEFAULT_SIZE = 1.0

# 模型网格碰撞的导入上限：与前端烘焙预算同口径（见 utils/modelCollision.ts）
MAX_MODEL_MESH_VERTICES = 5000
MAX_MODEL_MESH_TRIANGLES = 3000

SKIP_UNSUPPORTED_TYPE = "unsupported_type"
SKIP_MISSING_POSITION = "missing_position"
SKIP_MODEL_BOUNDS = "model_bounds_missing"


class SimulationError(Exception):
    """仿真跑不起来（参数非法、场景格式不对等）。"""


@dataclass(frozen=True)
class SimulationParams:
    """一次运行的物理参数。

    ``friction`` / ``restitution`` 是 ``None`` 表示**不下发**——
    用 Rapier 的默认值（0.5 / 0.0），与前端「只在被覆盖时才下发」一致。
    """

    gravity_y: float = DEFAULT_GRAVITY_Y
    friction: float | None = None
    restitution: float | None = None
    dt: float = DEFAULT_DT
    steps: int = DEFAULT_STEPS
    trace: bool = False
    initial_velocity_y: float = 0.0

    @classmethod
    def _parse(cls, raw: Mapping[str, Any]) -> tuple[SimulationParams, list[str]]:
        """解析并记下哪些键回落了默认值。解析逻辑只有这一份。"""
        defaulted: list[str] = []

        def take(key: str, caster: type, fallback: Any) -> Any:
            value, fell_back = _coerce(raw.get(key), caster, fallback)
            if fell_back and key in raw:
                defaulted.append(key)
            return value

        gravity_y = take("gravityY", float, DEFAULT_GRAVITY_Y)
        friction = take("friction", float, None)
        restitution = take("restitution", float, None)
        dt = take("dt", float, DEFAULT_DT)
        steps = take("steps", int, DEFAULT_STEPS)
        initial_velocity_y = take("initialVelocityY", float, 0.0)
        trace = bool(raw.get("trace", False))

        if dt <= 0:
            raise SimulationError(f"dt 必须大于 0，收到 {dt}")
        if steps <= 0:
            raise SimulationError(f"steps 必须大于 0，收到 {steps}")

        params = cls(
            gravity_y=gravity_y,
            friction=friction,
            restitution=restitution,
            dt=dt,
            steps=steps,
            trace=trace,
            initial_velocity_y=initial_velocity_y,
        )
        return params, sorted(defaulted)

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any] | None) -> SimulationParams:
        """从请求体里的 ``params`` 解析参数。

        未知键直接忽略：请求体是前端拼的，多一个键不该让整个任务失败。
        """
        if not raw:
            return cls()
        return cls._parse(raw)[0]

    @classmethod
    def resolve(
        cls, raw: Mapping[str, Any] | None
    ) -> tuple[SimulationParams, list[str], list[str]]:
        """解析参数，并如实报告被丢弃与被回落的键。

        供配置一致性校验用：声明参数 ≠ 生效参数时必须看得见。
        """
        if not raw:
            return cls(), [], []
        params, defaulted = cls._parse(raw)
        dropped = sorted(key for key in raw if key not in _KNOWN_PARAM_KEYS)
        return params, dropped, defaulted


@dataclass
class ObjectBinding:
    """一个场景物体在物理世界里的绑定。"""

    uuid: str
    type: str
    body: Any = None
    collider: Any = None
    half_height: float = 0.0
    initial_y: float = 0.0
    skipped: str | None = None
    reason: str | None = None
    is_static: bool = False


@dataclass
class SimulationWorld:
    """建好的物理世界。

    留着它是为了让测试能直接检查「场景到底被映射成了什么」，
    而不是只能看最终结果反推。
    """

    world: Any
    ground_collider: Any
    objects: list[ObjectBinding] = field(default_factory=list)
    skipped: list[ObjectBinding] = field(default_factory=list)

    @property
    def simulated(self) -> list[ObjectBinding]:
        return [obj for obj in self.objects if obj.skipped is None]


def _coerce(value: Any, caster: type, fallback: Any) -> tuple[Any, bool]:
    """返回 (值, 是否回落)。bool / None / 不可解析都算回落。"""
    if value is None or isinstance(value, bool):
        return fallback, True
    try:
        return caster(value), False
    except (TypeError, ValueError):
        return fallback, True


def _as_float(value: Any, fallback: float) -> float:
    return _coerce(value, float, fallback)[0]


def _vector(raw: Any, fallback: tuple[float, float, float]) -> tuple[float, float, float]:
    """读 ``{x, y, z}``，缺字段就用兜底值。"""
    if not isinstance(raw, Mapping):
        return fallback
    return (
        _as_float(raw.get("x"), fallback[0]),
        _as_float(raw.get("y"), fallback[1]),
        _as_float(raw.get("z"), fallback[2]),
    )


def _scale_factors(raw: Any) -> tuple[float, float, float]:
    """缩放取绝对值；0 视为 1（不允许把物体压成零体积）。

    与前端 ``applyScaleToCollider`` 的处理完全一致。
    """
    scale = _vector(raw, (1.0, 1.0, 1.0))
    factors = tuple(abs(value) or 1.0 for value in scale)
    return factors  # type: ignore[return-value]


def euler_xyz_to_quaternion(x: float, y: float, z: float) -> tuple[float, float, float, float]:
    """Three.js 的 ``Euler(x, y, z)``（默认 XYZ 序）→ 四元数 ``(qx, qy, qz, qw)``。

    前端写回刚体时走的就是这条路（``setFromEuler``），
    后端必须用同一套约定，否则旋转过的物体会躺在另一个朝向上。
    """
    cx, sx = math.cos(x / 2), math.sin(x / 2)
    cy, sy = math.cos(y / 2), math.sin(y / 2)
    cz, sz = math.cos(z / 2), math.sin(z / 2)

    # R = Rx * Ry * Rz（Three.js 'XYZ' 序的含义）
    m00 = cy * cz
    m01 = -cy * sz
    m02 = sy
    m10 = sx * sy * cz + cx * sz
    m11 = -sx * sy * sz + cx * cz
    m12 = -sx * cy
    m20 = -cx * sy * cz + sx * sz
    m21 = cx * sy * sz + sx * cz
    m22 = cx * cy

    trace = m00 + m11 + m22
    if trace > 0.0:
        s = math.sqrt(trace + 1.0) * 2
        qw = 0.25 * s
        qx = (m21 - m12) / s
        qy = (m02 - m20) / s
        qz = (m10 - m01) / s
    elif m00 > m11 and m00 > m22:
        s = math.sqrt(1.0 + m00 - m11 - m22) * 2
        qw = (m21 - m12) / s
        qx = 0.25 * s
        qy = (m01 + m10) / s
        qz = (m02 + m20) / s
    elif m11 > m22:
        s = math.sqrt(1.0 + m11 - m00 - m22) * 2
        qw = (m02 - m20) / s
        qx = (m01 + m10) / s
        qy = 0.25 * s
        qz = (m12 + m21) / s
    else:
        s = math.sqrt(1.0 + m22 - m00 - m11) * 2
        qw = (m10 - m01) / s
        qx = (m02 + m20) / s
        qy = (m12 + m21) / s
        qz = 0.25 * s
    return qx, qy, qz, qw


def _unit_or_none(value: Any) -> float | None:
    """逐物体摩擦/弹性：只接受 0~1 的有限数，非法值不覆盖。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not math.isfinite(value):
        return None
    return min(1.0, max(0.0, float(value)))


def _scaled_mesh(
    physics: Mapping[str, Any],
    size: float,
    sx: float,
    sy: float,
    sz: float,
) -> tuple[list[tuple[float, float, float]], list[tuple[int, int, int]]] | None:
    """读文档里的模型网格并按缩放放大；不成对/越界/超预算就整份丢弃。

    与前端 ``modelCollision.ts`` 同一套预算与坐标约定：
    顶点是模型局部坐标（缩放前），这里按物体的 size/scale 还原到世界尺寸。
    """
    raw_vertices = physics.get("meshVertices")
    raw_indices = physics.get("meshIndices")
    if not isinstance(raw_vertices, list) or not isinstance(raw_indices, list):
        return None
    if len(raw_vertices) < 9 or len(raw_vertices) % 3 != 0:
        return None
    if len(raw_vertices) > 3 * MAX_MODEL_MESH_VERTICES:
        return None
    if len(raw_indices) < 3 or len(raw_indices) % 3 != 0:
        return None
    if len(raw_indices) > 3 * MAX_MODEL_MESH_TRIANGLES:
        return None

    vertices: list[tuple[float, float, float]] = []
    for i in range(0, len(raw_vertices), 3):
        try:
            x = float(raw_vertices[i])
            y = float(raw_vertices[i + 1])
            z = float(raw_vertices[i + 2])
        except (TypeError, ValueError):
            return None
        if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(z)):
            return None
        vertices.append((x * size * sx, y * size * sy, z * size * sz))

    vertex_count = len(vertices)
    triangles: list[tuple[int, int, int]] = []
    for i in range(0, len(raw_indices), 3):
        a, b, c = raw_indices[i], raw_indices[i + 1], raw_indices[i + 2]
        for value in (a, b, c):
            if isinstance(value, bool) or not isinstance(value, int):
                return None
        if min(a, b, c) < 0 or max(a, b, c) >= vertex_count:
            return None
        triangles.append((a, b, c))
    return vertices, triangles


def _collider_builder(
    shape: str,
    params: SimulationParams,
    half_extents: tuple[float, float, float],
    radius: float,
    *,
    points: list[tuple[float, float, float]] | None = None,
    vertices: list[tuple[float, float, float]] | None = None,
    indices: list[tuple[int, int, int]] | None = None,
    friction: float | None = None,
    restitution: float | None = None,
    mass: float | None = None,
) -> Any:
    """建碰撞体。逐物体参数先下发，全局覆盖优先（与前端一致）。"""
    if shape == "cube":
        builder = rp.Collider.cuboid(*half_extents)
    elif shape == "trimesh":
        # 静态模型的网格级碰撞。Rapier 的 trimesh 只该挂在固定体上；
        # 调用方保证这一点，这里再兜一层退化几何的降级。
        try:
            builder = rp.Collider.trimesh(vertices or [], indices or [])
        except Exception:
            try:
                builder = rp.Collider.convex_hull(vertices or [])
            except Exception:
                builder = rp.Collider.cuboid(*half_extents)
    elif shape in ("ramp", "convex"):
        try:
            builder = rp.Collider.convex_hull(points or [])
        except Exception:
            # 凸包失败（退化几何等）时退回包围盒，至少不让整个任务失败
            builder = rp.Collider.cuboid(*half_extents)
    else:
        builder = rp.Collider.ball(radius)

    if friction is not None:
        builder = builder.friction(friction)
    if restitution is not None:
        builder = builder.restitution(restitution)
    if params.friction is not None:
        builder = builder.friction(params.friction)
    if params.restitution is not None:
        builder = builder.restitution(params.restitution)
    # 显式质量：与前端一样直接写 mass，避免用密度反推在模型/楔形上算错
    if mass is not None and mass > 0:
        builder = builder.mass(mass)
    return builder


def build_world(
    scene: Mapping[str, Any],
    params: SimulationParams,
    *,
    seed: int = 0,
    randomization: float = 0.0,
) -> SimulationWorld:
    """把场景文档映射成物理世界。

    这是「后端算出来的和浏览器一样」的关键一步：
    每一个参数都必须与前端一致，差一点都不行。

    ``randomization > 0`` 时，动态物体建好后、推进前按
    ``random.Random(f"{seed}:{uuid}")`` 给初始线速度加抖动（static 不加）。
    抖动发生在世界建好之后，因此同 seed + 同场景的结果完全可复现。
    """
    world = rp.PhysicsWorld(gravity=(0.0, params.gravity_y, 0.0))
    world.integration_parameters.dt = params.dt

    # 地面：固定刚体 + 碰撞体，顶面落在 y=0。
    # 场地边长读文档里的 worldSize（与编辑器/实验室/渲染页一致）；
    # 旧文档没有这一项时保持 10×10 的历史默认。
    world_size = _as_float(scene.get("worldSize"), 10.0) if isinstance(scene, Mapping) else 10.0
    ground_half = max(1.0, world_size) / 2
    ground_handle = world.add_body(
        rp.RigidBody.fixed(translation=GROUND_TRANSLATION),
        colliders=[rp.Collider.cuboid(ground_half, GROUND_HALF_EXTENTS[1], ground_half)],
    )
    ground_body = world.rigid_bodies[ground_handle]
    ground_collider = list(ground_body.colliders)[0]

    built = SimulationWorld(world=world, ground_collider=ground_collider)

    objects = scene.get("objects") if isinstance(scene, Mapping) else None
    if not isinstance(objects, list):
        objects = []

    for raw in objects:
        if not isinstance(raw, Mapping):
            continue
        binding = _add_object(world, raw, params)
        if randomization > 0 and binding.skipped is None and not binding.is_static:
            _apply_initial_jitter(binding, seed, randomization)
        built.objects.append(binding)
        if binding.skipped is not None:
            built.skipped.append(binding)

    return built


def _apply_initial_jitter(binding: ObjectBinding, seed: int, amplitude: float) -> None:
    """给动态物体的初始线速度加确定性抖动。

    RNG 按 ``f"{seed}:{uuid}"`` 播种：同 seed + 同物体 = 同抖动，
    与运行顺序无关；不同 seed 得到不同的初速度。
    只加在已有初速度上（``initialVelocityY`` 仍然生效）。
    """
    rng = random.Random(f"{seed}:{binding.uuid}")
    dx = rng.uniform(-amplitude, amplitude)
    dz = rng.uniform(-amplitude, amplitude)
    dy = rng.uniform(-amplitude, amplitude)
    velocity = binding.body.linvel
    binding.body.linvel = (velocity.x + dx, velocity.y + dy, velocity.z + dz)


def _add_object(world: Any, raw: Mapping[str, Any], params: SimulationParams) -> ObjectBinding:
    """把一个场景物体放进物理世界；不支持的类型跳过并写明原因。"""
    uuid = str(raw.get("uuid", ""))
    obj_type = str(raw.get("type", ""))

    if obj_type not in SUPPORTED_TYPES:
        return ObjectBinding(
            uuid=uuid,
            type=obj_type,
            skipped=SKIP_UNSUPPORTED_TYPE,
            reason=f"后端只支持 {'/'.join(SUPPORTED_TYPES)}；'{obj_type}' 没有对应的碰撞体",
        )

    position = raw.get("position")
    if not isinstance(position, Mapping):
        return ObjectBinding(
            uuid=uuid,
            type=obj_type,
            skipped=SKIP_MISSING_POSITION,
            reason="物体没有 position，无法确定初始位置",
        )

    # 前端的 physics.type 三态：static（地面/墙/障碍）、dynamic（落体）、
    # kinematic（运动学）。没写 physics 的物体按宽容约定继续当 dynamic 跑（历史行为）。
    physics = raw.get("physics")
    physics_type = "dynamic"
    if isinstance(physics, Mapping):
        physics_type = str(physics.get("type", "dynamic"))
    if physics_type not in ("static", "dynamic", "kinematic"):
        physics_type = "dynamic"

    translation = _vector(position, (0.0, 0.0, 0.0))
    rotation = _vector(raw.get("rotation"), (0.0, 0.0, 0.0))
    sx, sy, sz = _scale_factors(raw.get("scale"))
    size = _as_float(raw.get("size"), DEFAULT_SIZE)

    # 逐物体摩擦/弹性：文档里有就用，全局覆盖参数仍然优先
    obj_friction = _unit_or_none(physics.get("friction")) if isinstance(physics, Mapping) else None
    obj_restitution = (
        _unit_or_none(physics.get("restitution")) if isinstance(physics, Mapping) else None
    )
    # 只有文档显式写了 mass 才覆盖 Rapier 的默认密度：
    # 旧文档/演武场智能体没写 mass 时，仍按形状体积得到质量（历史行为）。
    raw_mass = physics.get("mass") if isinstance(physics, Mapping) else None
    obj_mass = (
        float(raw_mass)
        if isinstance(raw_mass, (int, float))
        and not isinstance(raw_mass, bool)
        and math.isfinite(raw_mass)
        and raw_mass > 0
        else None
    )
    body_mass = obj_mass if physics_type == "dynamic" else None

    if obj_type == "model":
        # 后端没有模型文件：优先用编辑期烘焙的凸包顶点；
        # 旧文档没有凸包时退回 halfExtents 盒状碰撞体；两者都没有才跳过。
        raw_half = physics.get("halfExtents") if isinstance(physics, Mapping) else None
        raw_points = physics.get("convexPoints") if isinstance(physics, Mapping) else None
        half_extents = None
        if isinstance(raw_half, Mapping):
            half_extents = (
                abs(_as_float(raw_half.get("x"), 0.5)) * sx,
                abs(_as_float(raw_half.get("y"), 0.5)) * sy,
                abs(_as_float(raw_half.get("z"), 0.5)) * sz,
            )

        points = None
        if isinstance(raw_points, list) and len(raw_points) >= 12 and len(raw_points) % 3 == 0:
            try:
                points = [
                    (
                        float(raw_points[i]) * size * sx,
                        float(raw_points[i + 1]) * size * sy,
                        float(raw_points[i + 2]) * size * sz,
                    )
                    for i in range(0, len(raw_points), 3)
                ]
            except (TypeError, ValueError):
                points = None

        # 静态模型优先网格级碰撞：凹模型用凸包会把洞填实。
        # 动态/运动学仍用凸包（Rapier 对动态 trimesh 的接触求解不可靠）。
        mesh = (
            _scaled_mesh(physics, size, sx, sy, sz)
            if physics_type == "static" and isinstance(physics, Mapping)
            else None
        )
        if mesh:
            fallback_half = half_extents or (1.0, 1.0, 1.0)
            builder = _collider_builder(
                "trimesh",
                params,
                fallback_half,
                0.0,
                vertices=mesh[0],
                indices=mesh[1],
                friction=obj_friction,
                restitution=obj_restitution,
                mass=body_mass,
            )
            half_height = max(abs(vertex[1]) for vertex in mesh[0])
        elif points:
            fallback_half = half_extents or (1.0, 1.0, 1.0)
            builder = _collider_builder(
                "convex",
                params,
                fallback_half,
                0.0,
                points=points,
                friction=obj_friction,
                restitution=obj_restitution,
                mass=body_mass,
            )
            half_height = max(abs(point[1]) for point in points)
        elif half_extents:
            builder = _collider_builder(
                "cube",
                params,
                half_extents,
                0.0,
                friction=obj_friction,
                restitution=obj_restitution,
                mass=body_mass,
            )
            half_height = half_extents[1]
        else:
            return ObjectBinding(
                uuid=uuid,
                type=obj_type,
                skipped=SKIP_MODEL_BOUNDS,
                reason="模型缺少 convexPoints/halfExtents，无法在没有模型文件时还原碰撞体",
            )
    elif obj_type == "cube":
        half_extents = (size / 2 * sx, size / 2 * sy, size / 2 * sz)
        builder = _collider_builder(
            "cube",
            params,
            half_extents,
            0.0,
            friction=obj_friction,
            restitution=obj_restitution,
            mass=body_mass,
        )
        half_height = half_extents[1]
    elif obj_type == "ramp":
        # 楔形：基准顶点逐轴乘缩放后建凸包（与前端同一份 wedgeGeometry.json）
        half_extents = (size / 2 * sx, size / 2 * sy, size / 2 * sz)
        points = [
            (
                WEDGE_VERTICES[i] * size * sx,
                WEDGE_VERTICES[i + 1] * size * sy,
                WEDGE_VERTICES[i + 2] * size * sz,
            )
            for i in range(0, len(WEDGE_VERTICES), 3)
        ]
        builder = _collider_builder(
            "ramp",
            params,
            half_extents,
            0.0,
            points=points,
            friction=obj_friction,
            restitution=obj_restitution,
            mass=body_mass,
        )
        half_height = half_extents[1]
    else:
        radius = size / 2 * (sx + sy + sz) / 3
        builder = _collider_builder(
            "sphere",
            params,
            (0.0, 0.0, 0.0),
            radius,
            friction=obj_friction,
            restitution=obj_restitution,
            mass=body_mass,
        )
        half_height = radius

    if physics_type == "static":
        # 静态刚体不吃重力也不吃初始速度：用户摆的地面/墙要真的固定住，
        # 不然会被落体撞飞（穿透深度爆表，结果整个不可信）。
        handle = world.add_body(
            rp.RigidBody.fixed(translation=translation),
            colliders=[builder],
        )
    elif physics_type == "kinematic":
        # 运动学刚体：不受重力/冲量，按初始位姿停住，但会与动态物体碰撞。
        # 批量仿真没有「逐帧改位姿」的脚本输入，因此它等价于一个可被移动的静态障碍。
        handle = world.add_body(
            rp.RigidBody.kinematic_position_based(translation=translation),
            colliders=[builder],
        )
    else:
        handle = world.add_body(
            rp.RigidBody.dynamic(
                translation=translation,
                linvel=(0.0, params.initial_velocity_y, 0.0),
            ),
            colliders=[builder],
        )
    body = world.rigid_bodies[handle]

    # 旋转：Rapier 的 builder 只收缩放轴角，前端给的是欧拉角，
    # 这里自己转成四元数再写回（与前端的 setFromEuler 同一套约定）。
    if any(rotation):
        qx, qy, qz, qw = euler_xyz_to_quaternion(*rotation)
        body.rotation = rp.Quaternion(qx, qy, qz, qw)

    collider = list(body.colliders)[0]
    return ObjectBinding(
        uuid=uuid,
        type=obj_type,
        body=body,
        collider=collider,
        half_height=half_height,
        initial_y=translation[1],
        # static / kinematic 都不吃抖动与「等待静止」判定
        is_static=physics_type != "dynamic",
    )


def _is_touching_ground(sim: SimulationWorld, binding: ObjectBinding) -> bool:
    """物体与地面是否有接触（用 Rapier 的窄相位，不靠位置猜）。"""
    if binding.collider is None:
        return False
    pair = sim.world.narrow_phase.contact_pair(sim.ground_collider, binding.collider)
    return bool(pair is not None and pair.has_any_active_contact)


def _speed(body: Any) -> float:
    vel = body.linvel
    return math.sqrt(vel.x * vel.x + vel.y * vel.y + vel.z * vel.z)


def _position_dict(body: Any) -> dict[str, float]:
    pos = body.translation
    return {"x": pos.x, "y": pos.y, "z": pos.z}


def _velocity_dict(body: Any) -> dict[str, float]:
    vel = body.linvel
    return {"x": vel.x, "y": vel.y, "z": vel.z}


def _sample_frames(steps: int, trace: bool) -> list[int]:
    """要记录哪些帧。

    ``trace`` 打开 → 每一步都记；关掉 → 每 10 步 + 最后一步。
    """
    if trace:
        return list(range(steps + 1))
    frames = list(range(0, steps + 1, SAMPLE_INTERVAL))
    if frames[-1] != steps:
        frames.append(steps)
    return frames


def run_once(
    scene: Mapping[str, Any],
    params: SimulationParams,
    *,
    index: int = 0,
    run_params: Mapping[str, Any] | None = None,
    seed: int = 0,
    randomization: float = 0.0,
) -> dict[str, Any]:
    """跑一次仿真，返回结果载荷（形状见后端计划的 §2.2）。

    ``run_params`` 是这次运行**实际生效**的参数（扫描时是被扫的那个值 +
    seed）；``seed`` / ``randomization`` 决定动态物体的初始速度抖动。
    """
    started = time.perf_counter()
    sim = build_world(scene, params, seed=seed, randomization=randomization)

    steps = params.steps
    sampled = set(_sample_frames(steps, params.trace))

    traces: dict[str, list[dict[str, Any]]] = {}
    resting_since: dict[str, int | None] = {}
    max_penetration: dict[str, float] = {}
    settled_at: int | None = None

    for binding in sim.simulated:
        traces[binding.uuid] = []
        # static 物体天然 settled：从「全场景稳定」判定里排除，
        # 悬空的墙/柱不能把 settled_at 拖成永远 null。
        resting_since[binding.uuid] = 0 if binding.is_static else None
        max_penetration[binding.uuid] = 0.0

    def _record(frame: int) -> None:
        for binding in sim.simulated:
            if frame in sampled:
                traces[binding.uuid].append(
                    {"frame": frame, "position": _position_dict(binding.body)}
                )

    _record(0)

    for frame in range(1, steps + 1):
        sim.world.step()
        _record(frame)

        everyone_settled = True
        for binding in sim.simulated:
            # static 结构与系统地面重叠是正常场景设计（用户地面/墙故意埋进
            # 场景），不算穿透；它也不参与落地判定。
            if not binding.is_static:
                depth = binding.half_height - binding.body.translation.y
                if depth > PENETRATION_TOLERANCE:
                    max_penetration[binding.uuid] = max(max_penetration[binding.uuid], depth)

            if resting_since[binding.uuid] is None:
                slow = _speed(binding.body) < RESTING_SPEED
                if slow and _is_touching_ground(sim, binding):
                    resting_since[binding.uuid] = frame
            if resting_since[binding.uuid] is None:
                everyone_settled = False

        if settled_at is None and everyone_settled and sim.simulated:
            settled_at = frame

    objects: list[dict[str, Any]] = []
    for binding in sim.objects:
        if binding.skipped is not None:
            objects.append(
                {
                    "uuid": binding.uuid,
                    "type": binding.type,
                    "skipped": binding.skipped,
                    "reason": binding.reason,
                }
            )
            continue

        # resting 说的是**最终状态**：速度够低且仍然贴着地面。
        # 中间某一步静止过不算——弹起来的物体最后并没有落地。
        # static 物体天然静止。
        at_rest = binding.is_static or (
            _speed(binding.body) < RESTING_SPEED and _is_touching_ground(sim, binding)
        )

        entry: dict[str, Any] = {
            "uuid": binding.uuid,
            "type": binding.type,
            "resting": at_rest,
            "settledAtFrame": resting_since[binding.uuid],
            "finalPosition": _position_dict(binding.body),
            "finalVelocity": _velocity_dict(binding.body),
            "penetrationDepth": max_penetration[binding.uuid],
        }
        if params.trace:
            entry["trace"] = traces[binding.uuid]
        objects.append(entry)

    fall_distance = 0.0
    for binding in sim.simulated:
        fall_distance = max(fall_distance, binding.initial_y - binding.body.translation.y)

    duration_ms = int((time.perf_counter() - started) * 1000)
    return {
        "index": index,
        "params": dict(run_params or {}),
        "durationMs": duration_ms,
        "objects": objects,
        "metrics": {
            "settledAtFrame": settled_at,
            "maxPenetration": max(max_penetration.values(), default=0.0),
            "totalFallDistance": fall_distance,
        },
    }


# 可扫描的参数维度。多维同时扫做笛卡尔积；同一维度不能重复出现。
SWEEP_PARAMS = ("gravityY", "friction", "restitution", "initialVelocityY")

# 缺省 seed：请求里不给 seeds 时只按 seed=0 跑一遍，与旧行为一致。
DEFAULT_SEED = 0


def normalize_sweeps(sweeps: Any) -> list[dict[str, Any]]:
    """校验并归一化扫描维度列表。

    每一项必须是 ``{param, values}``；维度重复会直接报错——
    两个维度扫同一个参数时「哪个值最终生效」说不清。
    """
    if not isinstance(sweeps, (list, tuple)):
        raise SimulationError("sweeps 必须是数组")

    cleaned: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in sweeps:
        if not isinstance(raw, Mapping):
            raise SimulationError("sweeps 的每一项都必须是 {param, values}")
        param = str(raw.get("param", ""))
        values = raw.get("values")
        if not isinstance(values, list) or not values:
            raise SimulationError(f"扫描维度 {param or '?'} 的 values 不能为空")
        if param not in SWEEP_PARAMS:
            raise SimulationError(f"未知的扫描维度：{param}；只支持 {'/'.join(SWEEP_PARAMS)}")
        if param in seen:
            raise SimulationError(f"同一个参数不能重复扫描：{param}")
        seen.add(param)
        cleaned.append({"param": param, "values": list(values)})
    return cleaned


def normalize_seeds(seeds: Any) -> list[int]:
    """校验 seed 列表：非负整数；空 / 缺省 = ``[0]``。"""
    if seeds is None:
        return [DEFAULT_SEED]
    if isinstance(seeds, (str, bytes)) or not isinstance(seeds, (list, tuple)):
        raise SimulationError("seeds 必须是整数数组")
    if not seeds:
        return [DEFAULT_SEED]

    normalized: list[int] = []
    for raw in seeds:
        # bool 是 int 的子类：True 不该被当成 seed 1
        if isinstance(raw, bool) or not isinstance(raw, int) or raw < 0:
            raise SimulationError(f"seeds 只能是非负整数，收到 {raw!r}")
        normalized.append(raw)
    return normalized


def normalize_randomization(value: Any) -> float:
    """校验抖动幅度：有限的非负数；缺省 / None = 0。"""
    if value is None or isinstance(value, bool):
        return 0.0
    try:
        amplitude = float(value)
    except (TypeError, ValueError) as exc:
        raise SimulationError(f"randomization 必须是数字，收到 {value!r}") from exc
    if not math.isfinite(amplitude) or amplitude < 0:
        raise SimulationError(f"randomization 必须是非负有限数，收到 {amplitude}")
    return amplitude


def parse_sweep_config(
    sweep: Mapping[str, Any] | None,
) -> tuple[list[Mapping[str, Any]], Any, Any]:
    """把存储 / 请求里的扫描配置归一成 ``(sweeps, seeds, randomization)``。

    兼容两种形状：

    * 旧：``{"param": ..., "values": [...]}``——单个维度；
    * 新：``{"sweeps": [...], "seeds": [...], "randomization": r}``。

    返回值里的 seeds / randomization 仍是原始值，由调用方决定缺省口径。
    """
    if not sweep:
        return [], None, None
    if "sweeps" in sweep or "seeds" in sweep or "randomization" in sweep:
        raw_sweeps = sweep.get("sweeps")
        if raw_sweeps is None:
            raw_sweeps = []
        if not isinstance(raw_sweeps, list):
            raise SimulationError("sweeps 必须是数组")
        return raw_sweeps, sweep.get("seeds"), sweep.get("randomization")
    # 旧的单维度写法：当作单元素列表
    return [sweep], None, None


def sweep_values(
    params: SimulationParams,
    sweep: Mapping[str, Any] | None = None,
    *,
    sweeps: Any = None,
    seeds: Any = None,
) -> list[dict[str, Any]]:
    """把扫描配置展开成一串「这次运行生效的参数」。

    每个 override 都带 ``seed``；没有扫描时按 seeds 各跑一次。
    多维度做笛卡尔积，seed 内层循环（同一组扫描值下 seed 连续排列）。
    显式的 ``sweeps`` / ``seeds`` 优先于 ``sweep`` 里的配置。
    """
    if sweeps is None:
        raw_sweeps, cfg_seeds, _ = parse_sweep_config(sweep)
        sweeps = raw_sweeps
        if seeds is None:
            seeds = cfg_seeds

    dimensions = normalize_sweeps(sweeps)
    seed_list = normalize_seeds(seeds)
    if not dimensions:
        return [{"seed": seed} for seed in seed_list]

    param_names = [dimension["param"] for dimension in dimensions]
    value_grid = [dimension["values"] for dimension in dimensions]

    overrides: list[dict[str, Any]] = []
    for combination in product(*value_grid):
        base = dict(zip(param_names, combination, strict=True))
        for seed in seed_list:
            # 扫描参数与 seed 的键不会重叠（seed 不是可扫维度），不产生重复键
            overrides.append({**base, "seed": seed})
    return overrides


def count_runs(
    sweep: Mapping[str, Any] | None = None,
    *,
    sweeps: Any = None,
    seeds: Any = None,
) -> int:
    """这次请求一共要跑几次 = 各维度取值数乘积 × seeds 数。

    不真正展开参数（避免大笛卡尔积先占内存），只做乘法；
    维度 / seed 非法时抛 ``SimulationError``。
    """
    if sweeps is None:
        raw_sweeps, cfg_seeds, _ = parse_sweep_config(sweep)
        sweeps = raw_sweeps
        if seeds is None:
            seeds = cfg_seeds

    dimensions = normalize_sweeps(sweeps)
    total = len(normalize_seeds(seeds))
    for dimension in dimensions:
        total *= len(dimension["values"])
    return total


def apply_sweep(params: SimulationParams, override: Mapping[str, Any]) -> SimulationParams:
    """把扫描值盖到参数上。

    ``seed`` 只是运行标识，不是物理参数——这里自然忽略它。
    """
    if not override:
        return params
    merged = {
        "gravityY": override.get("gravityY", params.gravity_y),
        "friction": override.get("friction", params.friction),
        "restitution": override.get("restitution", params.restitution),
        "dt": params.dt,
        "steps": params.steps,
        "trace": params.trace,
        "initialVelocityY": override.get("initialVelocityY", params.initial_velocity_y),
    }
    return SimulationParams.from_mapping(merged)


def _run_params_for(params: SimulationParams, override: Mapping[str, Any]) -> dict[str, Any]:
    """这次运行对外展示的参数：被扫的值 + seed。

    没有扫描时保持旧口径（默认重力 / 步长 / 步数快照），再补上 seed。
    """
    seed = int(override["seed"])
    swept = {key: value for key, value in override.items() if key != "seed"}
    if swept:
        return {**swept, "seed": seed}
    return {
        "gravityY": params.gravity_y,
        "dt": params.dt,
        "steps": params.steps,
        "seed": seed,
    }


def run_sweep(
    scene: Mapping[str, Any],
    params: SimulationParams,
    sweep: Mapping[str, Any] | None = None,
    *,
    sweeps: Any = None,
    seeds: Any = None,
    randomization: Any = None,
) -> list[dict[str, Any]]:
    """跑完整个扫描，返回每次运行的结果载荷。

    ``sweep`` 兼容旧的单维度字典，也可以直接传聚合配置
    ``{"sweeps": [...], "seeds": [...], "randomization": r}``（worker
    从库里读到的就是这一份）；显式关键字参数优先于 ``sweep`` 里的配置。
    """
    raw_sweeps, cfg_seeds, cfg_randomization = parse_sweep_config(sweep)
    if sweeps is None:
        sweeps = raw_sweeps
    if seeds is None:
        seeds = cfg_seeds
    if randomization is None:
        randomization = cfg_randomization
    amplitude = normalize_randomization(randomization)

    overrides = sweep_values(params, sweeps=sweeps, seeds=seeds)
    runs: list[dict[str, Any]] = []
    for index, override in enumerate(overrides):
        effective = apply_sweep(params, override)
        runs.append(
            run_once(
                scene,
                effective,
                index=index,
                run_params=_run_params_for(params, override),
                seed=int(override["seed"]),
                randomization=amplitude,
            )
        )
    return runs


def summarize(runs: list[Mapping[str, Any]]) -> dict[str, Any]:
    """把多次运行汇总成一段摘要。

    ``settledRuns`` 数的是「这次运行里**所有**物体都静止」的运行数——
    有一件没落地的就不算落地。
    """
    settled = 0
    max_penetration = 0.0
    for run in runs:
        metrics = run.get("metrics") or {}
        max_penetration = max(max_penetration, float(metrics.get("maxPenetration", 0.0)))
        objects = run.get("objects") or []
        simulated = [obj for obj in objects if "skipped" not in obj]
        if simulated and all(obj.get("resting") for obj in simulated):
            settled += 1
    return {
        "runs": len(runs),
        "settledRuns": settled,
        "maxPenetration": max_penetration,
    }
