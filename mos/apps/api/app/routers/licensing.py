"""许可分配（跟人走）—— 定价口径「按用户数收费」的管理面。

口径（2026-12-04）：

- 租户买下的份额是**许可池**，管理员把许可**指定给具体的人**（Office 365 式）；
- **只读账号不占数** —— 建号 / 加入不限，没被指定许可的账号写不了业务数据；
- 换人时先回收再指定（许可跟着人走）。

端点都在 ``/api/v1/admin`` 下 —— 租户管理员自己管；平台管理员在
``/api/v1/platform/saas`` 下给租户开订阅时决定买几份。
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import User
from app.models_licensing import UserLicense
from app.security import AuthContext, require_roles
from app.services.entitlement import (
    assign_license,
    revoke_license,
    tenant_entitlement,
    user_has_license,
)

router = APIRouter(prefix="/admin", tags=["licensing"])


class LicenseAssignIn(BaseModel):
    user_id: uuid.UUID
    note: str | None = None


def _user_out(db: Session, user: User, licensed: bool) -> dict:
    return {
        "id": str(user.id),
        "email": user.email,
        "full_name": user.full_name or "",
        "status": user.status,
        "licensed": licensed,
    }


@router.get("/licenses")
def list_licenses(
    auth: AuthContext = Depends(require_roles("tenant_admin")),
    db: Session = Depends(get_db),
) -> dict:
    """本租户的许可分配情况 + 席位用量。"""
    ent = tenant_entitlement(db, auth.tenant_id)
    users = db.scalars(
        select(User).where(User.tenant_id == auth.tenant_id, User.status != "deleted").order_by(User.created_at)
    ).all()
    licenses = {
        str(row.user_id): row
        for row in db.scalars(
            select(UserLicense).where(UserLicense.tenant_id == auth.tenant_id, UserLicense.status == "active")
        ).all()
    }
    items = []
    for u in users:
        row = licenses.get(str(u.id))
        items.append(
            {
                **_user_out(db, u, str(u.id) in licenses),
                "license_code": row.license_code if row else None,
                "source": row.source if row else None,
                "assigned_at": row.assigned_at.isoformat() if row and row.assigned_at else None,
            }
        )
    return {
        "entitlement": ent.to_dict(),
        "seats_total": ent.seats_total,
        "seats_used": ent.seats_used,
        "seats_left": ent.seats_left,
        "items": items,
    }


@router.post("/licenses/assign")
def assign(
    body: LicenseAssignIn,
    auth: AuthContext = Depends(require_roles("tenant_admin")),
    db: Session = Depends(get_db),
) -> dict:
    """把一份许可指定给某人（席位已满 → 409 SEAT_LIMIT_REACHED）。"""
    user = db.get(User, body.user_id)
    if not user or user.tenant_id != auth.tenant_id or user.status == "deleted":
        raise HTTPException(status_code=404, detail={"code": "USER_NOT_FOUND"})
    row = assign_license(
        db,
        tenant_id=auth.tenant_id,
        user_id=body.user_id,
        actor_id=auth.user_id,
        source="manual",
        note=body.note,
    )
    ent = tenant_entitlement(db, auth.tenant_id)
    return {
        "id": str(row.id),
        "user_id": str(row.user_id),
        "license_code": row.license_code,
        "status": row.status,
        "seats_used": ent.seats_used,
        "seats_total": ent.seats_total,
    }


@router.post("/licenses/revoke")
def revoke(
    body: LicenseAssignIn,
    auth: AuthContext = Depends(require_roles("tenant_admin")),
    db: Session = Depends(get_db),
) -> dict:
    """回收许可（换人时先回收，再指定给新人）。"""
    ok = revoke_license(db, tenant_id=auth.tenant_id, user_id=body.user_id)
    ent = tenant_entitlement(db, auth.tenant_id)
    return {"revoked": ok, "seats_used": ent.seats_used, "seats_total": ent.seats_total}


@router.get("/licenses/check")
def check_mine(
    auth: AuthContext = Depends(require_roles("tenant_admin")),
    db: Session = Depends(get_db),
) -> dict:
    """当前账号自己有没有许可（调试 / 状态栏自检用）。"""
    return {"licensed": user_has_license(db, auth.tenant_id, auth.user_id)}
