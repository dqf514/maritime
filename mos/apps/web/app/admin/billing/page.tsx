"use client";

import { RefreshButton } from "@/components/RefreshButton";
import { msgOf, handled } from "@/lib/errors";
import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { PageHeader } from "@/components/PageHeader";
import { StateView } from "@/components/StateView";
import { Toolbar } from "@/components/Toolbar";
import { DataGrid } from "@/components/grid";
import type { ColumnDef } from "@/components/grid/types";
import { apiGet, apiListLicenses, apiPost, type LicenseEntitlement } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useListQuery } from "@/lib/useListQuery";
import { useToast } from "@/components/ToastProvider";

type PlanRow = Record<string, unknown>;
type PackRow = Record<string, unknown>;
type UsageRow = Record<string, unknown>;

function BillingPageInner() {
  const { t } = useI18n();
  const toast = useToast();
  const { page, limit, setQuery } = useListQuery();
  const [sub, setSub] = useState<Record<string, unknown> | null>(null);
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [packs, setPacks] = useState<PackRow[]>([]);
  const [wallet, setWallet] = useState<Array<{ meter_code: string; balance: number }>>([]);
  const [usage, setUsage] = useState<UsageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState("");
  // 权益快照（订阅形态 / 只读闸 / 席位）—— 端点仅租户管理员可读，取不到就不显示这条。
  const [ent, setEnt] = useState<LicenseEntitlement | null>(null);

  async function load() {
    setLoading(true);
    setLoadErr("");
    try {
      const [s, p, pk, w, u] = await Promise.all([
        apiGet("/api/v1/billing/subscription"),
        apiGet("/api/v1/platform/saas/plans"),
        apiGet("/api/v1/platform/saas/packs"),
        apiGet("/api/v1/billing/wallet"),
        apiGet("/api/v1/billing/usage"),
      ]);
      setSub(s);
      setPlans(p);
      setPacks(pk);
      setWallet(w);
      setUsage(u);
    } catch (e) {
      // 主列表失败必须走错误态，不能静默变成「暂无用量」（P1-4）。
      setLoadErr(msgOf(e, t("page.billing.admin_required", "需要租户管理员")));
      toast.error(msgOf(e, t("page.billing.admin_required", "需要租户管理员")));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 权益条：只读 / 试用 / 席位。取不到（例如不是租户管理员）就不显示 —— 不是错误。
  useEffect(() => {
    apiListLicenses()
      .then((d) => setEnt(d.entitlement))
      .catch((ex) => {
        console.warn("[billing] 权益快照读取失败", ex);
        setEnt(null);
      });
  }, []);

  // 分页（P1-28）：原来硬截断前 20 条且不可见 —— 现在分页 + 「共 N 条」。
  const totalPages = Math.max(1, Math.ceil(usage.length / limit));
  const safePage = Math.min(page, totalPages);
  const pagedUsage = useMemo(
    () => usage.slice((safePage - 1) * limit, safePage * limit),
    [usage, safePage, limit],
  );
  const setPage = (p: number) => setQuery({ page: p > 1 ? p : null });

  async function invokeAi() {
    const res = await apiPost("/api/v1/billing/ai/invoke-demo");
    toast.success(
      t("page.billing.ai_metered", "AI 计量: -{tokens} tokens，余额 {balance}", {
        tokens: res.tokens_charged,
        balance: res.balance,
      }),
    );
    await load();
  }

  const plan = (sub?.plan || null) as Record<string, unknown> | null;

  const planColumns = useMemo<ColumnDef<PlanRow>[]>(() => [
    {
      key: "name",
      title: t("page.billing.plan", "套餐"),
      minWidth: 200,
      value: (r) => String(r.name || ""),
      render: (v, r) => (
        <span>
          <b>{String(v)}</b>
          <div className="muted">{String(r.description || "")}</div>
        </span>
      ),
    },
    {
      key: "price",
      title: t("page.billing.price", "价格"),
      width: 180,
      value: (r) => `${String(r.price_amount)} ${String(r.currency)}`,
      render: (_v, r) => (
        <span>
          {String(r.price_amount)} {String(r.currency)} / {String(r.billing_period)}
        </span>
      ),
    },
    {
      key: "seat_limit",
      title: t("page.billing.seats", "席位"),
      width: 120,
      value: (r) => (r.seat_limit == null ? null : Number(r.seat_limit)),
      render: (_v, r) => {
        const total =
          r.seat_limit == null ? t("page.billing.seats_unlimited", "Unlimited") : String(r.seat_limit);
        // 当前套餐显示「已用 / 总量」—— 席位是买来的份额，要看到用了多少。
        const isCurrent = plan != null && String(plan.code) === String(r.code);
        if (isCurrent && ent) {
          return (
            <span>
              {t("page.billing.seats_used_total", "{used} / {total}", {
                used: ent.seats_used,
                total,
              })}
            </span>
          );
        }
        return <span>{total}</span>;
      },
    },
    {
      key: "status",
      title: t("common.status", "状态"),
      width: 130,
      value: (r) => String(r.code || ""),
      render: (_v, r) => {
        const current = plan && String(plan.code) === String(r.code) && String(sub?.status) === "active";
        return current ? (
          <span className="badge">{t("page.billing.current_badge", "当前套餐")}</span>
        ) : (
          <span className="muted">{t("page.billing.contact_platform", "联系平台开通")}</span>
        );
      },
    },
  ], [plan, sub?.status, ent, t]);

  const packColumns = useMemo<ColumnDef<PackRow>[]>(() => [
    { key: "name", title: t("page.billing.pack", "用量包"), minWidth: 160, value: (r) => String(r.name || "") },
    { key: "meter_code", title: t("page.billing.meter", "计量项"), width: 130, value: (r) => String(r.meter_code || "") },
    { key: "quantity", title: t("page.billing.qty", "数量"), width: 90, align: "right", value: (r) => String(r.quantity ?? "") },
    {
      key: "price",
      title: t("page.billing.price", "价格"),
      width: 120,
      value: (r) => `${String(r.price_amount)} ${String(r.currency)}`,
      render: (_v, r) => (
        <span>
          {String(r.price_amount)} {String(r.currency)}
        </span>
      ),
    },
  ], [t]);

  const usageColumns = useMemo<ColumnDef<UsageRow>[]>(() => [
    { key: "meter_code", title: t("page.billing.meter", "计量项"), width: 130, value: (r) => String(r.meter_code || "") },
    { key: "direction", title: t("page.billing.dir", "方向"), width: 90, value: (r) => String(r.direction || "") },
    { key: "quantity", title: t("page.billing.qty", "数量"), width: 90, align: "right", value: (r) => String(r.quantity ?? "") },
    { key: "note", title: t("common.notes", "备注"), minWidth: 180, value: (r) => String(r.note || "") },
  ], [t]);

  return (
    <AppShell>
      <PageHeader
        breadcrumb={[{ label: t("nav.admin", "Administration") }]}
        title={t("page.billing.title", "订阅与用量")}
        subtitle={t(
          "page.billing.sub_readonly",
          "查看当前套餐与用量。订阅与充值由平台管理员开通；线上支付开通后再支持自助下单。",
        )}
      />
      <Toolbar>
        <RefreshButton label={t("common.refresh", "Refresh")} className="btn btn-sm" onClick={() => load().catch(handled)} />
      </Toolbar>

      <div className="panel" style={{ borderLeft: "3px solid var(--accent, #1A9B96)" }}>
        <p style={{ margin: 0 }}>
          {t(
            "page.billing.platform_managed",
            "自助订阅/购买暂未开放。如需变更套餐或充值 AI 用量，请联系平台管理员（sys）。",
          )}{" "}
          <Link href="/help">{t("nav.help", "帮助中心")}</Link>
        </p>
      </div>

      {ent ? (
        <div className="panel">
          {ent.read_only ? (
            <p className="flash-err">
              {t(
                "page.billing.readonly_banner",
                "Your subscription expired — the tenant is read-only. Data is retained for 30 days.",
              )}
            </p>
          ) : null}
          {ent.kind === "trial" && !ent.read_only ? (
            <p className="flash-warn">
              {t("page.billing.trial_banner", "Trial until {date}", { date: ent.trial_end || "—" })}
            </p>
          ) : null}
          <p className="muted">
            {t("page.billing.seats_used", "Seats used")}: {ent.seats_used} ·{" "}
            {t("page.billing.seats_left", "Seats left")}:{" "}
            {ent.seats_left == null ? t("page.billing.seats_unlimited", "Unlimited") : ent.seats_left}
          </p>
        </div>
      ) : null}

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>{t("page.billing.current", "当前订阅")}</h3>
        {plan ? (
          <p>
            <b>{String(plan.name)}</b> ({String(plan.code)}) · {t("common.status", "状态")} {String(sub?.status)} ·{" "}
            {t("page.billing.renews", "到期")} {String(sub?.current_period_end || "—")}
          </p>
        ) : (
          <p>{t("page.billing.no_sub", "暂无有效订阅")}</p>
        )}
        <button className="btn" type="button" onClick={() => invokeAi().catch((e) => toast.error(msgOf(e)))}>
          {t("page.billing.invoke_ai", "试调用计量 AI（演示）")}
        </button>
      </div>

      <div className="workbench-grid" style={{ marginTop: "1rem" }}>
        {wallet.map((w) => (
          <div key={w.meter_code} className="wb-tile">
            <h3>{w.meter_code}</h3>
            <div className="metric">{w.balance.toLocaleString()}</div>
            <p>{t("page.billing.wallet_balance", "钱包余额")}</p>
          </div>
        ))}
        {!wallet.length ? (
          <div className="wb-tile">
            <h3>—</h3>
            <div className="metric">0</div>
            <p>{t("page.billing.wallet_empty", "尚无用量余额")}</p>
          </div>
        ) : null}
      </div>

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>{t("page.billing.plans", "套餐目录（只读）")}</h3>
        <DataGrid<PlanRow>
          columns={planColumns}
          data={plans}
          rowKey={(r) => String(r.code)}
          storageKey="admin_billing_plans_grid"
          emptyText={t("common.none", "无")}
          showFooter={false}
        />
      </div>

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>{t("page.billing.packs", "用量包目录（只读）")}</h3>
        <DataGrid<PackRow>
          columns={packColumns}
          data={packs}
          rowKey={(r) => String(r.code)}
          storageKey="admin_billing_packs_grid"
          emptyText={t("common.none", "无")}
          showFooter={false}
        />
      </div>

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>{t("page.billing.ledger", "用量流水")}</h3>
        <StateView
          loading={loading}
          error={loadErr || undefined}
          empty={!loadErr && !usage.length}
          emptyText={t("common.none", "无")}
          onRetry={() => void load()}
        >
          <DataGrid<UsageRow>
            columns={usageColumns}
            data={pagedUsage}
            rowKey={(r, i) => String(r.id ?? r.meter_code ?? i) + `_${i}`}
            storageKey="admin_billing_usage_grid"
            emptyText={t("common.none", "无")}
            showFooter={false}
          />
        </StateView>
        {!loadErr ? (
          <div className="dt-pagination">
            <span className="dt-page-info">
              {t("common.page_of", "{from}-{to} of {n}", {
                from: usage.length ? (safePage - 1) * limit + 1 : 0,
                to: Math.min(safePage * limit, usage.length),
                n: usage.length,
              })}
            </span>
            <span className="dt-page-btns">
              <button type="button" onClick={() => setPage(safePage - 1)} disabled={safePage <= 1} aria-label="prev">
                ‹
              </button>
              <button type="button" onClick={() => setPage(safePage + 1)} disabled={safePage >= totalPages} aria-label="next">
                ›
              </button>
            </span>
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}

// Next 16: useSearchParams（useListQuery）须位于 Suspense 边界内
export default function BillingPage() {
  return (
    <Suspense fallback={null}>
      <BillingPageInner />
    </Suspense>
  );
}
