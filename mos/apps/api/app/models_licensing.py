"""用户级许可（跟人走）—— Office 365 式：租户买 N 份，管理员指定给具体的人。

定价口径（2026-12-04）：

- 按**用户数**收费，8,000 / 用户 / 年，3 用户起；不拆模块，付费租户全部功能开放；
- **许可跟人走**：租户买下的份额是"许可池"，管理员把许可指定给具体的人；
  换人时把许可转给新人（先回收、后指定）；
- **只读账号不占数** —— 建号 / 加入不限，只有被指定了许可的账号能写；
- 试用 90 天 / 1 用户，到期转只读，数据保留 30 天（**不自动删除**）；
- 公共 Demo 可浏览与操作，但**不可导入、不可导出**。

与 :class:`~app.models.TenantModuleLicense` 的区别：那张表是**租户 × 模块**
（"买没买这个模块"），这张表是**租户 × 用户**（"这个人有没有付费席位"）。
"""

from __future__ import annotations

import uuid
from datetime import date, datetime

from sqlalchemy import Date, DateTime, ForeignKey, Text, UniqueConstraint, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class UserLicense(Base):
    """一个账号一份许可。许可跟着人走 —— 换人时改 ``user_id`` 或回收后重新指定。"""

    __tablename__ = "user_licenses"
    __table_args__ = (UniqueConstraint("tenant_id", "user_id"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("tenants.id"), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("users.id"), nullable=False)
    #: 许可种类 —— 当前只有一种（标准版全功能）；留出扩展位
    license_code: Mapped[str] = mapped_column(Text, default="standard")
    #: 来源：plan（随订阅发放）| trial（试用发放）| manual（管理员手工指定）
    source: Mapped[str] = mapped_column(Text, default="plan")
    #: active | revoked
    status: Mapped[str] = mapped_column(Text, default="active")
    starts_on: Mapped[date | None] = mapped_column(Date)
    #: 许可到期（订阅到期时一并失效）；None = 跟随订阅
    ends_on: Mapped[date | None] = mapped_column(Date)
    assigned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    assigned_by: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("users.id"))
    note: Mapped[str | None] = mapped_column(Text)
