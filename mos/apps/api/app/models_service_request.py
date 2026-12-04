"""服务申请单（试用 / 开通 / 报价 / 私有化）—— 公开入口收单，平台侧审批。

口径（2026-12-04）：免费试用**需申请**；正式开通的流程在网站上，
支付与合同方式由商务在报价时确认。
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, Integer, Text, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class ServiceRequest(Base):
    """一条服务申请（试用 / 开通 / 报价 / 私有化）。

    不存敏感信息 —— 只留够"能联系上、能报价"的字段；凭据一律走邮件，
    不落库。
    """

    __tablename__ = "service_requests"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    #: trial（免费试用）| activation（正式开通）| quote（要报价）| private（私有化）
    kind: Mapped[str] = mapped_column(Text, default="trial")
    company: Mapped[str | None] = mapped_column(Text)
    contact_name: Mapped[str | None] = mapped_column(Text)
    email: Mapped[str] = mapped_column(Text, nullable=False)
    phone: Mapped[str | None] = mapped_column(Text)
    country: Mapped[str | None] = mapped_column(Text)
    #: 预计使用人数（按用户数收费 —— 报价要用）
    seats: Mapped[int | None] = mapped_column(Integer)
    plan_code: Mapped[str | None] = mapped_column(Text)
    #: 是否需要私有化 / 对接 / 迁移
    needs_private: Mapped[bool] = mapped_column(default=False)
    needs_integration: Mapped[bool] = mapped_column(default=False)
    needs_migration: Mapped[bool] = mapped_column(default=False)
    message: Mapped[str | None] = mapped_column(Text)
    #: new | in_review | approved | rejected
    status: Mapped[str] = mapped_column(Text, default="new")
    handled_by: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    handled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
