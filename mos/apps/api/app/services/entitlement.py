"""租户权益 + 用户许可（跟人走）—— 定价口径在代码里的唯一落点。

口径（2026-12-04《软件定价与咨询口径》）：

============================  ==============================================
租户形态                        权益
============================  ==============================================
``demo``  公共 Demo            可浏览可操作；**不可导入、不可导出**；不占许可
``trial`` 90 天免费试用        全部功能（含导入导出）；1 个用户；到期转只读
``paid``  标准版（年付）       全部功能开放；**只有持许可的账号能写**
``free``  无订阅（现状）       按租户模块许可查表（历史行为，不受影响）
============================  ==============================================

三条硬规则：

1. **不拆模块** —— ``paid`` / ``trial`` / ``demo`` 三种形态对**所有模块**放行
   （许可轴不再按模块拦截）；**角色轴**照旧管"谁能写哪个模块"。
2. **只读账号不占数** —— 建号 / 加入不限；被指定了许可（:class:`UserLicense`）
   的账号才写得动。
3. **到期转只读、数据保留 30 天** —— 试用到期 / 订阅过期 → 全员只读，
   **不自动删数据**（与审计留痕、备份冲突；误删风险远大于收益）。

写闸只拦**写方法**（POST / PUT / PATCH / DELETE）；管理面（``/api/v1/admin/``、
``/api/v1/platform/``）与自助接口（``/api/v1/me``、``/api/v1/auth/``）豁免 ——
否则没人能管许可（死锁）。
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Tenant
from app.models_saas import SaaSPlan, TenantSubscription
from app.models_licensing import UserLicense

#: 写方法 —— 只有这些受"只读闸"约束
WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})

#: 豁免只读闸的路径前缀（管理面 / 自助面）
READONLY_EXEMPT_PREFIXES = (
    "/api/v1/admin/",
    "/api/v1/platform/",
    "/api/v1/auth/",
    "/api/v1/public/",
)

#: 精确豁免的路径（自助面）—— 用精确匹配而不是前缀，免得 "/api/v1/me" 顺带
#: 放行 "/api/v1/metrics"、"/api/v1/merchant…" 之类
READONLY_EXEMPT_EXACT = ("/api/v1/me", "/api/v1/me/")

#: 标准版许可码
STANDARD_LICENSE = "standard"


@dataclass(frozen=True)
class TenantEntitlement:
    """一个租户当下的权益快照（一次请求内缓存）。"""

    kind: str  # demo | trial | paid | free
    read_only: bool  # 全员只读（试用到期 / 订阅过期）
    seats_total: int | None  # 已购许可份额（None = 不限）
    seats_used: int  # 已指定的许可数
    trial_end: date | None
    period_end: date | None
    can_import: bool
    can_export: bool

    @property
    def modules_open(self) -> bool:
        """许可轴是否对全部模块放行（不拆模块）。

        只对**付费 / 试用**租户成立 —— "付费用户全部功能可用"。
        公共 Demo 走**模块许可表**（演示环境同样受模块边界约束，
        AI 工具等敏感入口仍按模块校验）；它与 demo 无关的差别只在
        导入导出限制与"不占许可"。
        """
        return self.kind in ("trial", "paid")

    @property
    def seats_left(self) -> int | None:
        if self.seats_total is None:
            return None
        return max(0, self.seats_total - self.seats_used)

    def to_dict(self) -> dict:
        return {
            "kind": self.kind,
            "read_only": self.read_only,
            "seats_total": self.seats_total,
            "seats_used": self.seats_used,
            "seats_left": self.seats_left,
            "trial_end": self.trial_end.isoformat() if self.trial_end else None,
            "period_end": self.period_end.isoformat() if self.period_end else None,
            "can_import": self.can_import,
            "can_export": self.can_export,
            "modules_open": self.modules_open,
        }


def _cache(db: Session) -> dict:
    """请求级缓存 —— 许可闸在一次请求里会被问很多次（700 处调用点）。"""
    return db.info.setdefault("_entitlement_cache", {})


def _active_subscription(db: Session, tenant_id: uuid.UUID) -> TenantSubscription | None:
    subs = db.scalars(
        select(TenantSubscription)
        .where(
            TenantSubscription.tenant_id == tenant_id,
            TenantSubscription.status.in_(["active", "trialing", "past_due"]),
        )
        .order_by(TenantSubscription.created_at.desc())
    ).all()
    return subs[0] if subs else None


def tenant_entitlement(db: Session, tenant_id: uuid.UUID) -> TenantEntitlement:
    """算出租户当下的权益（带请求级缓存）。"""
    cache = _cache(db)
    hit = cache.get(tenant_id)
    if hit is not None:
        return hit

    today = date.today()
    tenant = db.get(Tenant, tenant_id)
    sub = _active_subscription(db, tenant_id)
    seats_used = int(
        db.scalar(
            select(func.count())
            .select_from(UserLicense)
            .where(UserLicense.tenant_id == tenant_id, UserLicense.status == "active")
        )
        or 0
    )

    if tenant is not None and tenant.code == "demo":
        # 公共 Demo：可浏览可操作，但**不可导入、不可导出**（口径：
        # "demo 只做样例演示，用自己的数据一律付费"）。
        # 开发/测试环境默认不启用该限制（``PUBLIC_DEMO_RESTRICTED``）——
        # 否则本地跑导出/导入功能会被自己的规则拦住。
        from app.config import get_settings

        restricted = bool(get_settings().public_demo_restricted)
        ent = TenantEntitlement(
            kind="demo",
            read_only=False,
            seats_total=None,
            seats_used=seats_used,
            trial_end=None,
            period_end=None,
            can_import=not restricted,
            can_export=not restricted,
        )
    elif sub is not None and sub.status == "trialing":
        trial_end = sub.trial_end or sub.current_period_end
        expired = bool(trial_end and trial_end < today)
        ent = TenantEntitlement(
            kind="trial",
            read_only=expired,
            seats_total=sub.seats if sub.seats else None,
            seats_used=seats_used,
            trial_end=trial_end,
            period_end=sub.current_period_end,
            can_import=not expired,
            can_export=True,  # 到期转只读，但**数据要能拿走**（保留 30 天）
        )
    elif sub is not None and sub.status in ("active", "past_due"):
        period_end = sub.current_period_end
        expired = bool(period_end and period_end < today)
        ent = TenantEntitlement(
            kind="paid",
            read_only=expired,
            seats_total=sub.seats if sub.seats else None,
            seats_used=seats_used,
            trial_end=sub.trial_end,
            period_end=period_end,
            can_import=not expired,
            can_export=True,  # 同上：到期只读 ≠ 不让导出
        )
    else:
        ent = TenantEntitlement(
            kind="free",
            read_only=False,
            seats_total=None,
            seats_used=seats_used,
            trial_end=None,
            period_end=None,
            can_import=True,
            can_export=True,
        )

    cache[tenant_id] = ent
    return ent


def user_has_license(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID | None) -> bool:
    """这个人有没有被指定许可（许可跟人走）。"""
    if user_id is None:
        return False
    today = date.today()
    rows = db.scalars(
        select(UserLicense).where(
            UserLicense.tenant_id == tenant_id,
            UserLicense.user_id == user_id,
            UserLicense.status == "active",
        )
    ).all()
    for row in rows:
        if row.starts_on and row.starts_on > today:
            continue
        if row.ends_on and row.ends_on < today:
            continue
        return True
    return False


def is_write_exempt(path: str) -> bool:
    """管理面 / 自助面豁免只读闸（否则没人能管许可 → 死锁）。"""
    if any(path.startswith(p) for p in READONLY_EXEMPT_PREFIXES):
        return True
    return any(path == p or path.startswith(p) for p in READONLY_EXEMPT_EXACT)


#: 导出路径特征 —— 公共 Demo 禁止导出
_EXPORT_PATTERNS = ("/export", "/export-", "/preview/pdf", "/report.pdf")


def is_export_path(path: str) -> bool:
    return any(p in path for p in _EXPORT_PATTERNS)


#: 导入路径特征 —— 公共 Demo 禁止导入（往公共样例里塞自己的数据）
_IMPORT_PATTERNS = ("/api/v1/imports", "/forms/submit", "/upload-excel", "/upload")


def is_import_path(path: str) -> bool:
    return any(p in path for p in _IMPORT_PATTERNS)


def assert_write_allowed(db: Session, *, tenant_id: uuid.UUID, user_id: uuid.UUID | None, roles: list[str], method: str, path: str) -> None:
    """权益闸 —— 两道：

    1. **导入/导出能力**（公共 Demo：不可导入、不可导出）；
    2. **只读闸**：试用到期 / 订阅过期 → 全员只读；付费租户里**没有许可**
       的账号（只读账号，不占数）不能写。

    拒绝码：

    - ``EXPORT_NOT_ALLOWED`` / ``IMPORT_NOT_ALLOWED``
    - ``TENANT_READ_ONLY``：到期转只读（数据保留 30 天，不自动删）
    - ``LICENSE_REQUIRED``：这个账号没有许可
    """
    from fastapi import HTTPException

    ent = tenant_entitlement(db, tenant_id)
    if is_write_exempt(path):
        return
    if "platform_admin" in (roles or []):
        return

    if not ent.can_export and is_export_path(path):
        raise HTTPException(
            status_code=403,
            detail={
                "code": "EXPORT_NOT_ALLOWED",
                "message": "Export is not available for this tenant.",
            },
        )
    if not ent.can_import and is_import_path(path):
        raise HTTPException(
            status_code=403,
            detail={
                "code": "IMPORT_NOT_ALLOWED",
                "message": "Import is not available for this tenant.",
            },
        )

    if method.upper() not in WRITE_METHODS:
        return

    if ent.read_only:
        raise HTTPException(
            status_code=403,
            detail={
                "code": "TENANT_READ_ONLY",
                "message": "Subscription expired or trial ended — the tenant is read-only. Data is retained for 30 days.",
            },
        )
    if ent.kind == "paid" and not user_has_license(db, tenant_id, user_id):
        raise HTTPException(
            status_code=403,
            detail={
                "code": "LICENSE_REQUIRED",
                "message": "This account has no license. Ask the tenant administrator to assign one.",
                "seats_used": ent.seats_used,
                "seats_total": ent.seats_total,
            },
        )


def assign_license(db: Session, *, tenant_id: uuid.UUID, user_id: uuid.UUID, actor_id: uuid.UUID | None, source: str = "manual", note: str | None = None) -> UserLicense:
    """把一份许可指定给某人（跟人走）。席位已满 → ``SEAT_LIMIT_REACHED``。"""
    from fastapi import HTTPException

    ent = tenant_entitlement(db, tenant_id)
    if ent.seats_total is not None and ent.seats_used >= ent.seats_total:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "SEAT_LIMIT_REACHED",
                "message": "All licenses are assigned. Revoke one first or upgrade the plan.",
                "seats_total": ent.seats_total,
                "seats_used": ent.seats_used,
            },
        )
    row = db.scalar(
        select(UserLicense).where(UserLicense.tenant_id == tenant_id, UserLicense.user_id == user_id)
    )
    today = date.today()
    if row is None:
        row = UserLicense(
            tenant_id=tenant_id,
            user_id=user_id,
            license_code=STANDARD_LICENSE,
            source=source,
            status="active",
            starts_on=today,
            assigned_by=actor_id,
            note=note,
        )
        db.add(row)
    else:
        row.status = "active"
        row.source = source
        row.starts_on = today
        row.ends_on = None
        row.assigned_at = func.now()
        row.assigned_by = actor_id
        if note:
            row.note = note
    db.flush()
    _cache(db).pop(tenant_id, None)
    return row


def revoke_license(db: Session, *, tenant_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    """回收许可（许可跟人走：换人时先回收再指定）。"""
    row = db.scalar(
        select(UserLicense).where(UserLicense.tenant_id == tenant_id, UserLicense.user_id == user_id)
    )
    if row is None or row.status != "active":
        return False
    row.status = "revoked"
    db.flush()
    _cache(db).pop(tenant_id, None)
    return True


def plan_price_per_seat(plan: SaaSPlan | None) -> float | None:
    """每席位单价（优先 ``price_per_seat``，否则退回整包价 ÷ 席位）。"""
    if plan is None:
        return None
    if plan.price_per_seat is not None:
        return float(plan.price_per_seat)
    if plan.seat_limit:
        return float(plan.price_amount) / float(plan.seat_limit)
    return None
