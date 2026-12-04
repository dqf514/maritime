"""服务申请（公开收单）—— 试用 / 开通 / 报价 / 私有化。

口径（2026-12-04）：免费试用**需申请**；"正式开通的流程在网站上，具体以页面为准"。

公开端点只收**够报价的信息**，不收任何凭据（口令、密钥一律走邮件），
并按 IP 限流（别让公开端点变成 spam 入口）。
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Tenant
from app.models_service_request import ServiceRequest
from app.security import AuthContext, require_roles
from app.services.ratelimit import rate_limit
from app.services.timeutil import utcnow_naive

router = APIRouter(tags=["service-requests"])

#: 公开收单的限流：同一 IP 每小时 10 条
_submit_limit = rate_limit("public.service_request", max_hits=10, window_seconds=3600)


class ServiceRequestIn(BaseModel):
    kind: str = Field(default="trial", pattern="^(trial|activation|quote|private)$")
    company: str | None = None
    contact_name: str | None = None
    email: EmailStr
    phone: str | None = None
    country: str | None = None
    seats: int | None = Field(default=None, ge=1, le=100000)
    plan_code: str | None = None
    needs_private: bool = False
    needs_integration: bool = False
    needs_migration: bool = False
    message: str | None = Field(default=None, max_length=4000)


@router.post("/public/service-requests", status_code=201)
def submit_request(
    body: ServiceRequestIn,
    request: Request,
    _rl: None = Depends(_submit_limit),
    db: Session = Depends(get_db),
) -> dict:
    """公开提交申请 —— 落一条单子，平台侧在队列里处理。"""
    _ = request
    row = ServiceRequest(
        kind=body.kind,
        company=(body.company or "").strip() or None,
        contact_name=(body.contact_name or "").strip() or None,
        email=str(body.email).strip().lower(),
        phone=(body.phone or "").strip() or None,
        country=(body.country or "").strip() or None,
        seats=body.seats,
        plan_code=body.plan_code,
        needs_private=body.needs_private,
        needs_integration=body.needs_integration,
        needs_migration=body.needs_migration,
        message=(body.message or "").strip() or None,
        status="new",
    )
    db.add(row)
    db.commit()
    return {
        "id": str(row.id),
        "kind": row.kind,
        "status": row.status,
        "message": "Request received — we will contact you within one business day.",
    }


class ServiceRequestStatusIn(BaseModel):
    status: str = Field(pattern="^(new|in_review|approved|rejected)$")
    note: str | None = None


@router.get("/platform/saas/service-requests")
def list_requests(
    limit: int = 100,
    auth: AuthContext = Depends(require_roles("platform_admin")),
    db: Session = Depends(get_db),
) -> list[dict]:
    """平台侧队列 —— 试用/开通申请在这里处理。"""
    _ = auth
    rows = db.scalars(
        select(ServiceRequest).order_by(ServiceRequest.created_at.desc()).limit(min(limit, 500))
    ).all()
    return [
        {
            "id": str(r.id),
            "kind": r.kind,
            "company": r.company,
            "contact_name": r.contact_name,
            "email": r.email,
            "phone": r.phone,
            "country": r.country,
            "seats": r.seats,
            "plan_code": r.plan_code,
            "needs_private": r.needs_private,
            "needs_integration": r.needs_integration,
            "needs_migration": r.needs_migration,
            "message": r.message,
            "status": r.status,
            "created_at": r.created_at.isoformat() if r.created_at else None,
        }
        for r in rows
    ]


@router.patch("/platform/saas/service-requests/{request_id}")
def update_request(
    request_id: uuid.UUID,
    body: ServiceRequestStatusIn,
    auth: AuthContext = Depends(require_roles("platform_admin")),
    db: Session = Depends(get_db),
) -> dict:
    row = db.scalar(select(ServiceRequest).where(ServiceRequest.id == request_id))
    if not row:
        raise HTTPException(status_code=404, detail={"code": "REQUEST_NOT_FOUND"})
    row.status = body.status
    row.handled_by = auth.user_id
    row.handled_at = utcnow_naive()
    if body.note:
        row.message = f"{row.message or ''}\n[平台备注] {body.note}".strip()
    db.commit()
    return {"id": str(row.id), "status": row.status, "handled_at": row.handled_at.isoformat()}


@router.post("/platform/saas/service-requests/{request_id}/provision-trial")
def provision_trial(
    request_id: uuid.UUID,
    auth: AuthContext = Depends(require_roles("platform_admin")),
    db: Session = Depends(get_db),
) -> dict:
    """把一条**已批准的试用申请**开通成试用租户。

    两条硬规矩（避免试用变成"平台管理员的账号"）：

    1. **管理员账号 = 申请人自己的邮箱**，且**不设密码**（status=invited）——
       我们只发一次性邀请链接，让客户自己设密码。**绝不**用平台管理员的
       账号密码，也不生成一个"自动填好"的初始口令。
    2. 平台管理员只是**触发**开通（点一下），租户里的管理员是申请人。
    """
    _ = auth
    from app.models import Role, User, UserRole
    from app.models_saas import SaaSPlan
    from app.services.identity import create_challenge, send_mail
    from app.config import get_settings

    row = db.get(ServiceRequest, request_id)
    if not row:
        raise HTTPException(status_code=404, detail={"code": "REQUEST_NOT_FOUND"})
    if row.status not in ("approved", "in_review"):
        raise HTTPException(
            status_code=409,
            detail={"code": "REQUEST_NOT_APPROVED", "status": row.status},
        )
    email = (row.email or "").strip().lower()
    if not email:
        raise HTTPException(status_code=400, detail={"code": "REQUEST_NO_EMAIL"})

    # 平台管理员的账号**不能**被用作客户租户的管理员
    platform_admin_emails = {
        e.lower()
        for (e,) in db.execute(
            select(User.email)
            .join(UserRole, UserRole.user_id == User.id)
            .join(Role, Role.id == UserRole.role_id)
            .where(Role.code == "platform_admin")
        ).all()
    }
    if email in platform_admin_emails:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "PLATFORM_ACCOUNT_REJECTED",
                "message": "The platform administrator's account cannot be used as a customer tenant admin.",
            },
        )

    code = _unique_tenant_code(db, email, row.company)
    tenant = Tenant(
        name=(row.company or email.split("@")[0]),
        code=code,
        status="active",
        profile_tier="M",
        default_locale="en",
        default_timezone="UTC",
    )
    db.add(tenant)
    db.flush()

    role_defs = [
        ("tenant_admin", "Tenant Admin", {"*": True}),
        ("chartering", "Chartering", {"estimate": True, "chartering": True}),
        ("operations", "Operations", {"operations": True}),
        ("finance", "Finance", {"finance": True}),
        ("demurrage", "Demurrage", {"laytime": True, "claims": True}),
        ("management", "Management", {"analytics": True, "twin": True}),
        ("viewer", "Viewer", {"read": True}),
    ]
    role_map = {}
    for rcode, rname, perms in role_defs:
        r = Role(tenant_id=tenant.id, code=rcode, name=rname, permissions=perms)
        db.add(r)
        db.flush()
        role_map[rcode] = r

    # 管理员账号 = 申请人自己；**无口令**，走一次性邀请自己设密码
    admin = User(
        tenant_id=tenant.id,
        email=email,
        full_name=row.contact_name or email.split("@")[0],
        status="invited",
        password_hash=None,
        locale="en",
        timezone="UTC",
    )
    db.add(admin)
    db.flush()
    db.add(UserRole(user_id=admin.id, role_id=role_map["tenant_admin"].id))

    # 90 天试用（1 个席位）—— 席位许可随订阅发给这位申请人
    plan = db.scalar(select(SaaSPlan).where(SaaSPlan.code == "trial", SaaSPlan.status == "active"))
    if plan is None:
        raise HTTPException(status_code=500, detail={"code": "TRIAL_PLAN_MISSING"})
    from app.routers.saas import _apply_plan_to_tenant

    sub = _apply_plan_to_tenant(
        db,
        tenant_id=tenant.id,
        plan=plan,
        user_id=auth.user_id,
        grant_quotas=False,
        note=f"Trial provisioned from service request {row.id}",
        seats=1,
    )

    # 一次性邀请（72 小时有效）—— 客户自己设密码
    settings = get_settings()
    challenge, raw = create_challenge(
        db,
        purpose="invite",
        email=email,
        tenant_id=tenant.id,
        hours=72,
        payload={"role_codes": ["tenant_admin"], "full_name": admin.full_name},
    )
    link = f"{settings.web_public_base.rstrip('/')}/login/accept-invite?token={raw}"
    send_mail(
        db,
        to_email=email,
        subject="Your MariOS trial is ready",
        body=(
            "Your 90-day MariOS trial is ready (1 user, all modules).\n"
            f"Set your password here:\n{link}\n"
            "The trial does not renew automatically — it becomes read-only when it ends."
        ),
        purpose="invite",
        tenant_id=tenant.id,
        meta={"challenge_id": str(challenge.id)},
    )

    row.status = "approved"
    row.handled_by = auth.user_id
    row.handled_at = utcnow_naive()
    row.message = f"{row.message or ''}\n[平台备注] 已开通试用租户 {code}".strip()
    db.commit()
    return {
        "ok": True,
        "tenant_id": str(tenant.id),
        "tenant_code": tenant.code,
        "admin_email": admin.email,
        "trial_end": sub.trial_end.isoformat() if sub.trial_end else None,
        "seats": sub.seats,
        "invite_expires_at": challenge.expires_at.isoformat(),
        "note": "管理员账号为申请人本人，令牌通过邀请邮件发送（未设置初始密码）",
    }


def _unique_tenant_code(db: Session, email: str, company: str | None) -> str:
    """按申请人邮箱/公司名派生一个**唯一**的租户代码。"""
    import re

    base = (email.split("@")[-1] if "@" in email else (company or "trial"))
    base = base.split(".")[0]
    slug = re.sub(r"[^a-z0-9]+", "", base.lower()) or "trial"
    slug = slug[:20]
    code = slug
    n = 2
    while db.scalar(select(Tenant).where(Tenant.code == code)) is not None:
        code = f"{slug[:18]}{n}"
        n += 1
    return code


@router.get("/public/plans")
def public_plans(db: Session = Depends(get_db)) -> list[dict]:
    """公开的套餐与价格（对外报价页的数据源 —— 与官网同一份真相）。"""
    from app.models_saas import SaaSPlan

    rows = db.scalars(
        select(SaaSPlan).where(SaaSPlan.status == "active", SaaSPlan.is_public.is_(True)).order_by(SaaSPlan.price_amount)
    ).all()
    out = []
    for r in rows:
        out.append(
            {
                "code": r.code,
                "name": r.name,
                "description": r.description,
                "billing_period": r.billing_period,
                "price_amount": float(r.price_amount),
                "currency": r.currency,
                "price_per_seat": float(r.price_per_seat) if r.price_per_seat is not None else None,
                "min_seats": r.min_seats,
                "trial_days": r.trial_days,
                "plan_kind": r.plan_kind or "standard",
                "included_modules": r.included_modules or {},
            }
        )
    return out


@router.get("/public/pricing-policy")
def public_pricing_policy() -> dict:
    """对外价格的**规则**（口径 2026-12-04）—— 报价页与咨询口径共用一份。"""
    return {
        "currency": "CNY",
        "billing_period": "yearly",
        "standard_price_per_seat": 8000,
        "min_seats": 3,
        "volume_tiers": [
            {"min": 3, "max": 9, "price_per_seat": 8000},
            {"min": 10, "max": 29, "price_per_seat": 7200},
            {"min": 30, "max": 99, "price_per_seat": 6400},
            {"min": 100, "max": None, "price_per_seat": 5600},
        ],
        "implementation_fee": 30000,
        "private_deployment": {"implementation_from": 500000, "maintenance_rate": 0.2, "annual_from": 250000},
        "dedicated_tenant_from": 150000,
        "integration_per_person_day": 4000,
        "migration_from": 30000,
        "training_on_site": 8000,
        "training_online": 4000,
        "sla_from": 80000,
        "trial_days": 90,
        "trial_seats": 1,
        "refund_window_days": 7,
        "read_only_retention_days": 30,
        "multi_year_discount": 0.95,
        "notes": "价格为含税人民币价；一次实施费 30,000（3 用户首年合计 54,000）；私有化另行报价。",
    }
