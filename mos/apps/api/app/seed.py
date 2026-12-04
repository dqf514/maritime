from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Module, Role, Tenant, TenantModuleLicense, User, UserRole
from app.security import hash_password
from app.services.timeutil import utcnow_naive

CORE_MODULES = [
    ("platform", "Platform", True),
    ("shell", "Shell", True),
    ("identity", "Identity", True),
    ("tenancy", "Tenancy", True),
    ("license", "License", True),
    ("rbac", "RBAC", True),
    ("ai", "AI Hub", True),
    ("integration", "Integration Hub", True),
    ("apim", "API Management", True),
    ("i18n", "i18n & Terminology", True),
    ("notify", "Notifications", True),
    ("audit", "Audit", True),
    ("selfcheck", "SelfCheck", True),
    ("dataops", "DataOps", True),
    ("docs", "Documents", True),
    ("workflow", "Workflow", True),
    ("masterdata", "Master Data", False),
    ("estimate", "Estimate", False),
    ("chartering", "Chartering", False),
    ("operations", "Operations", False),
    ("laytime", "Laytime", False),
    ("finance", "Finance", False),
    ("email", "Email", False),
    ("analytics", "Analytics", False),
    ("twin", "Digital Twin", False),
    ("bunker", "Bunker", False),
    ("claims", "Claims", False),
    ("pooling", "Pooling", False),
    ("risk", "Risk", False),
    ("ship_mgmt", "Ship Management", False),
    ("emissions", "Emissions & FuelEU", False),
]


def seed_if_empty(db: Session) -> None:
    _ensure_module_catalog(db)
    if not db.scalar(select(Tenant).limit(1)):
        tenant = Tenant(
            name="Demo Shipping",
            code="demo",
            status="active",
            default_locale="en",
            default_timezone="UTC",
            profile_tier="M",
        )
        db.add(tenant)
        db.flush()
        _ensure_demo_licenses(db, tenant.id)
        db.commit()
    else:
        _ensure_demo_licenses(db)
    _ensure_platform_tenant(db)
    _ensure_tenant_roles_and_users(db)
    # 组织树要在用户建好之后挂 —— 目录种子（seed_saas_catalog）跑在演示租户
    # 之前，首次启动时那里拿不到 demo 租户。
    demo = db.scalar(select(Tenant).where(Tenant.code == "demo"))
    if demo is not None:
        seed_demo_org_tree(db, demo.id)
        seed_reporting_lines(db, demo.id)
    db.commit()


DEMO_DEPT_MAP = {
    "charterer@demo.marios": "CHARTER",
    "ops@demo.marios": "OPS",
    "finance@demo.marios": "FIN",
    "demurrage@demo.marios": "FIN",
    "tech@demo.marios": "TECH",
    "mgmt@demo.marios": "HQ",
    "admin@demo.marios": "HQ",
}


def seed_demo_org_tree(db: Session, tenant_id) -> None:
    """演示租户的组织树：HQ + 四个部门，并把演示用户挂进部门（幂等）。

    「团队看板」按部门分列 —— 人没挂上部门，看板就塌成「未分配部门」一列，
    组织视角就没了。
    """
    from app.models import User
    from app.models_saas import OrgUnit, UserOrgMembership

    root = db.scalar(select(OrgUnit).where(OrgUnit.tenant_id == tenant_id, OrgUnit.code == "HQ"))
    if root is None:
        root = OrgUnit(tenant_id=tenant_id, code="HQ", name="Headquarters", unit_type="company")
        db.add(root)
        db.flush()
    for code, name in (
        ("CHARTER", "Chartering"),
        ("OPS", "Operations"),
        ("FIN", "Finance"),
        ("TECH", "Technical & Compliance"),
    ):
        if not db.scalar(select(OrgUnit).where(OrgUnit.tenant_id == tenant_id, OrgUnit.code == code)):
            db.add(OrgUnit(tenant_id=tenant_id, parent_id=root.id, code=code, name=name, unit_type="dept"))
    # 会话是 autoflush=False —— 不显式 flush，下面按 code 查部门会查不到
    # 刚 add 的 CHARTER / OPS / FIN / TECH，结果人挂不进部门。
    db.flush()

    for email, code in DEMO_DEPT_MAP.items():
        user = db.scalar(select(User).where(User.tenant_id == tenant_id, User.email == email))
        unit = db.scalar(select(OrgUnit).where(OrgUnit.tenant_id == tenant_id, OrgUnit.code == code))
        if not user or not unit:
            continue
        if db.scalar(
            select(UserOrgMembership).where(
                UserOrgMembership.user_id == user.id, UserOrgMembership.org_unit_id == unit.id
            )
        ):
            continue
        # demote existing primary
        for m in db.scalars(
            select(UserOrgMembership).where(
                UserOrgMembership.user_id == user.id, UserOrgMembership.is_primary.is_(True)
            )
        ).all():
            m.is_primary = False
        db.add(UserOrgMembership(user_id=user.id, org_unit_id=unit.id, is_primary=True))
        if code == "HQ" and email == "admin@demo.marios" and not unit.manager_user_id:
            unit.manager_user_id = user.id
        if code != "HQ" and not unit.manager_user_id:
            unit.manager_user_id = user.id


# 演示租户的人的汇报线：admin → mgmt → 各业务岗。
# 与 OrgUnit.manager_user_id（部门经理）不同 —— 这里表达"甲汇报给乙"，
# 是任务中心"上级派给下级 / 下级不能派给上级"这条规则的依据。
DEMO_REPORTING_MAP = {
    "mgmt@demo.marios": "admin@demo.marios",
    "charterer@demo.marios": "mgmt@demo.marios",
    "ops@demo.marios": "mgmt@demo.marios",
    "finance@demo.marios": "mgmt@demo.marios",
    "demurrage@demo.marios": "mgmt@demo.marios",
    "tech@demo.marios": "mgmt@demo.marios",
}


def seed_reporting_lines(db: Session, tenant_id) -> int:
    """给演示租户建人的汇报线（幂等：已设过的不覆盖）。"""
    count = 0
    for email, manager_email in DEMO_REPORTING_MAP.items():
        user = db.scalar(select(User).where(User.tenant_id == tenant_id, User.email == email))
        manager = db.scalar(select(User).where(User.tenant_id == tenant_id, User.email == manager_email))
        if not user or not manager or user.id == manager.id:
            continue
        if user.manager_user_id is None:
            user.manager_user_id = manager.id
            count += 1
    return count


LICENSED_MODULES = {    "masterdata",
    "estimate",
    "chartering",
    "operations",
    "laytime",
    "finance",
    "email",
    "analytics",
    "twin",
    "dataops",
    "bunker",
    "claims",
    "pooling",
    "risk",
    "ship_mgmt",
    "emissions",
}


def _ensure_module_catalog(db: Session) -> None:
    for code, name, is_core in CORE_MODULES:
        existing = db.get(Module, code)
        if not existing:
            db.add(Module(code=code, name=name, is_core=is_core, description=name))
    db.flush()


def _ensure_demo_licenses(db: Session, tenant_id=None) -> None:
    if tenant_id is None:
        tenant = db.scalar(select(Tenant).where(Tenant.code == "demo"))
        if not tenant:
            return
        tenant_id = tenant.id
    now = datetime.now(timezone.utc)
    for code, _name, is_core in CORE_MODULES:
        if not (is_core or code in LICENSED_MODULES):
            continue
        exists = db.scalar(
            select(TenantModuleLicense).where(
                TenantModuleLicense.tenant_id == tenant_id,
                TenantModuleLicense.module_code == code,
            )
        )
        if not exists:
            db.add(
                TenantModuleLicense(
                    tenant_id=tenant_id,
                    module_code=code,
                    status="active",
                    activated_at=now,
                    features={},
                )
            )
    db.commit()


TENANT_ROLE_DEFS = [
    ("tenant_admin", "Tenant Admin", {"*": True}),
    ("chartering", "Chartering", {"estimate": True, "chartering": True, "email": True}),
    ("operations", "Operations", {"operations": True, "twin": True, "ship_mgmt": True}),
    ("finance", "Finance", {"finance": True}),
    ("demurrage", "Demurrage", {"laytime": True, "claims": True}),
    ("management", "Management", {"analytics": True, "twin": True, "ship_mgmt": True}),
    ("technical", "Technical / Superintendent", {"ship_mgmt": True, "operations": True, "twin": True}),
    ("viewer", "Viewer", {"read": True}),
]

DEMO_USERS = [
    ("admin@demo.marios", "Demo Admin", ["tenant_admin"]),
    ("charterer@demo.marios", "Alex Charterer", ["chartering"]),
    ("ops@demo.marios", "Olivia Ops", ["operations"]),
    ("finance@demo.marios", "Finn Finance", ["finance"]),
    ("demurrage@demo.marios", "Dana Demurrage", ["demurrage"]),
    ("mgmt@demo.marios", "Morgan Mgmt", ["management"]),
    ("tech@demo.marios", "Taylor Tech", ["technical"]),
]


def _ensure_role(db: Session, tenant_id, code: str, name: str, permissions: dict) -> Role:
    role = db.scalar(select(Role).where(Role.tenant_id == tenant_id, Role.code == code))
    if not role:
        role = Role(tenant_id=tenant_id, code=code, name=name, permissions=permissions)
        db.add(role)
        db.flush()
    return role


def _ensure_user_with_roles(db: Session, tenant_id, email: str, full_name: str, role_codes: list[str], password: str = "Demo1234!") -> None:
    from datetime import datetime

    user = db.scalar(select(User).where(User.tenant_id == tenant_id, User.email == email))
    if not user:
        user = User(
            tenant_id=tenant_id,
            email=email,
            full_name=full_name,
            password_hash=hash_password(password),
            status="active",
            locale="en",
            timezone="UTC",
            email_verified_at=utcnow_naive(),
        )
        db.add(user)
        db.flush()
    elif getattr(user, "email_verified_at", None) is None:
        user.email_verified_at = utcnow_naive()
    existing = set(
        db.scalars(select(Role.code).join(UserRole, UserRole.role_id == Role.id).where(UserRole.user_id == user.id)).all()
    )
    for code in role_codes:
        if code in existing:
            continue
        role = db.scalar(select(Role).where(Role.tenant_id == tenant_id, Role.code == code))
        if role:
            db.add(UserRole(user_id=user.id, role_id=role.id))
            existing.add(code)
    db.flush()


def _ensure_platform_tenant(db: Session) -> None:
    sys_tenant = db.scalar(select(Tenant).where(Tenant.code == "sys"))
    if not sys_tenant:
        sys_tenant = Tenant(
            name="MariOS Platform",
            code="sys",
            status="active",
            default_locale="en",
            default_timezone="UTC",
            profile_tier="E",
        )
        db.add(sys_tenant)
        db.flush()
    _ensure_role(db, sys_tenant.id, "platform_admin", "Platform Admin", {"platform": True})
    _ensure_user_with_roles(
        db,
        sys_tenant.id,
        "ops@marios.platform",
        "Platform Operator",
        ["platform_admin"],
        password="Ops1234!",
    )


def _ensure_tenant_roles_and_users(db: Session) -> None:
    for tenant in db.scalars(select(Tenant).where(Tenant.code != "sys")).all():
        for code, name, perms in TENANT_ROLE_DEFS:
            _ensure_role(db, tenant.id, code, name, perms)
        if tenant.code == "demo":
            for email, full_name, roles in DEMO_USERS:
                _ensure_user_with_roles(db, tenant.id, email, full_name, roles)


def seed_wave1_demo(db: Session) -> None:
    """Idempotent demo masterdata / AI / connectors for Wave 1."""
    from datetime import date
    from decimal import Decimal

    from app.models_wave1 import (
        AiProvider,
        AiSkillBinding,
        Company,
        ConnectorInstance,
        Counterparty,
        ExchangeRate,
        Port,
        Vessel,
    )

    tenant = db.scalar(select(Tenant).where(Tenant.code == "demo"))
    if not tenant:
        return

    if not db.scalar(select(Company).where(Company.tenant_id == tenant.id).limit(1)):
        db.add(Company(tenant_id=tenant.id, name="Demo Shipping Co", code="DEMO", base_currency="USD"))

    if not db.scalar(select(Vessel).where(Vessel.tenant_id == tenant.id).limit(1)):
        db.add(
            Vessel(
                tenant_id=tenant.id,
                name="MV DEMO WAVE",
                imo="9000001",
                flag="SG",
                vessel_type="Bulker",
                dwt=Decimal("58000"),
                speed_knots=Decimal("13.5"),
                consumption_sea=Decimal("28"),
                consumption_port=Decimal("3.5"),
            )
        )

    if not db.scalar(select(Port).limit(1)):
        db.add_all(
            [
                Port(
                    unlocode="SGSIN", name="Singapore", country="SG", timezone="Asia/Singapore",
                    latitude=Decimal("1.265"), longitude=Decimal("103.82"),
                ),
                Port(
                    unlocode="NLRTM", name="Rotterdam", country="NL", timezone="Europe/Amsterdam",
                    latitude=Decimal("51.925"), longitude=Decimal("4.479"),
                    is_eu=True,  # EU/EEA — drives EU ETS share inference (estimate_enrich)
                ),
                Port(
                    unlocode="CNTXG", name="Tianjin Xingang", country="CN", timezone="Asia/Shanghai",
                    latitude=Decimal("38.98"), longitude=Decimal("117.78"),
                ),
            ]
        )

    if not db.scalar(select(Counterparty).where(Counterparty.tenant_id == tenant.id).limit(1)):
        db.add(
            Counterparty(
                tenant_id=tenant.id,
                name="Atlantic Brokers Ltd",
                type="broker",
                country="GB",
                sanctions_status="clear",
            )
        )

    if not db.scalar(select(ExchangeRate).where(ExchangeRate.tenant_id == tenant.id).limit(1)):
        db.add(
            ExchangeRate(
                tenant_id=tenant.id,
                base_currency="USD",
                quote_currency="CNY",
                rate=Decimal("7.12000000"),
                rate_date=date.today(),
                source="seed",
            )
        )

    if not db.scalar(select(AiProvider).where(AiProvider.tenant_id == tenant.id).limit(1)):
        primary = AiProvider(
            tenant_id=tenant.id,
            name="Demo OpenAI Compatible",
            provider_type="openai_compatible",
            base_url="https://api.openai.com/v1",
            model_default="gpt-4o-mini",
            secret_ref="secret://demo/openai",
            status="active",
        )
        fallback = AiProvider(
            tenant_id=tenant.id,
            name="Demo Local Fallback",
            provider_type="openai_compatible",
            base_url="http://127.0.0.1:11434/v1",
            model_default="llama3.1",
            secret_ref="secret://demo/local",
            status="active",
        )
        db.add_all([primary, fallback])
        db.flush()
        db.add(
            AiSkillBinding(
                tenant_id=tenant.id,
                skill_code="email.extract.recap",
                primary_provider_id=primary.id,
                fallback_provider_id=fallback.id,
                enabled=True,
            )
        )

    if not db.scalar(select(ConnectorInstance).where(ConnectorInstance.tenant_id == tenant.id).limit(1)):
        db.add(
            ConnectorInstance(
                tenant_id=tenant.id,
                connector_type="fx.manual",
                instance_name="Manual FX",
                status="active",
                config={},
                last_health={"ok": True, "message": "seed"},
            )
        )

    db.commit()

def seed_saas_catalog(db: Session) -> None:
    """Idempotent SaaS plans, meters, packs, payment providers, AI endpoints, demo workflows."""
    from datetime import date, timedelta
    from decimal import Decimal

    from app.models_saas import (
        PaymentProvider,
        PlatformAiEndpoint,
        SaaSPlan,
        TenantCompanyProfile,
        TenantSubscription,
        UsageMeterDef,
        UsagePack,
        WorkflowDefinition,
    )
    from app.services.saas_engine import credit_usage

    meters = [
        ("ai.tokens", "AI Tokens", "token", Decimal("0.000002")),
        ("api.calls", "API Calls", "count", Decimal("0.001")),
        ("storage.gb", "Object Storage", "gb", Decimal("0.02")),
    ]
    for code, name, unit, overage in meters:
        if not db.scalar(select(UsageMeterDef).where(UsageMeterDef.code == code)):
            db.add(UsageMeterDef(code=code, name=name, unit=unit, overage_price=overage, currency="USD"))

    # —— 套餐目录（定价口径 2026-12-04：按用户数收费，**不拆模块**）——
    #
    #  标准版 8,000 / 用户 / 年，3 用户起；全部功能开放；
    #  AI **不按 Token 计费**（模型由客户自备，我们只做接入支持）→ 套餐不带
    #  ai.tokens 配额；用量包（AI token 包）也不再对外销售（见下）。
    #  私有化：实施 500,000 起 + 年维护 20%（实施费与服务项走线下合同）。
    _all_modules = {m[0]: True for m in CORE_MODULES}
    plan_specs = [
        (
            "standard",
            "标准版 Standard",
            "按用户数订阅 —— 全部功能开放，3 用户起（8,000 / 用户 / 年）",
            "yearly",
            Decimal("8000"),
            Decimal("8000"),
            3,
            90,
            "standard",
        ),
        (
            "trial",
            "免费试用 Trial",
            "90 天 · 1 个用户 · 全部功能 · 到期转只读（数据保留 30 天）",
            "yearly",
            Decimal("0"),
            None,
            1,
            90,
            "trial",
        ),
        (
            "private",
            "私有化部署 Private",
            "部署到客户机房或专属云 —— 实施 500,000 起 + 年维护 20%（按项目报价）",
            "yearly",
            Decimal("500000"),
            None,
            None,
            None,
            "private",
        ),
    ]
    for code, name, desc, period, amount, per_seat, min_seats, trial_days, kind in plan_specs:
        existing = db.scalar(select(SaaSPlan).where(SaaSPlan.code == code))
        if existing:
            # 口径变更必须同步到已入库的套餐 —— 否则官网与后台目录两套价格并存
            existing.name = name
            existing.description = desc
            existing.billing_period = period
            existing.price_amount = amount
            existing.currency = "CNY"
            existing.price_per_seat = per_seat
            existing.min_seats = min_seats
            existing.trial_days = trial_days
            existing.plan_kind = kind
            existing.included_modules = dict(_all_modules)
            existing.included_quotas = {}
            existing.seat_limit = None
            existing.status = "active"
            continue
        db.add(
            SaaSPlan(
                code=code,
                name=name,
                description=desc,
                billing_period=period,
                price_amount=amount,
                currency="CNY",
                price_per_seat=per_seat,
                min_seats=min_seats,
                trial_days=trial_days,
                plan_kind=kind,
                included_modules=dict(_all_modules),
                included_quotas={},
                seat_limit=None,
            )
        )
    # 旧的分档套餐（starter / fleet / enterprise）下线 —— 不留两套价格
    for legacy_code in ("starter", "fleet", "enterprise"):
        legacy = db.scalar(select(SaaSPlan).where(SaaSPlan.code == legacy_code))
        if legacy is not None:
            legacy.status = "inactive"

    # 用量包：AI token 包**不对外销售**（口径：模型自备、不按 Token 计费、
    # 平台不抽成）—— 保留记录但下线，避免后台目录里出现第二套价格。
    packs = [
        ("ai_1m", "AI 1M tokens", "ai.tokens", Decimal("1000000"), Decimal("29")),
        ("ai_10m", "AI 10M tokens", "ai.tokens", Decimal("10000000"), Decimal("249")),
        ("api_100k", "API 100k calls", "api.calls", Decimal("100000"), Decimal("19")),
    ]
    for code, name, meter, qty, price in packs:
        row = db.scalar(select(UsagePack).where(UsagePack.code == code))
        if not row:
            db.add(UsagePack(code=code, name=name, meter_code=meter, quantity=qty, price_amount=price))
        elif code.startswith("ai_"):
            row.status = "inactive"

    for code, name, status in [
        ("manual", "Manual / Wire transfer", "active"),
        ("stripe", "Stripe", "adapter_pending"),
        ("alipay", "Alipay", "adapter_pending"),
        ("wechat_pay", "WeChat Pay", "adapter_pending"),
    ]:
        if not db.scalar(select(PaymentProvider).where(PaymentProvider.code == code)):
            db.add(PaymentProvider(code=code, name=name, status=status, config={}))

    if not db.scalar(select(PlatformAiEndpoint).where(PlatformAiEndpoint.code == "voyageos-gateway")):
        db.add(
            PlatformAiEndpoint(
                code="voyageos-gateway",
                name="MariOS AI Gateway",
                provider_type="openai_compatible",
                base_url="https://ai.marios.local/v1",
                model_default="marios-maritime-mini",
                meter_code="ai.tokens",
                tokens_per_call_est=1200,
                status="active",
            )
        )

    demo = db.scalar(select(Tenant).where(Tenant.code == "demo"))
    if demo:
        if not db.scalar(select(TenantCompanyProfile).where(TenantCompanyProfile.tenant_id == demo.id)):
            db.add(
                TenantCompanyProfile(
                    tenant_id=demo.id,
                    legal_name="Demo Shipping Pte Ltd",
                    display_name="Demo Shipping",
                    logo_url="/branding/logo.svg",
                    website="https://demo.marios.local",
                    tax_no="SG-DEMO-001",
                    address="1 Harbourfront Ave, Singapore",
                    brand_primary="#1a8a8a",
                )
            )
        # 组织树与部门归属（幂等）—— 与 seed_if_empty 共用同一实现。
        seed_demo_org_tree(db, demo.id)

        # 人的汇报线（任务中心"上级→下级"派单依据）在任务中心种子里建 ——
        # 这里（目录种子）跑在演示租户创建之前，租户还不存在。

        fleet = db.scalar(select(SaaSPlan).where(SaaSPlan.code == "fleet"))
        if fleet and not db.scalar(select(TenantSubscription).where(TenantSubscription.tenant_id == demo.id).limit(1)):
            sub = TenantSubscription(
                tenant_id=demo.id,
                plan_id=fleet.id,
                status="active",
                started_on=date.today(),
                current_period_end=date.today() + timedelta(days=30),
                auto_renew=True,
            )
            db.add(sub)
            db.flush()
            credit_usage(
                db,
                tenant_id=demo.id,
                meter_code="ai.tokens",
                quantity=Decimal("5000000"),
                ref_type="subscription",
                ref_id=str(sub.id),
                note="Seed Fleet Pro quota",
            )

        if not db.scalar(
            select(WorkflowDefinition).where(WorkflowDefinition.tenant_id == demo.id, WorkflowDefinition.code == "charter_approval")
        ):
            db.add(
                WorkflowDefinition(
                    tenant_id=demo.id,
                    code="charter_approval",
                    name="Charter activation approval",
                    entity_type="charter",
                    steps={
                        "steps": [
                            {"name": "Commercial review", "role_code": "management"},
                            {"name": "Tenant admin confirm", "role_code": "tenant_admin"},
                        ]
                    },
                    enabled=True,
                )
            )
        if not db.scalar(
            select(WorkflowDefinition).where(WorkflowDefinition.tenant_id == demo.id, WorkflowDefinition.code == "invoice_approval")
        ):
            db.add(
                WorkflowDefinition(
                    tenant_id=demo.id,
                    code="invoice_approval",
                    name="Invoice issue approval",
                    entity_type="invoice",
                    steps={"steps": [{"name": "Finance lead", "role_code": "finance"}]},
                    enabled=True,
                )
            )

    from app.models_saas import PlatformBranding

    if not db.scalar(select(PlatformBranding).limit(1)):
        db.add(PlatformBranding())

    # Identity defaults
    from app.services.identity import ensure_platform_identity, ensure_tenant_policy

    ensure_platform_identity(db)
    if demo:
        policy = ensure_tenant_policy(db, demo.id)
        # Demo stays friction-light unless tenant admin tightens
        policy.require_email_verify = False
        policy.microsoft_enabled = True
        policy.google_enabled = True
        policy.magic_link_enabled = True

    db.commit()
