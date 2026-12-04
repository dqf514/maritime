"""按用户数收费 + 许可跟人走 + 试用到期只读 —— 定价口径（2026-12-04）的行为契约。

口径要点：

- 8,000 / 用户 / 年，3 用户起；**不拆模块**（付费租户全部功能开放）；
- **许可跟人走**（Office 365 式）：管理员把许可指定给具体的人；只读账号不占数；
- 试用 90 天，到期转只读，数据保留 30 天（不自动删）；
- 公共 Demo 可浏览可操作，但不可导入、不可导出（能力开关，默认开，部署时关）。
"""

from __future__ import annotations

from datetime import date, timedelta


def _login(client, email: str, tenant: str, password: str = "Demo1234!"):
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password, "tenant_code": tenant})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _platform(client):
    return _login(client, "ops@marios.platform", "sys", "Ops1234!")


def _make_tenant(client, hp, code: str = "pricing_test"):
    """平台开一个租户 —— 返回 (tenant_id, admin_email, admin_headers)。"""
    r = client.post(
        "/api/v1/platform/tenants",
        headers=hp,
        json={
            "name": "Pricing Test Co",
            "code": code,
            "admin_email": f"admin@{code}.example",
            "admin_name": "Owner",
            "admin_password": "Passw0rd!23",
        },
    )
    assert r.status_code == 200, r.text
    from uuid import UUID

    body = r.json()
    tid = body.get("id") or body.get("tenant", {}).get("id")
    assert tid, body
    tid = UUID(str(tid))
    h = _login(client, f"admin@{code}.example", code, "Passw0rd!23")
    return tid, h


# ── 套餐目录必须与对外价格一致 ────────────────────────────────────────────
def test_plan_catalog_matches_public_pricing(client):
    plans = client.get("/api/v1/platform/saas/plans", headers=_platform(client)).json()
    rows = {p["code"]: p for p in plans}
    assert "standard" in rows, list(rows)
    std = rows["standard"]
    assert float(std["price_amount"]) == 8000.0
    assert std["currency"] == "CNY"
    assert std["billing_period"] == "yearly"
    assert std["min_seats"] == 3, "标准版 3 用户起"
    assert float(std["price_per_seat"]) == 8000.0
    # 不拆模块：全部模块开放
    assert std["included_modules"], "标准版应包含全部模块"
    # AI 不按 Token 计费 → 套餐不带 ai.tokens 配额
    assert "ai.tokens" not in (std["included_quotas"] or {})
    # 试用套餐：90 天
    assert rows["trial"]["trial_days"] == 90
    # 私有化：50 万起
    assert float(rows["private"]["price_amount"]) == 500000.0


# ── 许可跟人走 ────────────────────────────────────────────────────────────
def test_license_assign_and_revoke(client):
    hp = _platform(client)
    tid, h = _make_tenant(client, hp, code="licflow")
    # 平台开订阅：买 1 份许可
    assigned = client.post(
        f"/api/v1/platform/saas/tenants/{tid}/assign-plan",
        headers=hp,
        json={"plan_code": "standard", "grant_quotas": False, "seats": 1},
    )
    assert assigned.status_code == 200, assigned.text
    assert assigned.json()["seats"] == 1

    # 许可已随订阅发到管理员头上（否则租户一开订阅全员无许可，谁也动不了）
    lic = client.get("/api/v1/admin/licenses", headers=h)
    assert lic.status_code == 200, lic.text
    body = lic.json()
    assert body["seats_total"] == 1
    assert body["seats_used"] == 1
    assert body["seats_left"] == 0

    # 再要一份 → 席位已满
    users = client.get("/api/v1/admin/users", headers=h).json()
    assert users
    other = users[0]
    full = client.post(
        "/api/v1/admin/licenses/assign",
        headers=h,
        json={"user_id": other["id"]},
    )
    assert full.status_code == 409, full.text
    assert full.json()["detail"]["code"] == "SEAT_LIMIT_REACHED"

    # 回收 → 释放席位 → 可以再指定给别人（许可跟人走）
    rev = client.post("/api/v1/admin/licenses/revoke", headers=h, json={"user_id": other["id"]})
    assert rev.status_code == 200, rev.text


def test_unlicensed_account_cannot_write_in_paid_tenant(client):
    hp = _platform(client)
    tid, h = _make_tenant(client, hp, code="licwrite")
    client.post(
        f"/api/v1/platform/saas/tenants/{tid}/assign-plan",
        headers=hp,
        json={"plan_code": "standard", "grant_quotas": False, "seats": 1},
    )
    # 平台再开一个账号（无许可 → 只读账号，不占数）
    created = client.post(
        f"/api/v1/platform/tenants/{tid}/users",
        headers=hp,
        json={
            "email": "reader@licwrite.example",
            "full_name": "Read Only",
            "role_codes": ["tenant_admin"],
            "password": "Passw0rd!23",
            "send_email": False,
        },
    )
    assert created.status_code == 200, created.text
    h2 = _login(client, "reader@licwrite.example", "licwrite", "Passw0rd!23")

    # 读：可以
    r = client.get("/api/v1/masterdata/counterparties", headers=h2)
    assert r.status_code == 200, r.text
    # 写：没有许可 → 拒绝（只读账号，不占数）
    w = client.post(
        "/api/v1/masterdata/counterparties",
        headers=h2,
        json={"name": "Should Fail", "type": "charterer"},
    )
    assert w.status_code == 403, w.text
    assert w.json()["detail"]["code"] == "LICENSE_REQUIRED"


def test_licensed_account_can_write_in_paid_tenant(client):
    hp = _platform(client)
    tid, h = _make_tenant(client, hp, code="licok")
    client.post(
        f"/api/v1/platform/saas/tenants/{tid}/assign-plan",
        headers=hp,
        json={"plan_code": "standard", "grant_quotas": False, "seats": 3},
    )
    w = client.post(
        "/api/v1/masterdata/counterparties",
        headers=h,
        json={"name": "Licensed Co", "type": "charterer"},
    )
    assert w.status_code == 200, w.text


# ── 试用到期 → 全员只读 ──────────────────────────────────────────────────
def test_trialexpired_becomes_readonly(client):
    hp = _platform(client)
    tid, h = _make_tenant(client, hp, code="trialexp")
    client.post(
        f"/api/v1/platform/saas/tenants/{tid}/assign-plan",
        headers=hp,
        json={"plan_code": "trial", "grant_quotas": False},
    )
    # 试用中：能写
    ok = client.post(
        "/api/v1/masterdata/counterparties",
        headers=h,
        json={"name": "During Trial", "type": "charterer"},
    )
    assert ok.status_code == 200, ok.text

    # 把试用截止改到昨天 —— 到期转只读（数据保留 30 天，不自动删）
    from uuid import UUID as _UUID

    from app.db import SessionLocal
    from app.models_saas import TenantSubscription
    from sqlalchemy import select

    tid = _UUID(str(tid))
    with SessionLocal() as db:
        sub = db.scalar(select(TenantSubscription).where(TenantSubscription.tenant_id == tid))
        assert sub is not None
        sub.trial_end = date.today() - timedelta(days=1)
        sub.current_period_end = date.today() - timedelta(days=1)
        db.commit()

    # 读：还在（数据保留 30 天）
    r = client.get("/api/v1/masterdata/counterparties", headers=h)
    assert r.status_code == 200, r.text
    # 写：全员只读
    w = client.post(
        "/api/v1/masterdata/counterparties",
        headers=h,
        json={"name": "After Trial", "type": "charterer"},
    )
    assert w.status_code == 403, w.text
    assert w.json()["detail"]["code"] == "TENANT_READ_ONLY"


# ── 公共 Demo：可浏览可操作，不占许可 ─────────────────────────────────────
def test_demo_tenant_writes_without_license(client):
    h = _login(client, "admin@demo.marios", "demo")
    lic = client.get("/api/v1/admin/licenses", headers=h)
    assert lic.status_code == 200, lic.text
    body = lic.json()
    assert body["entitlement"]["kind"] == "demo"
    w = client.post(
        "/api/v1/masterdata/counterparties",
        headers=h,
        json={"name": "Demo Write Co", "type": "charterer"},
    )
    assert w.status_code == 200, w.text


# ── 退订要真的收回使用权 ─────────────────────────────────────────────────
def test_cancel_subscription_revokes_access(client, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "license_dev_unlock", "none")
    hp = _platform(client)
    tid, h = _make_tenant(client, hp, code="canceltest")
    client.post(
        f"/api/v1/platform/saas/tenants/{tid}/assign-plan",
        headers=hp,
        json={"plan_code": "standard", "grant_quotas": False, "seats": 2},
    )
    assert client.get("/api/v1/masterdata/counterparties", headers=h).status_code == 200
    cancel = client.post(f"/api/v1/platform/saas/tenants/{tid}/cancel-subscription", headers=hp)
    assert cancel.status_code == 200, cancel.text
    assert cancel.json()["licenses_revoked"] >= 1
    # 退订后：模块许可过期 → 业务端点不再放行（以前只改订阅状态，照样能用）
    after = client.get("/api/v1/masterdata/counterparties", headers=h)
    assert after.status_code == 403, after.text


# ── 公共 Demo：不可导入、不可导出（部署时用 PUBLIC_DEMO_RESTRICTED 打开）──
def test_public_demo_blocks_import_and_export(client, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "public_demo_restricted", True)
    h = _login(client, "admin@demo.marios", "demo")

    exp = client.get("/api/v1/export/counterparties.csv", headers=h)
    assert exp.status_code == 403, exp.text
    assert exp.json()["detail"]["code"] == "EXPORT_NOT_ALLOWED"

    imp = client.post(
        "/api/v1/imports/preview",
        headers=h,
        json={"entity": "counterparties", "format": "csv", "content": "name,type\nAcme,charterer\n"},
    )
    assert imp.status_code == 403, imp.text
    assert imp.json()["detail"]["code"] == "IMPORT_NOT_ALLOWED"

    # 普通读与写照常（demo 是样例演示，"能看能点"）
    assert client.get("/api/v1/masterdata/counterparties", headers=h).status_code == 200
    w = client.post(
        "/api/v1/masterdata/counterparties",
        headers=h,
        json={"name": "Demo Still Writable", "type": "charterer"},
    )
    assert w.status_code == 200, w.text


# ── 公开的申请入口与价格真相 ─────────────────────────────────────────────
def test_public_service_request_reaches_platform_queue(client):
    r = client.post(
        "/api/v1/public/service-requests",
        json={
            "kind": "trial",
            "company": "ACME Shipping",
            "contact_name": "Ali",
            "email": "ali@acme.example",
            "seats": 5,
            "needs_private": True,
        },
    )
    assert r.status_code == 201, r.text
    rid = r.json()["id"]
    hp = _platform(client)
    queue = client.get("/api/v1/platform/saas/service-requests", headers=hp).json()
    hit = next((x for x in queue if x["id"] == rid), None)
    assert hit is not None, queue
    assert hit["seats"] == 5 and hit["needs_private"] is True
    upd = client.patch(
        f"/api/v1/platform/saas/service-requests/{rid}",
        headers=hp,
        json={"status": "approved", "note": "报价已发"},
    )
    assert upd.status_code == 200, upd.text
    assert upd.json()["status"] == "approved"


def test_public_pricing_policy_matches_the_sales_doc(client):
    p = client.get("/api/v1/public/pricing-policy").json()
    assert p["currency"] == "CNY"
    assert p["standard_price_per_seat"] == 8000
    assert p["min_seats"] == 3
    assert p["implementation_fee"] == 30000
    assert p["private_deployment"]["implementation_from"] == 500000
    assert p["private_deployment"]["maintenance_rate"] == 0.2
    assert p["private_deployment"]["annual_from"] == 250000
    assert p["dedicated_tenant_from"] == 150000
    assert p["integration_per_person_day"] == 4000
    assert p["migration_from"] == 30000
    assert p["training_on_site"] == 8000 and p["training_online"] == 4000
    assert p["sla_from"] == 80000
    assert p["trial_days"] == 90 and p["trial_seats"] == 1
    assert p["refund_window_days"] == 7
    assert p["read_only_retention_days"] == 30
    assert p["multi_year_discount"] == 0.95
    tiers = p["volume_tiers"]
    assert [(t["min"], t["max"], t["price_per_seat"]) for t in tiers] == [
        (3, 9, 8000),
        (10, 29, 7200),
        (30, 99, 6400),
        (100, None, 5600),
    ]


def test_public_plans_endpoint_is_the_single_truth(client):
    plans = client.get("/api/v1/public/plans").json()
    codes = {p["code"] for p in plans}
    assert {"standard", "trial", "private"} <= codes
    std = next(p for p in plans if p["code"] == "standard")
    assert std["price_per_seat"] == 8000 and std["min_seats"] == 3
    assert std["currency"] == "CNY"


# ── 试用开通：绝不自动填平台管理员的账号密码 ─────────────────────────────
def test_tenant_admin_email_cannot_be_platform_admin(client):
    """客户租户的管理员**不能**是平台管理员本人。"""
    hp = _platform(client)
    r = client.post(
        "/api/v1/platform/tenants",
        headers=hp,
        json={
            "name": "Bad Co",
            "code": "badco",
            "admin_email": "ops@marios.platform",
            "admin_name": "Owner",
            "admin_password": "Passw0rd!23",
        },
    )
    assert r.status_code == 400, r.text
    assert r.json()["detail"]["code"] == "PLATFORM_ACCOUNT_REJECTED"


def test_provision_trial_uses_applicant_account_without_password(client):
    """开通试用：管理员是**申请人自己**、**没有口令**（走一次性邀请）。"""
    hp = _platform(client)
    req = client.post(
        "/api/v1/public/service-requests",
        json={
            "kind": "trial",
            "company": "Ocean Express",
            "contact_name": "Lin",
            "email": "lin@ocean.example",
            "seats": 1,
        },
    )
    assert req.status_code == 201, req.text
    rid = req.json()["id"]

    appr = client.patch(
        f"/api/v1/platform/saas/service-requests/{rid}",
        headers=hp,
        json={"status": "approved"},
    )
    assert appr.status_code == 200, appr.text

    prov = client.post(f"/api/v1/platform/saas/service-requests/{rid}/provision-trial", headers=hp)
    assert prov.status_code == 200, prov.text
    body = prov.json()
    assert body["admin_email"] == "lin@ocean.example"
    assert body["seats"] == 1
    assert body["trial_end"], "试用应有到期日"
    # 响应里**不得**出现任何口令
    assert "password" not in str(body).lower()

    # 管理员账号是申请人本人，且**没有口令**（status=invited，等邀请设置）
    from uuid import UUID as _UUID

    from sqlalchemy import select

    from app.db import SessionLocal
    from app.models import User

    tenant_id = _UUID(str(body["tenant_id"]))
    with SessionLocal() as db:
        admin = db.scalar(
            select(User).where(User.tenant_id == tenant_id, User.email == "lin@ocean.example")
        )
        assert admin is not None
        assert admin.status == "invited"
        assert not admin.password_hash, "试用管理员不应有初始口令"

    # 申请人能登录试用（凭邀请设置的密码由邀请流程处理），此处只验接口契约
    subs = client.get("/api/v1/public/pricing-policy")
    assert subs.status_code == 200


def test_provision_trial_rejects_platform_admin_account(client):
    hp = _platform(client)
    req = client.post(
        "/api/v1/public/service-requests",
        json={"kind": "trial", "email": "ops@marios.platform", "company": "X"},
    )
    rid = req.json()["id"]
    client.patch(
        f"/api/v1/platform/saas/service-requests/{rid}",
        headers=hp,
        json={"status": "approved"},
    )
    prov = client.post(f"/api/v1/platform/saas/service-requests/{rid}/provision-trial", headers=hp)
    assert prov.status_code == 400, prov.text
    assert prov.json()["detail"]["code"] == "PLATFORM_ACCOUNT_REJECTED"
