import os
import shutil
from collections.abc import Generator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

# Isolate tests from developer SQLite file.
# PG integration runs (CI api-pg job) set TEST_DATABASE_URL and the suite runs
# against a disposable Postgres instead — see test_arch_guards.py / ci.yml.
os.environ["DATABASE_URL"] = os.environ.get("TEST_DATABASE_URL", "sqlite+pysqlite:///:memory:")
os.environ["LICENSE_DEV_UNLOCK"] = "all"
os.environ["JWT_SECRET"] = "test-secret"
# Demo data is seeded by the db_engine fixture; rate limiting is exercised in test_security_fixes.py
os.environ["SEED_DEMO"] = "true"
# 跳过 demo 二次补种（GL/期租/排期块等）——与固定键断言的测试冲突
os.environ["SEED_DEMO_EXTRA"] = "0"
os.environ["RATE_LIMIT_ENABLED"] = "false"
os.environ["JOB_WORKER_ENABLED"] = "false"
os.environ["MARIOS_LLM_OFF"] = "1"  # 测试零网络：LLM 抽取熔断（mock 除外）
# 启动种子由 conftest 的模板库负责，lifespan 不再重复灌（否则每个测试多花 ~3s）
os.environ["STARTUP_SEED"] = "false"

from app.db import Base, get_db  # noqa: E402
from app.models import Tenant  # noqa: E402
import app.models  # noqa: E402, F401
import app.models_audit  # noqa: E402, F401
import app.models_licensing  # noqa: E402, F401
import app.models_service_request  # noqa: E402, F401
import app.models_onboarding  # noqa: E402, F401
import app.models_task  # noqa: E402, F401
import app.models_task_center  # noqa: E402, F401
import app.models_wave1  # noqa: E402, F401
import app.models_vessel_ext  # noqa: E402, F401
import app.models_domain  # noqa: E402, F401
import app.models_saas  # noqa: E402, F401
import app.models_ship  # noqa: E402, F401
import app.models_identity  # noqa: E402, F401
import app.models_i18n  # noqa: E402, F401
import app.models_office  # noqa: E402, F401
import app.models_ops  # noqa: E402, F401
import app.models_recycle  # noqa: E402, F401
import app.models_reference  # noqa: E402, F401
import app.models_finance_ext  # noqa: E402, F401
import app.models_gl  # noqa: E402, F401
import app.models_time_charter  # noqa: E402, F401
import app.models_config  # noqa: E402, F401
import app.models_shipshore  # noqa: E402, F401
import app.models_ai  # noqa: E402, F401
import app.models_report  # noqa: E402, F401
import app.models_jobs  # noqa: E402, F401
import app.models_clause  # noqa: E402, F401
import app.models_cargo  # noqa: E402, F401
import app.models_charter_ext  # noqa: E402, F401
import app.models_rates  # noqa: E402, F401
import app.models_coa  # noqa: E402, F401
import app.models_trading  # noqa: E402, F401
import app.models_pooling  # noqa: E402, F401
import app.models_lightering  # noqa: E402, F401
import app.models_routine  # noqa: E402, F401
import app.models_reference_ext  # noqa: E402, F401
import app.models_interface  # noqa: E402, F401
import app.models_field_perms  # noqa: E402, F401
import app.models_doc  # noqa: E402, F401
import app.models_voyage_ext  # noqa: E402, F401
from app.main import app as fastapi_app  # noqa: E402
from app.seed import seed_if_empty, seed_saas_catalog, seed_wave1_demo  # noqa: E402
from app.seed_demo_flow import seed_full_demo_flow  # noqa: E402
from app.seed_i18n import seed_i18n  # noqa: E402
from app.services.platform_ops import bootstrap_ops_catalog  # noqa: E402
from app.services.reference_data import seed_reference_catalog
from app.services.clause_library import seed_clause_pack  # noqa: E402
from app.services.report_builder import seed_report_datasets  # noqa: E402
from app.services.config_service import seed_config_flag_presets  # noqa: E402
from app.seed_routine import seed_demo_routine_tasks, seed_platform_skills  # noqa: E402
from sqlalchemy import select as _select  # noqa: E402


def _build_seeded_engine(url: str):
    """建表 + 灌种子数据，返回 engine（不 dispose）。"""
    engine = create_engine(url)
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    with TestingSession() as db:
        seed_if_empty(db)
        seed_wave1_demo(db)
        seed_saas_catalog(db)
        seed_full_demo_flow(db)
        seed_i18n(db)
        bootstrap_ops_catalog(db)
        seed_reference_catalog(db)
        # 预置燃油区（ECA/EU ETS 多边形）—— estimate_enrich 测试依赖
        from app.services.fuel_zone_service import seed_preset_zones

        seed_preset_zones(db)
        seed_clause_pack(db)
        seed_report_datasets(db)
        seed_config_flag_presets(db)
        # 例行任务中枢：平台技能模板 + demo 试点任务
        seed_platform_skills(db)
        _demo = db.scalar(_select(Tenant).where(Tenant.code == "demo"))
        if _demo is not None:
            seed_demo_routine_tasks(db, _demo.id)
        db.commit()
    return engine


@pytest.fixture(scope="session")
def _template_db(tmp_path_factory):
    """整个会话只建库 + 灌种子一次；每个测试复制一份模板文件作为自己的库。

    旧实现是「每个测试 drop_all + create_all(216 张表) + 11 个 seed 函数」，
    实测固定开销 10–13 秒/测试，943 个用例全量要 4–7 小时 —— 没有人跑得动，
    于是「测试全绿」从来没有真正拦住过任何缺陷。模板库把它降到 <0.1 秒。
    """
    path = tmp_path_factory.mktemp("marios_template") / "template.db"
    engine = _build_seeded_engine(f"sqlite+pysqlite:///{path}")
    engine.dispose()
    return str(path)


@pytest.fixture()
def db_engine(request, _template_db, tmp_path):
    pg_url = os.environ.get("TEST_DATABASE_URL")
    if pg_url:
        # Postgres 集成模式：每测试重建 schema（字典序 drop/create），无内存池
        engine = create_engine(pg_url)
        Base.metadata.drop_all(bind=engine)
        Base.metadata.create_all(bind=engine)
        TestingSession = sessionmaker(bind=engine, autoflush=False, autocommit=False)
        with TestingSession() as db:
            seed_if_empty(db)
            seed_wave1_demo(db)
            seed_saas_catalog(db)
            seed_full_demo_flow(db)
            seed_i18n(db)
            bootstrap_ops_catalog(db)
            seed_reference_catalog(db)
            from app.services.fuel_zone_service import seed_preset_zones

            seed_preset_zones(db)
            seed_clause_pack(db)
            seed_report_datasets(db)
            seed_config_flag_presets(db)
            seed_platform_skills(db)
            _demo = db.scalar(_select(Tenant).where(Tenant.code == "demo"))
            if _demo is not None:
                seed_demo_routine_tasks(db, _demo.id)
            db.commit()
        yield engine
        Base.metadata.drop_all(bind=engine)
        engine.dispose()
        return

    # SQLite：复制模板库 → 每个测试一份完全独立的库文件
    dest = tmp_path / "test.db"
    shutil.copyfile(_template_db, dest)
    engine = create_engine(f"sqlite+pysqlite:///{dest}")
    engine._marios_db_path = str(dest)
    # 让 app 自身的 engine / SessionLocal 也指向这一个库：
    # lifespan 的 create_all 变成 no-op，直接使用 SessionLocal 的代码也能看到测试数据。
    import app.db as _db_mod
    import app.main as _main_mod

    _orig = (_db_mod.engine, _db_mod.SessionLocal, _main_mod.engine, _main_mod.SessionLocal)
    session_factory = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    _db_mod.engine = engine
    _db_mod.SessionLocal = session_factory
    _main_mod.engine = engine
    _main_mod.SessionLocal = session_factory
    try:
        yield engine
    finally:
        (_db_mod.engine, _db_mod.SessionLocal, _main_mod.engine, _main_mod.SessionLocal) = _orig
        engine.dispose()
    # 文件由 pytest 的 tmp_path 自动清理


@pytest.fixture()
def client(db_engine) -> Generator[TestClient, None, None]:
    TestingSession = sessionmaker(bind=db_engine, autoflush=False, autocommit=False)

    def _override_db() -> Generator[Session, None, None]:
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    fastapi_app.dependency_overrides[get_db] = _override_db
    with TestClient(fastapi_app) as c:
        yield c
    fastapi_app.dependency_overrides.clear()


@pytest.fixture()
def auth_headers(client: TestClient) -> dict[str, str]:
    r = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@demo.marios", "password": "Demo1234!", "tenant_code": "demo"},
    )
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture()
def oauth_stub(monkeypatch):
    """Enable dev stub OAuth for tests that exercise the stub flow (off by default)."""
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "oauth_allow_stub", True)


@pytest.fixture()
def mail_capture(monkeypatch):
    """Capture send_mail kwargs so tests can extract challenge tokens from email links."""
    import re
    from types import SimpleNamespace

    from app.routers import identity as identity_router

    sent: list[dict] = []
    real_send_mail = identity_router.send_mail

    def _capture(db, **kwargs):
        sent.append(kwargs)
        return real_send_mail(db, **kwargs)

    monkeypatch.setattr(identity_router, "send_mail", _capture)

    def _token(purpose: str) -> str:
        for kw in reversed(sent):
            if kw.get("purpose") == purpose:
                m = re.search(r"token=([^\s&]+)", kw.get("body") or "")
                if m:
                    return m.group(1)
        raise AssertionError(f"no mail captured for purpose={purpose}")

    return SimpleNamespace(sent=sent, extract_token=_token)
