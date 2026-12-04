"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import { API_BASE } from "@/lib/api";
import { apiError, msgOf } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { PublicNav } from "@/components/PublicNav";

type VolumeTier = { min: number; max: number | null; price_per_seat: number };

type Policy = {
  currency: string;
  billing_period: string;
  standard_price_per_seat: number;
  min_seats: number;
  volume_tiers: VolumeTier[];
  implementation_fee: number;
  private_deployment: { implementation_from: number; maintenance_rate: number; annual_from: number };
  dedicated_tenant_from: number;
  integration_per_person_day: number;
  migration_from: number;
  training_on_site: number;
  training_online: number;
  sla_from: number;
  trial_days: number;
  trial_seats: number;
  refund_window_days: number;
  read_only_retention_days: number;
  multi_year_discount: number;
  notes?: string | null;
};

type Plan = {
  code: string;
  name: string;
  description?: string | null;
  billing_period: string;
  price_amount: number;
  currency: string;
  price_per_seat?: number | null;
  min_seats?: number | null;
  trial_days?: number | null;
  plan_kind: string;
};

type LoadState = "loading" | "ready" | "error";
type RequestKind = "trial" | "activation" | "private" | "quote";

type FormState = {
  kind: RequestKind;
  company: string;
  contact_name: string;
  email: string;
  phone: string;
  seats: string;
  needs_private: boolean;
  needs_integration: boolean;
  needs_migration: boolean;
  message: string;
};

const EMPTY_FORM: FormState = {
  kind: "trial",
  company: "",
  contact_name: "",
  email: "",
  phone: "",
  seats: "",
  needs_private: false,
  needs_integration: false,
  needs_migration: false,
  message: "",
};

/** 商务联系邮箱 —— 与对外网站一致（占位地址，上线前替换）。 */
const CONTACT_EMAIL = "contact@marios.example";

export default function PricingPage() {
  const { t, locale } = useI18n();

  const [state, setState] = useState<LoadState>("loading");
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [attempt, setAttempt] = useState(0);

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ tone: "ok" | "error"; text: string; id?: string } | null>(null);
  // 品牌（logo / 名称）—— 与落地页同源，导航栏外观一致
  const [brand, setBrand] = useState<{ product_name?: string; icon_url?: string } | null>(null);

  const load = useCallback(() => {
    const get = async <T,>(path: string): Promise<T> => {
      const res = await fetch(`${API_BASE}${path}`);
      if (!res.ok) {
        throw apiError("GET", path, res.status, await res.json().catch(() => ({})));
      }
      return (await res.json()) as T;
    };
    Promise.all([
      get<Policy>("/api/v1/public/pricing-policy"),
      get<Plan[]>("/api/v1/public/plans"),
      // 品牌（logo / 名称）—— 与落地页同一个来源，导航栏长得一模一样
      get<{ product_name?: string; icon_url?: string }>("/api/v1/public/branding").catch(
        (): { product_name?: string; icon_url?: string } => ({}),
      ),
    ])
      .then(([p, pl, brand]) => {
        setPolicy(p);
        setPlans(Array.isArray(pl) ? pl : []);
        setBrand(brand && brand.product_name ? brand : null);
        setState("ready");
      })
      .catch((ex) => {
        // 取不到价格数据必须让人看见 —— 页面显示错误态，而不是一片空白。
        console.warn("[pricing] load failed", ex);
        setState("error");
      });
  }, []);

  useEffect(() => {
    load();
  }, [load, attempt]);

  const numLocale = locale?.startsWith("zh") ? "zh-CN" : "en-US";
  const money = (n: number | null | undefined) => (n == null ? "—" : `¥${n.toLocaleString(numLocale)}`);

  const standardPlan = plans.find((p) => p.plan_kind === "standard") ?? null;
  const privatePlan = plans.find((p) => p.plan_kind === "private") ?? null;
  const perSeat = policy?.standard_price_per_seat ?? standardPlan?.price_per_seat ?? 8000;
  const minSeats = policy?.min_seats ?? 3;
  const tiers = policy?.volume_tiers ?? [];
  const privateDeployment = policy?.private_deployment;
  const trialDays = policy?.trial_days ?? 90;
  const trialSeats = policy?.trial_seats ?? 1;
  const retentionDays = policy?.read_only_retention_days ?? 30;
  const refundDays = policy?.refund_window_days ?? 7;
  const multiYear = policy?.multi_year_discount ?? 0.95;

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
  };

  async function submitRequest(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = form.email.trim();
    if (!email) {
      setResult({
        tone: "error",
        text: t("pricing.form.err_email", { en: "Please enter your email — we need it to reply.", zh: "请填写邮箱，我们需要用它回复你。" }),
      });
      return;
    }
    setSending(true);
    setResult(null);
    try {
      const res = await fetch(`${API_BASE}/api/v1/public/service-requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: form.kind,
          company: form.company.trim() || null,
          contact_name: form.contact_name.trim() || null,
          email,
          phone: form.phone.trim() || null,
          seats: form.seats ? Number(form.seats) : null,
          needs_private: form.needs_private,
          needs_integration: form.needs_integration,
          needs_migration: form.needs_migration,
          message: form.message.trim() || null,
        }),
      });
      if (!res.ok) {
        throw apiError("POST", "/api/v1/public/service-requests", res.status, await res.json().catch(() => ({})));
      }
      const data = (await res.json()) as { id?: string };
      setResult({
        tone: "ok",
        id: data?.id,
        text: t("pricing.form.ok", {
          en: "Request received — we will contact you within one business day.",
          zh: "已收到申请，我们会在一个工作日内联系你。",
        }),
      });
    } catch (ex) {
      const raw = ex instanceof Error ? ex.message : "";
      const generic = t("pricing.form.err_send", {
        en: "Could not send your request — please check your connection, or email us directly.",
        zh: "申请提交失败 —— 请检查网络，或直接发邮件联系我们。",
      });
      const human = !raw || /failed to fetch|network|load failed/i.test(raw) ? generic : msgOf(ex, generic);
      setResult({ tone: "error", text: human });
    } finally {
      setSending(false);
    }
  }

  const compareRows: { key: string; label: { en: string; zh: string }; cells: { en: string; zh: string }[] }[] = [
    {
      key: "modules",
      label: { en: "All modules open", zh: "全部模块开放" },
      cells: [
        {
          en: "Yes — estimate, charter, execution, laytime, documents, invoicing, analytics, risk, export.",
          zh: "是 —— 估算、租约、执行、装卸时间、单证、发票、分析、风控、导出全部可用。",
        },
        {
          en: "Yes — the same feature set as the cloud edition.",
          zh: "是 —— 与云端版功能完全一致。",
        },
        {
          en: "MariAI is part of the full feature set — no separate module fee.",
          zh: "MariAI 属于全功能之一，不另收模块费。",
        },
      ],
    },
    {
      key: "licence",
      label: { en: "Licence follows the person", zh: "许可跟人走" },
      cells: [
        {
          en: "The tenant admin assigns a licence to a named user.",
          zh: "租户管理员把许可指定给具体的人。",
        },
        {
          en: "Same rule — seat count is agreed per project.",
          zh: "同样规则 —— 席位数量按项目约定。",
        },
        {
          en: "Follows the edition the tenant is on.",
          zh: "跟随租户所在版本。",
        },
      ],
    },
    {
      key: "readonly",
      label: { en: "Read-only accounts are free", zh: "只读账号不占数" },
      cells: [
        { en: "Yes — viewers do not consume a seat.", zh: "是 —— 只读账号不占席位。" },
        { en: "Yes.", zh: "是。" },
        { en: "—", zh: "—" },
      ],
    },
    {
      key: "data",
      label: { en: "Where the data lives", zh: "数据存放位置" },
      cells: [
        { en: "Cloud, tenant-isolated multi-tenant deployment.", zh: "云端多租户隔离部署。" },
        { en: "Your server room or a dedicated cloud — never leaves your network.", zh: "客户机房或专属云 —— 数据不出内网。" },
        {
          en: "Prompts follow your business data — run a local model to keep everything in-house.",
          zh: "提示词随业务数据走 —— 用本地模型即可全程留在内网。",
        },
      ],
    },
    {
      key: "upgrade",
      label: { en: "How upgrades work", zh: "升级方式" },
      cells: [
        { en: "Automatic, no action needed.", zh: "云端自动升级，无需操作。" },
        {
          en: "Annual maintenance covers version upgrades and security patches.",
          zh: "年维护含版本升级与安全补丁。",
        },
        { en: "Ships with the edition it belongs to.", zh: "随所在版本一起升级。" },
      ],
    },
    {
      key: "support",
      label: { en: "Technical support", zh: "技术支持" },
      cells: [
        { en: "Standard support and ticketing.", zh: "标准支持与工单。" },
        {
          en: "Optional dedicated SLA + customer success (from ¥80,000 / year).",
          zh: "可选专属 SLA + 客户成功（¥80,000 / 年起）。",
        },
        { en: "Same as the edition it belongs to.", zh: "与所在版本一致。" },
      ],
    },
    {
      key: "model",
      label: { en: "Large-model inference", zh: "大模型推理" },
      cells: [
        {
          en: "Not required — the core chain never depends on an LLM.",
          zh: "不需要 —— 核心链路完全不依赖大模型。",
        },
        {
          en: "Local deployment recommended, data never leaves your network.",
          zh: "建议本地部署，数据不出内网。",
        },
        {
          en: "Bring your own model (local OpenAI-compatible service or your own API key). We do not charge tokens or take a cut.",
          zh: "模型自备（本地 OpenAI 协议服务或自有 API Key）—— 我们不按 Token 计费、不抽成。",
        },
      ],
    },
  ];

  const faqItems: { key: string; q: { en: string; zh: string }; a: { en: string; zh: string } }[] = [
    {
      key: "how",
      q: { en: "How is the software charged?", zh: "软件怎么收费？" },
      a: {
        en: "Per user: ¥8,000 per user per year, 3 users minimum. Every feature is included — nothing is charged per module. First-time implementation is ¥30,000 and covers configuration, data import and two training sessions, so 3 users cost ¥54,000 in the first year. Private deployment is priced per project, from ¥500,000.",
        zh: "按用户数收，8,000 一个用户一年，3 个用户起；功能全开，不按模块另收。首次上线有实施费 3 万，含配置、数据导入和两场培训，3 个用户首年一共 5.4 万。私有化不按这个算，50 万起，按项目实施报。",
      },
    },
    {
      key: "cheaper",
      q: { en: "Is there a cheaper option?", zh: "有没有便宜点 / 闲鱼价？" },
      a: {
        en: "Price is published per user count: 10+ users ¥7,200 each, 30+ ¥6,400, 100+ from ¥5,600 — that is the whole volume schedule. We do not sell licences off-platform.",
        zh: "价格按用户数统一报，闲鱼这边不收款也不另谈。10 个用户以上 7,200 一个，30 个以上 6,400，100 个以上 5,600 起 —— 这是明面上的量价。",
      },
    },
    {
      key: "modules",
      q: { en: "Can I buy a single module?", zh: "能不能只买一个模块？" },
      a: {
        en: "Modules are not sold separately. Buy user seats and every feature is available — simpler than negotiating per feature.",
        zh: "不拆模块，买用户就全部功能都能用。以前按模块算，客户老要纠结这个功能值不值，现在全开、按人头算，反而简单。",
      },
    },
    {
      key: "small",
      q: { en: "We are only one or two people — can we buy?", zh: "我们就一两个人用，能不能买？" },
      a: {
        en: "The standard edition starts at 3 users. With one or two people, explore the public demo first, or request the 90-day trial; if you sign, 3 users is the minimum.",
        zh: "标准版 3 个用户起。一两个人先用 demo 看流程，真要落地可以申请 90 天试用；确实要签再按 3 个用户起。",
      },
    },
    {
      key: "free",
      q: { en: "What is the difference between free and paid?", zh: "免费版和付费版差在哪？" },
      a: {
        en: "The public demo uses shared sample data — you can look and click, but not store your own data, export, or invite colleagues. The 90-day trial gives you your own data and every feature; when it ends the tenant becomes read-only. Paid customers keep their own data long-term, with Excel/PDF export, full permissions and an audit trail.",
        zh: "demo 是公共样例数据，能看能点，但不能存自己的数据、不能导出、也不能拉同事。免费试用 90 天，能用自己的数据、全功能；试用到期转只读。付费用户是长期用自己的数据、全部功能、能导 Excel 和 PDF，还有权限和操作记录。",
      },
    },
    {
      key: "ai",
      q: { en: "Whose AI model do we use, and is it charged extra?", zh: "AI 用谁的模型、要不要另外收费？" },
      a: {
        en: "MariAI is already included in the edition — no separate module fee. You pay the model vendor directly (local deployment or your own API key); we do not collect or mark up model costs, we only help with integration and tuning.",
        zh: "MariAI 已经包含在版本里，不另收模块费；模型费用直接付给模型厂商（本地部署或自有 API Key），我们不代收、不抽成，只负责接入与调优。",
      },
    },
    {
      key: "private",
      q: { en: "How is private deployment charged?", zh: "私有化怎么收费？" },
      a: {
        en: "Two ways: implementation + annual maintenance (from ¥500,000, maintenance 20% of the implementation fee, i.e. ¥100,000 per year on that base), or an annual private licence from ¥250,000 per year without implementation. Migration (from ¥30,000) and training (¥8,000 per on-site session) are billed separately.",
        zh: "两种付费方式：一种是实施 + 年维护（实施 50 万起，年维护为实施费的 20%，即 10 万 / 年）；另一种是私有化年费 25 万 / 年起（不含首次实施）。迁移 3 万起、培训 8 千一场另行计费。",
      },
    },
    {
      key: "refund",
      q: { en: "What is the refund policy?", zh: "退款怎么算？" },
      a: {
        en: "Within 7 days of payment, before an invoice is issued and before implementation starts, the full amount can be refunded. Once implementation has started or the system is deployed, it is not refundable.",
        zh: "付费后 7 天内、未开票、未开始实施可全额退款；已进入实施或已部署不退。",
      },
    },
    {
      key: "renew",
      q: { en: "Will prices rise, and what does renewal cost?", zh: "续费与涨价怎么算？" },
      a: {
        en: "Renewal is at the contracted price — existing customers are never repriced. New prices only apply to new contracts.",
        zh: "按签约价续费，不随新单价上调；老客户不追溯涨价。涨价只对新单生效。",
      },
    },
    {
      key: "trial_end",
      q: { en: "What happens when the trial ends?", zh: "试用到期会怎样？" },
      a: {
        en: "The trial does not renew automatically and no card is charged. The tenant becomes read-only and the data is kept for 30 days so you can export it. After that it is deleted.",
        zh: "不自动续费，也不会自动扣费。到期后租户转为只读，数据保留 30 天（够你导出），之后删除。",
      },
    },
  ];

  const tierRows = tiers.map((tier) => {
    const max = tier.max == null ? null : tier.max;
    const label = max == null ? `${tier.min}+` : tier.min === max ? `${tier.min}` : `${tier.min} – ${max}`;
    const exampleSeats = tier.min;
    const example = exampleSeats * tier.price_per_seat;
    return { tier, label, exampleSeats, example };
  });

  return (
    <div className="portal portal-marketing pricing-page">
      <PublicNav brand={brand} current="pricing" />

      {state === "loading" ? (
        <section className="land-price-section">
          <div className="land-price-state" role="status">
            <span className="spinner" aria-hidden="true" />
            <span>{t("pricing.loading", { en: "Loading pricing…", zh: "正在加载价格…" })}</span>
          </div>
        </section>
      ) : null}

      {state === "error" ? (
        <section className="land-price-section">
          <div className="land-price-state is-error" role="alert">
            <span>
              {t("pricing.load_error", {
                en: "Pricing information could not be loaded. Please try again, or email us for a quote.",
                zh: "价格信息加载失败。请重试，或发邮件联系我们获取报价。",
              })}
            </span>
            <button
              type="button"
              className="btn land-btn land-btn-ghost"
              onClick={() => {
                setState("loading");
                setAttempt((n) => n + 1);
              }}
            >
              {t("pricing.retry", { en: "Retry", zh: "重试" })}
            </button>
          </div>
        </section>
      ) : null}

      {/* —— Hero —— */}
      <section className="land-hero land-price-hero">
        <div className="land-hero-inner">
          <p className="land-eyebrow">
            {t("pricing.hero.kicker", { en: "Pricing", zh: "价格体系" })}
          </p>
          <h2 className="land-price-title">
            {t("pricing.hero.title", { en: "Per-user subscription, everything unlocked", zh: "按用户订阅，功能全开" })}
          </h2>
          <p className="land-lead">
            {t("pricing.hero.lead", {
              en: "No modules to unlock, no extra fees: every feature is available to paying users. Subscribe by the number of people who actually use it, 3 users minimum. This page is the price list — what is not written here, we do not charge.",
              zh: "不拆模块、不设“加钱解锁”：付费用户全部功能可用。按实际使用人数订阅，3 个用户起售。价格以本页为准 —— 页面没写的，我们不开口。",
            })}
          </p>
          <p className="land-price-facts">
            <span>
              <b>{money(perSeat)}</b>{" "}
              {t("pricing.hero.per_seat_year", { en: "/ user / year", zh: "/ 用户 / 年" })}
            </span>
            <span className="land-price-sep" aria-hidden="true" />
            <span>{t("pricing.hero.min_seats", { en: "{n} users minimum", zh: "{n} 用户起售" }, { n: minSeats })}</span>
            <span className="land-price-sep" aria-hidden="true" />
            <span>
              {t("pricing.hero.first_year", { en: "First year includes implementation + 2 training sessions", zh: "首年含实施与 2 场培训" })}
            </span>
            <span className="land-price-sep" aria-hidden="true" />
            <span>
              {t("pricing.hero.multi_year", { en: "{n}% off on 3+ year terms", zh: "3 年以上 {n} 折" }, { n: Math.round(multiYear * 100) })}
            </span>
          </p>
          <div className="land-ctas">
            <a
              className="btn land-btn land-btn-primary"
              href="#pricing-request"
              onClick={() => set("kind", "trial")}
            >
              {t("pricing.hero.cta_trial", { en: "Request a trial", zh: "申请试用" })}
            </a>
            <a className="btn land-btn land-btn-ghost" href={`mailto:${CONTACT_EMAIL}`}>
              {t("pricing.hero.cta_sales", { en: "Talk to sales", zh: "联系商务" })}
            </a>
          </div>
        </div>
      </section>

      {state === "ready" ? (
        <>
          {/* —— 三档版本 —— */}
          <section className="land-price-section" aria-labelledby="pricing-plans-h">
            <h2 id="pricing-plans-h" className="land-h2">
              {t("pricing.plans.title", { en: "Three editions, one feature set", zh: "三档版本，一套功能" })}
            </h2>
            <p className="land-price-sub">
              {t("pricing.plans.lead", {
                en: "The editions differ only in deployment shape and support level — the features themselves are never carved up.",
                zh: "版本之间的差别只在部署形态与支持等级 —— 功能本身不打折。",
              })}
            </p>
            {plans.length === 0 ? (
              <p className="land-price-note-line">
                {t("pricing.plans.empty", {
                  en: "The plan catalogue is unavailable right now — the figures below follow the published pricing policy.",
                  zh: "套餐目录暂时取不到 —— 下列数字按公开定价口径展示。",
                })}
              </p>
            ) : null}
            <div className="land-price-grid">
              <article className="land-price-card is-featured">
                <span className="land-price-flag">
                  {t("pricing.plans.standard.flag", { en: "Most popular", zh: "最常选 · Most Popular" })}
                </span>
                <h3 className="land-price-name">
                  {t("pricing.plans.standard.name", { en: "Standard", zh: "标准版" })}
                </h3>
                <p className="land-price-en">Standard · Cloud</p>
                <p className="land-price-for">
                  {t("pricing.plans.standard.for", {
                    en: "Cloud deployment, tenant-isolated, annual billing per signed user",
                    zh: "云端多租户隔离，年付，按签约人数",
                  })}
                </p>
                <p className="land-price-amount">
                  <span className="land-price-cur">¥</span>
                  <span className="land-price-num">{perSeat.toLocaleString(numLocale)}</span>
                  <span className="land-price-unit">
                    {t("pricing.plans.per_seat_year", { en: "/ user / year", zh: "/ 用户 / 年" })}
                  </span>
                </p>
                <p className="land-price-note">
                  {t("pricing.plans.standard.note", {
                    en: "{min} users minimum · {total} for the first year ({sub} subscription + {impl} implementation)",
                    zh: "{min} 用户起 · {min} 用户首年合计 {total}（订阅 {sub} + 实施 {impl}）",
                  },
                  {
                    min: minSeats,
                    total: money(minSeats * perSeat + (policy?.implementation_fee ?? 30000)),
                    sub: money(minSeats * perSeat),
                    impl: money(policy?.implementation_fee ?? 30000),
                  })}
                </p>
                <ul className="land-price-list">
                  <li>
                    {t("pricing.plans.standard.f1", {
                      en: "All features open: estimate & TCE, charter & clauses, execution, laytime & demurrage, documents, invoicing, analytics, risk control, export.",
                      zh: "全部功能开放：估算与 TCE、合同与条款、执行跟踪、装卸时间与滞期速遣、单证、发票结算、分析、风控、导出。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.standard.f2", {
                      en: "Read-only accounts do not consume a seat — the licence is assigned to a named person.",
                      zh: "只读账号不占数，许可由管理员指定给具体的人。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.standard.f3", {
                      en: "First year includes 2 training sessions and basic data import.",
                      zh: "首年含 2 场培训与基础数据导入。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.standard.f4", {
                      en: "Renewal at the contracted price — price rises only apply to new contracts.",
                      zh: "续费按签约价，涨价只对新单生效。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.standard.f5", {
                      en: "{n}% off on 3+ year terms.",
                      zh: "3 年以上签约 {n} 折。",
                    }, { n: Math.round(multiYear * 100) })}
                  </li>
                  <li>
                    {t("pricing.plans.standard.f6", {
                      en: "Your data can be exported at any time — no data lock-in.",
                      zh: "数据可随时导出，不做数据锁定。",
                    })}
                  </li>
                </ul>
                <div className="land-price-foot">
                  <a className="btn land-btn land-btn-primary" href="#pricing-request">
                    {t("pricing.plans.standard.cta", { en: "Request activation", zh: "申请开通" })}
                  </a>
                  <small>
                    {t("pricing.plans.standard.foot", {
                      en: "You can start with the {days}-day free trial (1 user, your own data).",
                      zh: "可先申请 {days} 天免费试用（1 个用户，用自己的数据）。",
                    }, { days: trialDays })}
                  </small>
                </div>
              </article>

              <article className="land-price-card is-prem">
                <span className="land-price-flag is-gold">
                  {t("pricing.plans.private.flag", { en: "Flagship · On-premise", zh: "旗舰 · On-Premise" })}
                </span>
                <h3 className="land-price-name">
                  {t("pricing.plans.private.name", { en: "Private deployment", zh: "私有化部署" })}
                </h3>
                <p className="land-price-en">Private Deployment</p>
                <p className="land-price-for">
                  {t("pricing.plans.private.for", {
                    en: "Deployed to your server room or a dedicated cloud, quoted per project",
                    zh: "部署到客户机房或专属云，按项目报价",
                  })}
                </p>
                <p className="land-price-amount">
                  <span className="land-price-cur">¥</span>
                  <span className="land-price-num is-gold">
                    {(privateDeployment?.implementation_from ?? privatePlan?.price_amount ?? 500000).toLocaleString(numLocale)}
                  </span>
                  <span className="land-price-unit">
                    {t("pricing.plans.private.from_impl", { en: "from (implementation)", zh: "起（实施）" })}
                  </span>
                </p>
                <p className="land-price-note">
                  {t("pricing.plans.private.note", {
                    en: "Annual maintenance {pct}% (¥{maint} / year); or a private annual licence from ¥{annual} / year",
                    zh: "年维护 {pct}%（¥{maint} / 年）；或私有化年费 ¥{annual} / 年起",
                  },
                  {
                    pct: Math.round((privateDeployment?.maintenance_rate ?? 0.2) * 100),
                    maint: (
                      (privateDeployment?.implementation_from ?? 500000) * (privateDeployment?.maintenance_rate ?? 0.2)
                    ).toLocaleString(numLocale),
                    annual: (privateDeployment?.annual_from ?? 250000).toLocaleString(numLocale),
                  })}
                </p>
                <ul className="land-price-list">
                  <li>
                    {t("pricing.plans.private.f1", {
                      en: "Implementation from ¥500,000 — deployment, set-up and basic integration included.",
                      zh: "实施 ¥500,000 起，含部署、实施与基础对接。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.private.f2", {
                      en: "Annual maintenance is 20% of the implementation fee and covers version upgrades and security patches.",
                      zh: "年维护费为实施费的 20%，含版本升级与安全补丁。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.private.f3", {
                      en: "Or choose the private annual licence from ¥250,000 / year (implementation not included).",
                      zh: "或选私有化年费 ¥250,000 / 年起（不含实施）。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.private.f4", {
                      en: "Data deployed to your IT requirements — never leaves your network.",
                      zh: "数据按客户 IT 要求部署，不出内网。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.private.f5", {
                      en: "Optional dedicated SLA + customer success from ¥80,000 / year.",
                      zh: "可加专属 SLA + 客户成功 ¥80,000 / 年起。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.private.f6", {
                      en: "Procurement contract and NDA available.",
                      zh: "可签采购合同与保密协议（NDA）。",
                    })}
                  </li>
                </ul>
                <div className="land-price-foot">
                  <a className="btn land-btn land-btn-primary" href="#pricing-request" onClick={() => set("kind", "private")}>
                    {t("pricing.plans.private.cta", { en: "Request an implementation quote", zh: "索取实施报价" })}
                  </a>
                  <small>
                    {t("pricing.plans.private.foot", {
                      en: "Quoted by fleet size, deployment environment and integration scope.",
                      zh: "报价随船队规模、部署环境与对接范围确定。",
                    })}
                  </small>
                </div>
              </article>

              <article className="land-price-card is-ai">
                <span className="land-price-flag is-ai">
                  {t("pricing.plans.ai.flag", { en: "Included · Bring your own model", zh: "已包含 · 模型自备" })}
                </span>
                <h3 className="land-price-name">
                  {t("pricing.plans.ai.name", { en: "AI capability (MariAI)", zh: "AI 能力（MariAI）" })}
                </h3>
                <p className="land-price-en">Bring Your Own Model</p>
                <p className="land-price-for">
                  {t("pricing.plans.ai.for", {
                    en: "Already included in the standard and private editions",
                    zh: "已包含在标准版与私有化版内",
                  })}
                </p>
                <p className="land-price-amount">
                  <span className="land-price-num is-ai">
                    {t("pricing.plans.ai.included", { en: "Included", zh: "含在版本内" })}
                  </span>
                </p>
                <p className="land-price-note">
                  {t("pricing.plans.ai.note", {
                    en: "Model supplied by you — no separate charge.",
                    zh: "模型由客户自备，不额外收费。",
                  })}
                </p>
                <ul className="land-price-list">
                  <li>
                    {t("pricing.plans.ai.f1", {
                      en: "MariAI is one of the full features — paying for the edition includes it.",
                      zh: "MariAI 属于全功能之一，付费即包含。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.ai.f2", {
                      en: "Bring your own model: a local OpenAI-compatible service or your own API key.",
                      zh: "模型自备：本地部署（兼容 OpenAI 协议的服务）或自有 API Key。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.ai.f3", {
                      en: "We provide the integration approach, prompt templates and tuning advice.",
                      zh: "我们提供接入方案、提示词模板与场景调优建议。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.ai.f4", {
                      en: "No token billing, no platform cut.",
                      zh: "不按 Token 计费、不做平台抽成。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.ai.f5", {
                      en: "Private deployments run local models — data never leaves the network.",
                      zh: "私有化场景优先本地部署模型，数据不出内网。",
                    })}
                  </li>
                  <li>
                    {t("pricing.plans.ai.f6", {
                      en: "Not using AI costs you nothing — the core chain never depends on an LLM.",
                      zh: "不用 AI 也不缺功能：核心链路完全不依赖大模型。",
                    })}
                  </li>
                </ul>
                <div className="land-price-foot">
                  <a className="btn land-btn land-btn-ghost" href="#pricing-request">
                    {t("pricing.plans.ai.cta", { en: "Ask for integration advice", zh: "索取接入建议" })}
                  </a>
                  <small>
                    {t("pricing.plans.ai.foot", {
                      en: "We do not sell models and do not collect any model fees.",
                      zh: "我们不销售模型，也不代收任何模型费用。",
                    })}
                  </small>
                </div>
              </article>
            </div>
          </section>

          {/* —— 量价阶梯 —— */}
          <section className="land-price-section" aria-labelledby="pricing-tiers-h">
            <h2 id="pricing-tiers-h" className="land-h2">
              {t("pricing.tiers.title", { en: "Volume pricing", zh: "用户数阶梯" })}
            </h2>
            <p className="land-price-sub">
              {t("pricing.tiers.lead", {
                en: "Published per seat count, settled once per year against the seats signed.",
                zh: "量价公开，按签约时的账号数一次性结算。",
              })}
            </p>
            {tierRows.length ? (
              <div className="land-table-wrap">
                <table className="land-table">
                  <thead>
                    <tr>
                      <th>{t("pricing.tiers.col_users", { en: "Users", zh: "用户数" })}</th>
                      <th>{t("pricing.tiers.col_price", { en: "Price (per user / year)", zh: "单价（元 / 用户 / 年）" })}</th>
                      <th>{t("pricing.tiers.col_example", { en: "Example annual fee", zh: "示例订阅年费" })}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tierRows.map((row) => (
                      <tr key={row.tier.min}>
                        <td>{row.label}</td>
                        <td className="num">{money(row.tier.price_per_seat)}</td>
                        <td>
                          {t("pricing.tiers.example", {
                            en: "{n} users = {total} / year",
                            zh: "{n} 人 = {total} 元 / 年",
                          }, { n: row.exampleSeats, total: money(row.example) })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="land-price-state">
                <span>{t("pricing.tiers.empty", { en: "No volume tiers published yet.", zh: "暂无阶梯价数据。" })}</span>
              </div>
            )}
            <p className="land-price-note-line">
              {t("pricing.tiers.rule", {
                en: "Billing: annual; {n}% off on 3+ year terms.",
                zh: "计费规则：年付；3 年以上签约 {n} 折。",
              }, { n: Math.round(multiYear * 100) })}
            </p>
          </section>

          {/* —— 实施与可选服务 —— */}
          <section className="land-price-section" aria-labelledby="pricing-services-h">
            <h2 id="pricing-services-h" className="land-h2">
              {t("pricing.services.title", { en: "Implementation & optional services", zh: "实施与可选服务" })}
            </h2>
            <p className="land-price-sub">
              {t("pricing.services.lead", {
                en: "Implementation is priced separately — the quote has no padding, and the work is not done at a loss.",
                zh: "实施单独计价，不做倒贴：把配置、导入和培训单独立项，报价不含水分，实施也不亏本。",
              })}
            </p>
            <div className="land-table-wrap">
              <table className="land-table">
                <thead>
                  <tr>
                    <th>{t("pricing.services.col_item", { en: "Item", zh: "项目" })}</th>
                    <th>{t("pricing.services.col_price", { en: "Price", zh: "价格" })}</th>
                    <th>{t("pricing.services.col_scope", { en: "What it covers", zh: "内容" })}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{t("pricing.services.impl", { en: "First-time implementation fee", zh: "首次实施费" })}</td>
                    <td className="num">{money(policy?.implementation_fee ?? 30000)}</td>
                    <td>
                      {t("pricing.services.impl_scope", {
                        en: "Initial configuration, basic data import, 2 training sessions",
                        zh: "初始化配置、基础数据导入、2 场培训",
                      })}
                    </td>
                  </tr>
                  <tr>
                    <td>{t("pricing.services.integration", { en: "System integration", zh: "系统对接" })}</td>
                    <td className="num">
                      {money(policy?.integration_per_person_day ?? 4000)}{" "}
                      {t("pricing.services.per_person_day", { en: "/ person-day", zh: "/ 人天" })}
                    </td>
                    <td>{t("pricing.services.integration_scope", { en: "SSO, ERP, mail systems, etc.", zh: "SSO、ERP、邮件系统等" })}</td>
                  </tr>
                  <tr>
                    <td>{t("pricing.services.migration", { en: "Historical data migration", zh: "历史数据迁移" })}</td>
                    <td className="num">
                      {money(policy?.migration_from ?? 30000)}{" "}
                      {t("pricing.services.from", { en: "from", zh: "起" })}
                    </td>
                    <td>{t("pricing.services.migration_scope", { en: "Excel / legacy system import", zh: "Excel / 旧系统导入" })}</td>
                  </tr>
                  <tr>
                    <td>{t("pricing.services.training", { en: "Training", zh: "培训" })}</td>
                    <td className="num">
                      {t("pricing.services.training_price", {
                        en: "On-site ¥{onsite} / session; online ¥{online} / session",
                        zh: "现场 ¥{onsite} / 场；线上 ¥{online} / 场",
                      }, { onsite: (policy?.training_on_site ?? 8000).toLocaleString(numLocale), online: (policy?.training_online ?? 4000).toLocaleString(numLocale) })}
                    </td>
                    <td>{t("pricing.services.training_scope", { en: "2 sessions already included in year one", zh: "首年已含 2 场" })}</td>
                  </tr>
                  <tr>
                    <td>{t("pricing.services.dedicated", { en: "Dedicated tenant", zh: "独立租户" })}</td>
                    <td className="num">
                      {money(policy?.dedicated_tenant_from ?? 150000)}{" "}
                      {t("pricing.services.per_year", { en: "/ year", zh: "/ 年起" })}
                    </td>
                    <td>
                      {t("pricing.services.dedicated_scope", {
                        en: "A dedicated cloud environment, never mixed with shared tenants",
                        zh: "云端专属环境，不与公共租户混用",
                      })}
                    </td>
                  </tr>
                  <tr>
                    <td>{t("pricing.services.sla", { en: "Dedicated SLA + customer success", zh: "专属 SLA + 客户成功" })}</td>
                    <td className="num">
                      {money(policy?.sla_from ?? 80000)}{" "}
                      {t("pricing.services.per_year", { en: "/ year", zh: "/ 年起" })}
                    </td>
                    <td>
                      {t("pricing.services.sla_scope", {
                        en: "Response times, a named contact, quarterly reviews",
                        zh: "响应时限、专属对接人、季度复盘",
                      })}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="land-price-note-line">
              {t("pricing.services.note", {
                en: "Billing: annual; {n}% off on 3+ year terms. Prices are tax-inclusive CNY and invoiced with a VAT invoice.",
                zh: "计费周期：年付；3 年以上签约 {n} 折。价格表为含税人民币价，开具增值税发票。",
              }, { n: Math.round(multiYear * 100) })}
            </p>
          </section>

          {/* —— 版本能力对比 —— */}
          <section className="land-price-section" aria-labelledby="pricing-compare-h">
            <h2 id="pricing-compare-h" className="land-h2">
              {t("pricing.compare.title", { en: "What each edition includes", zh: "版本能力对比" })}
            </h2>
            <p className="land-price-sub">
              {t("pricing.compare.lead", {
                en: "Same product, different deployment — read across to see what changes.",
                zh: "同一个产品，不同的部署方式 —— 横向看，差别只有这些。",
              })}
            </p>
            <div className="land-table-wrap">
              <table className="land-table land-table-compare">
                <thead>
                  <tr>
                    <th>{t("pricing.compare.col_item", { en: "Item", zh: "项目" })}</th>
                    <th>{t("pricing.compare.col_standard", { en: "Standard", zh: "标准版" })}</th>
                    <th>{t("pricing.compare.col_private", { en: "Private deployment", zh: "私有化部署" })}</th>
                    <th>{t("pricing.compare.col_ai", { en: "AI (MariAI)", zh: "AI（MariAI）" })}</th>
                  </tr>
                </thead>
                <tbody>
                  {compareRows.map((row) => (
                    <tr key={row.key}>
                      <th scope="row">{t(`pricing.compare.row.${row.key}`, row.label)}</th>
                      <td>{t(`pricing.compare.cell.${row.key}.0`, row.cells[0])}</td>
                      <td>{t(`pricing.compare.cell.${row.key}.1`, row.cells[1])}</td>
                      <td>{t(`pricing.compare.cell.${row.key}.2`, row.cells[2])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* —— 试用与售后 —— */}
          <section className="land-price-section" aria-labelledby="pricing-trial-h">
            <h2 id="pricing-trial-h" className="land-h2">
              {t("pricing.trial.title", { en: "Trial & after-sales", zh: "试用与售后" })}
            </h2>
            <p className="land-price-sub">
              {t("pricing.trial.lead", {
                en: "Free means trial, not usage: the demo is a sample — bringing your own data is a paid affair.",
                zh: "免费的是试用，不是使用：demo 只做样例演示，用自己的数据一律付费。",
              })}
            </p>
            <div className="land-table-wrap">
              <table className="land-table">
                <thead>
                  <tr>
                    <th>{t("pricing.trial.col_item", { en: "Item", zh: "项目" })}</th>
                    <th>{t("pricing.trial.col_demo", { en: "Public demo", zh: "公共 Demo" })}</th>
                    <th>{t("pricing.trial.col_trial", { en: "Free trial", zh: "免费试用" })}</th>
                    <th>{t("pricing.trial.col_paid", { en: "Paying user", zh: "付费用户" })}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">{t("pricing.trial.row_period", { en: "Length / users", zh: "时长 / 人数" })}</th>
                    <td>{t("pricing.trial.period_demo", { en: "Any time", zh: "随时可看" })}</td>
                    <td>
                      {t("pricing.trial.period_trial", {
                        en: "{days} days · {seats} user",
                        zh: "{days} 天 · {seats} 用户",
                      }, { days: trialDays, seats: trialSeats })}
                    </td>
                    <td>
                      {t("pricing.trial.period_paid", {
                        en: "Annual · {min} users minimum",
                        zh: "年付 · {min} 用户起",
                      }, { min: minSeats })}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">{t("pricing.trial.row_features", { en: "Features", zh: "功能" })}</th>
                    <td>{t("pricing.trial.features_demo", { en: "All browsable", zh: "全部可看" })}</td>
                    <td>{t("pricing.trial.features_trial", { en: "All usable", zh: "全部可用" })}</td>
                    <td>{t("pricing.trial.features_paid", { en: "All usable", zh: "全部可用" })}</td>
                  </tr>
                  <tr>
                    <th scope="row">{t("pricing.trial.row_import", { en: "Import your own data", zh: "导入自己的数据" })}</th>
                    <td>{t("pricing.trial.no", { en: "No", zh: "不可" })}</td>
                    <td>{t("pricing.trial.yes", { en: "Yes", zh: "可" })}</td>
                    <td>{t("pricing.trial.yes", { en: "Yes", zh: "可" })}</td>
                  </tr>
                  <tr>
                    <th scope="row">{t("pricing.trial.row_export", { en: "Export Excel / PDF", zh: "导出 Excel / PDF" })}</th>
                    <td>{t("pricing.trial.no", { en: "No", zh: "不可" })}</td>
                    <td>{t("pricing.trial.yes", { en: "Yes", zh: "可" })}</td>
                    <td>{t("pricing.trial.yes", { en: "Yes", zh: "可" })}</td>
                  </tr>
                  <tr>
                    <th scope="row">{t("pricing.trial.row_end", { en: "When it ends", zh: "到期处理" })}</th>
                    <td>—</td>
                    <td>
                      {t("pricing.trial.end_trial", {
                        en: "Becomes read-only, data kept {days} days, no automatic renewal",
                        zh: "转只读，数据保留 {days} 天，不自动扣费",
                      }, { days: retentionDays })}
                    </td>
                    <td>{t("pricing.trial.end_paid", { en: "Renewed at the contracted price", zh: "按签约价续费" })}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <ul className="land-price-bullets">
              <li>
                {t("pricing.trial.b_refund", {
                  en: "Refund: within {days} days of payment, before an invoice is issued and before implementation starts, the full amount can be refunded; once implementation starts it is not refundable.",
                  zh: "退款：付费后 {days} 天内、未开票、未开始实施可全额退款；已进入实施或已部署不退。",
                }, { days: refundDays })}
              </li>
              <li>
                {t("pricing.trial.b_invoice", {
                  en: "Invoices & contracts: standard VAT invoice; corporate procurement can get a special invoice and a signed contract.",
                  zh: "发票与合同：可开普票；企业采购可开专票、签合同。",
                })}
              </li>
              <li>
                {t("pricing.trial.b_seats", {
                  en: "Seats: add accounts freely — read-only accounts do not consume a seat; the admin assigns the licence to a named person.",
                  zh: "席位定义：账号随便加，只读账号不占数；管理员把许可指定给具体的人。",
                })}
              </li>
              <li>
                {t("pricing.trial.b_data", {
                  en: "Data: the standard edition runs on isolated cloud tenants; private deployments follow your IT requirements. All data can be exported in standard formats — no data lock-in.",
                  zh: "数据：标准版为云端多租户隔离；私有化按客户 IT 要求部署，数据不出内网。全部数据可按标准格式导出，不做数据锁定。",
                })}
              </li>
              <li>
                {t("pricing.trial.b_renew", {
                  en: "Renewal & price rises: renew at the contracted price, existing customers are never repriced; new prices only apply to new contracts.",
                  zh: "续费与涨价：按签约价续费，不随新单价上调；老客户不追溯涨价。涨价只对新单生效。",
                })}
              </li>
            </ul>
          </section>

        </>
      ) : null}

      {/* —— 申请表单 —— */}
      <section className="land-price-section" id="pricing-request" aria-labelledby="pricing-form-h">
        <h2 id="pricing-form-h" className="land-h2">
          {t("pricing.form.title", { en: "Ready to start?", zh: "准备开通了吗？" })}
        </h2>
        <p className="land-price-sub">
          {t("pricing.form.lead", {
            en: "Tell us what you need — we reply within one business day. The form only collects what is needed to quote; no credentials.",
            zh: "告诉我们大概几个人用、要不要私有化或对接 ERP / 邮箱 —— 我们一个工作日内回复。表单只收报价所需信息，不收任何凭据。",
          })}
        </p>
        <form className="land-price-form" id="pricing-request-form" onSubmit={submitRequest} noValidate>
          <div className="land-price-form-grid">
            <label className="land-price-field" htmlFor="pricing-request-kind">
              <span>{t("pricing.form.kind", { en: "What do you need?", zh: "我要" })}</span>
              <select
                id="pricing-request-kind"
                value={form.kind}
                onChange={(e) => set("kind", e.target.value as RequestKind)}
              >
                <option value="trial">{t("pricing.form.kind_trial", { en: "A 90-day free trial", zh: "申请 90 天免费试用" })}</option>
                <option value="activation">
                  {t("pricing.form.kind_activation", { en: "Standard edition activation (formal quote)", zh: "按标准版开通（要正式报价）" })}
                </option>
                <option value="private">
                  {t("pricing.form.kind_private", { en: "Private deployment (implementation quote)", zh: "私有化部署（要实施报价）" })}
                </option>
                <option value="quote">{t("pricing.form.kind_quote", { en: "Just asking for a price", zh: "只是想问个价" })}</option>
              </select>
            </label>

            <label className="land-price-field" htmlFor="pricing-request-company">
              <span>{t("pricing.form.company", { en: "Company", zh: "公司名称" })}</span>
              <input
                id="pricing-request-company"
                type="text"
                value={form.company}
                onChange={(e) => set("company", e.target.value)}
              />
            </label>

            <label className="land-price-field" htmlFor="pricing-request-contact">
              <span>{t("pricing.form.contact", { en: "Contact", zh: "联系人" })}</span>
              <input
                id="pricing-request-contact"
                type="text"
                value={form.contact_name}
                onChange={(e) => set("contact_name", e.target.value)}
              />
            </label>

            <label className="land-price-field" htmlFor="pricing-request-email">
              <span>
                {t("pricing.form.email", { en: "Email", zh: "邮箱" })}
                <em> *</em>
              </span>
              <input
                id="pricing-request-email"
                type="email"
                required
                value={form.email}
                onChange={(e) => set("email", e.target.value)}
              />
            </label>

            <label className="land-price-field" htmlFor="pricing-request-phone">
              <span>{t("pricing.form.phone", { en: "Phone", zh: "电话" })}</span>
              <input
                id="pricing-request-phone"
                type="tel"
                value={form.phone}
                onChange={(e) => set("phone", e.target.value)}
              />
            </label>

            <label className="land-price-field" htmlFor="pricing-request-seats">
              <span>{t("pricing.form.seats", { en: "Roughly how many users?", zh: "大约几个人用" })}</span>
              <input
                id="pricing-request-seats"
                type="number"
                min={1}
                step={1}
                value={form.seats}
                onChange={(e) => set("seats", e.target.value)}
              />
            </label>
          </div>

          <fieldset className="land-price-checks">
            <legend>{t("pricing.form.needs", { en: "Also needed", zh: "还需要的" })}</legend>
            <label htmlFor="pricing-request-private">
              <input
                id="pricing-request-private"
                type="checkbox"
                checked={form.needs_private}
                onChange={(e) => set("needs_private", e.target.checked)}
              />
              <span>{t("pricing.form.chk_private", { en: "Private deployment (data on your own server)", zh: "私有化部署（数据放自己服务器）" })}</span>
            </label>
            <label htmlFor="pricing-request-integration">
              <input
                id="pricing-request-integration"
                type="checkbox"
                checked={form.needs_integration}
                onChange={(e) => set("needs_integration", e.target.checked)}
              />
              <span>{t("pricing.form.chk_integration", { en: "Integration with SSO / ERP / mail", zh: "对接 SSO / ERP / 邮件系统" })}</span>
            </label>
            <label htmlFor="pricing-request-migration">
              <input
                id="pricing-request-migration"
                type="checkbox"
                checked={form.needs_migration}
                onChange={(e) => set("needs_migration", e.target.checked)}
              />
              <span>{t("pricing.form.chk_migration", { en: "Historical data migration (Excel / legacy system)", zh: "历史数据迁移（Excel / 旧系统）" })}</span>
            </label>
          </fieldset>

          <label className="land-price-field" htmlFor="pricing-request-message">
            <span>{t("pricing.form.message", { en: "Anything else?", zh: "补充说明" })}</span>
            <textarea
              id="pricing-request-message"
              rows={4}
              value={form.message}
              onChange={(e) => set("message", e.target.value)}
            />
          </label>

          <div className="land-price-form-foot">
            <button
              type="submit"
              id="pricing-request-submit"
              className="btn land-btn land-btn-primary"
              disabled={sending}
            >
              {sending
                ? t("pricing.form.sending", { en: "Sending…", zh: "提交中…" })
                : t("pricing.form.submit", { en: "Submit request", zh: "提交申请" })}
            </button>
            <a className="land-price-mail" href={`mailto:${CONTACT_EMAIL}`}>
              {t("pricing.form.mail_alt", { en: "Or email us instead", zh: "改用邮件联系" })}
            </a>
          </div>

          {result ? (
            <p
              id="pricing-request-result"
              className={`land-price-result ${result.tone === "ok" ? "is-ok" : "is-error"}`}
              role="status"
            >
              {result.text}
              {result.id ? <small> ({result.id})</small> : null}
            </p>
          ) : null}
        </form>
      </section>

      {/* —— FAQ —— */}
      <section className="land-price-section" aria-labelledby="pricing-faq-h">
        <h2 id="pricing-faq-h" className="land-h2">
          {t("pricing.faq.title", { en: "Frequently asked questions", zh: "常见问题" })}
        </h2>
        <p className="land-price-sub">
          {t("pricing.faq.lead", { en: "What you would probably ask before signing.", zh: "签约前你大概会问这些。" })}
        </p>
        <div className="land-price-faq">
          {faqItems.map((item) => (
            <details key={item.key}>
              <summary>{t(`pricing.faq.q.${item.key}`, item.q)}</summary>
              <p>{t(`pricing.faq.a.${item.key}`, item.a)}</p>
            </details>
          ))}
        </div>
      </section>

      <footer className="land-foot">
        <span>
          © {new Date().getFullYear()} MariOS
        </span>
        <span className="land-foot-links">
          <Link href="/">{t("portal.nav_home", { en: "Home", zh: "首页" })}</Link>
          <a href="/intro.html">{t("portal.nav_intro", { en: "Product tour", zh: "产品介绍" })}</a>
          <Link href="/pricing">{t("portal.nav_pricing", { en: "Pricing", zh: "价格" })}</Link>
          <Link href="/manual">{t("portal.nav_manual", { en: "User manual", zh: "操作手册" })}</Link>
          <Link href="/login">{t("portal.cta_signin", { en: "Sign in →", zh: "登录 →" })}</Link>
        </span>
      </footer>
    </div>
  );
}
