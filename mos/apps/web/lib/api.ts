import { apiError } from "./errors";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "http://localhost:8000";

// Rebrand (VoyageOS -> MariOS): localStorage keys moved from voyageos_* to
// marios_*. Reads fall back to the legacy key and migrate it in place so
// existing browser sessions survive the rename.
export function readStorage(key: string): string | null {
  if (typeof window === "undefined") return null;
  const value = localStorage.getItem(key);
  if (value !== null) return value;
  const legacyKey = key.replace(/^marios_/, "voyageos_");
  if (legacyKey === key) return null;
  const legacy = localStorage.getItem(legacyKey);
  if (legacy !== null) {
    localStorage.setItem(key, legacy);
    localStorage.removeItem(legacyKey);
  }
  return legacy;
}

export function removeStorage(key: string): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(key);
  const legacyKey = key.replace(/^marios_/, "voyageos_");
  if (legacyKey !== key) localStorage.removeItem(legacyKey);
}

export const TOKEN_STORAGE_KEY = "marios_token";

export type Me = {
  user: { id: string; email: string; full_name: string | null; locale: string | null; roles: string[] };
  tenant: {
    id: string;
    name: string;
    code: string;
    status: string;
    default_locale: string;
    default_timezone: string;
    profile_tier: string;
  };
  licensed_modules: string[];
};

export type SearchHit = {
  id: string;
  title: string;
  keywords: string[];
  module: string;
  href?: string | null;
  action?: string | null;
};

function authHeaders(): HeadersInit {
  if (typeof window === "undefined") return {};
  // LEGACY fallback: the session now lives in an HttpOnly cookie sent via
  // credentials:"include". This localStorage Bearer path only serves sessions
  // created before the cookie migration — safe to remove once those expire.
  const token = readStorage(TOKEN_STORAGE_KEY);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function handleUnauthorized(res: Response) {
  if (res.status !== 401 || typeof window === "undefined") return;
  removeStorage(TOKEN_STORAGE_KEY);
  if (!window.location.pathname.startsWith("/login")) {
    window.location.href = "/login";
  }
}

export function generateTempPassword(length = 16): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%&*";
  const buf = new Uint32Array(length);
  crypto.getRandomValues(buf);
  let out = "";
  for (const n of buf) out += chars[n % chars.length];
  return out;
}

export async function apiLogin(email: string, password: string, tenant_code = "demo") {
  const res = await fetch(`${API_BASE}/api/v1/auth/login`, {
    method: "POST",
    credentials: "include", // server plants the HttpOnly session cookie
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, tenant_code }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw apiError("POST", "/api/v1/auth/login", res.status, body);
  }
  // access_token is still returned for backward compatibility; callers must
  // NOT persist it — the cookie is the session.
  return res.json() as Promise<{ access_token: string }>;
}

export async function apiLogout(): Promise<void> {
  try {
    await fetch(`${API_BASE}/api/v1/auth/logout`, { method: "POST", credentials: "include" });
  } catch {
    // best-effort: local cleanup proceeds even if the API is unreachable
  }
}

export async function apiMe(): Promise<Me> {
  const res = await fetch(`${API_BASE}/api/v1/me`, { headers: { ...authHeaders() }, credentials: "include" });
  if (!res.ok) throw apiError("GET", "/api/v1/me", res.status, await res.json().catch(() => ({})));
  return res.json();
}

export async function apiSearch(q: string): Promise<SearchHit[]> {
  const res = await fetch(`${API_BASE}/api/v1/search?q=${encodeURIComponent(q)}`, {
    headers: { ...authHeaders() },
    credentials: "include",
  });
  if (!res.ok) return [];
  return res.json();
}

export async function apiRunSelfCheck() {
  const res = await fetch(`${API_BASE}/api/v1/settings/selfcheck/run`, {
    method: "POST",
    headers: { ...authHeaders() },
    credentials: "include",
  });
  if (!res.ok) {
    throw apiError("POST", "/api/v1/settings/selfcheck/run", res.status, await res.json().catch(() => ({})));
  }
  return res.json();
}

export async function apiCreateBackup() {
  const res = await fetch(`${API_BASE}/api/v1/settings/dataops/backups`, {
    method: "POST",
    headers: { ...authHeaders() },
    credentials: "include",
  });
  if (!res.ok) {
    throw apiError("POST", "/api/v1/settings/dataops/backups", res.status, await res.json().catch(() => ({})));
  }
  return res.json();
}

export async function apiListBackups() {
  const res = await fetch(`${API_BASE}/api/v1/settings/dataops/backups`, {
    headers: { ...authHeaders() },
    credentials: "include",
  });
  if (!res.ok) {
    throw apiError("GET", "/api/v1/settings/dataops/backups", res.status, await res.json().catch(() => ({})));
  }
  return res.json();
}

export async function apiCreateMigration(note?: string) {
  const res = await fetch(`${API_BASE}/api/v1/settings/dataops/migrations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify({ note }),
  });
  if (!res.ok) {
    throw apiError("POST", "/api/v1/settings/dataops/migrations", res.status, await res.json().catch(() => ({})));
  }
  return res.json();
}

export async function apiAddMigrationSource(jobId: string, source_type: string) {
  const res = await fetch(`${API_BASE}/api/v1/settings/dataops/migrations/${jobId}/sources`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify({ source_type, config: {} }),
  });
  if (!res.ok) {
    throw apiError(
      "POST",
      `/api/v1/settings/dataops/migrations/${jobId}/sources`,
      res.status,
      await res.json().catch(() => ({})),
    );
  }
  return res.json();
}

export async function apiRunAnalyze(jobId: string) {
  const res = await fetch(`${API_BASE}/api/v1/settings/dataops/migrations/${jobId}/run-analyze`, {
    method: "POST",
    headers: { ...authHeaders() },
    credentials: "include",
  });
  if (!res.ok) {
    throw apiError(
      "POST",
      `/api/v1/settings/dataops/migrations/${jobId}/run-analyze`,
      res.status,
      await res.json().catch(() => ({})),
    );
  }
  return res.json();
}

export async function apiListProposals(jobId: string) {
  const res = await fetch(`${API_BASE}/api/v1/settings/dataops/migrations/${jobId}/proposals`, {
    headers: { ...authHeaders() },
    credentials: "include",
  });
  if (!res.ok) {
    throw apiError(
      "GET",
      `/api/v1/settings/dataops/migrations/${jobId}/proposals`,
      res.status,
      await res.json().catch(() => ({})),
    );
  }
  return res.json();
}

/** 租户的**模块**许可（历史概念：模块 × 是否开通）—— 与下面的「用户许可」不是一回事。 */
export async function apiListModuleLicenses() {
  const res = await fetch(`${API_BASE}/api/v1/tenants/current/licenses`, {
    headers: { ...authHeaders() },
    credentials: "include",
  });
  if (!res.ok) {
    throw apiError("GET", "/api/v1/tenants/current/licenses", res.status, await res.json().catch(() => ({})));
  }
  return res.json();
}

// —— 许可跟人走（按用户数收费）——

/** 租户权益快照（订阅形态 / 只读闸 / 席位）。 */
export type LicenseEntitlement = {
  kind: string;
  read_only: boolean;
  seats_total: number | null;
  seats_used: number;
  seats_left: number | null;
  trial_end: string | null;
  period_end: string | null;
  can_import: boolean;
  can_export: boolean;
  modules_open: boolean;
};

/** 一条用户许可（谁被指定了许可 —— 许可跟人走）。 */
export type LicenseItem = {
  id: string;
  email: string;
  full_name: string;
  status: string;
  licensed: boolean;
  license_code: string | null;
  source: string | null;
  assigned_at: string | null;
};

export type LicenseList = {
  entitlement: LicenseEntitlement;
  seats_total: number | null;
  seats_used: number;
  seats_left: number | null;
  items: LicenseItem[];
};

/** 本租户的许可分配情况 + 席位用量（仅租户管理员）。 */
export async function apiListLicenses(): Promise<LicenseList> {
  const res = await fetch(`${API_BASE}/api/v1/admin/licenses`, {
    headers: { ...authHeaders() },
    credentials: "include",
  });
  if (!res.ok) {
    throw apiError("GET", "/api/v1/admin/licenses", res.status, await res.json().catch(() => ({})));
  }
  return res.json();
}

/** 把一份许可指定给某个用户（席位已满 → 409 SEAT_LIMIT_REACHED）。 */
export async function apiAssignLicense(userId: string, note?: string) {
  const res = await fetch(`${API_BASE}/api/v1/admin/licenses/assign`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify({ user_id: userId, note: note ?? null }),
  });
  if (!res.ok) {
    throw apiError("POST", "/api/v1/admin/licenses/assign", res.status, await res.json().catch(() => ({})));
  }
  return res.json();
}

/** 回收许可（换人时先回收，再指定给新人）。 */
export async function apiRevokeLicense(userId: string) {
  const res = await fetch(`${API_BASE}/api/v1/admin/licenses/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify({ user_id: userId }),
  });
  if (!res.ok) {
    throw apiError("POST", "/api/v1/admin/licenses/revoke", res.status, await res.json().catch(() => ({})));
  }
  return res.json();
}

export async function apiGet(path: string) {
  const res = await fetch(`${API_BASE}${path}`, { headers: { ...authHeaders() }, credentials: "include" });
  if (!res.ok) {
    handleUnauthorized(res);
    const body = await res.json().catch(() => ({}));
    throw apiError("GET", path, res.status, body);
  }
  return res.json();
}

/** U1 列表协议: paged list envelope returned by migrated list endpoints. */
export type Page<T> = { items: T[]; total: number; limit: number; offset: number };

/** Fetch a list endpoint with the U1 pagination envelope (`items/total/limit/offset`).
 * Endpoints that still return a bare array are wrapped into a Page with
 * `total = items.length` so callers work during the migration. */
export async function apiList<T>(
  path: string,
  params?: Record<string, string | number | null | undefined>,
): Promise<Page<T>> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v !== null && v !== undefined && v !== "") qs.set(k, String(v));
  }
  const query = qs.toString();
  const data = await apiGet(query ? `${path}${path.includes("?") ? "&" : "?"}${query}` : path);
  if (Array.isArray(data)) return { items: data, total: data.length, limit: data.length, offset: 0 };
  return data as Page<T>;
}

export async function apiPost(path: string, body?: unknown) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    credentials: "include",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    handleUnauthorized(res);
    const data = await res.json().catch(() => ({}));
    throw apiError("POST", path, res.status, data);
  }
  return res.json();
}

export async function apiPut(path: string, body?: unknown) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    credentials: "include",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    handleUnauthorized(res);
    const data = await res.json().catch(() => ({}));
    throw apiError("PUT", path, res.status, data);
  }
  return res.json();
}

export async function apiPatch(path: string, body?: unknown) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    credentials: "include",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    handleUnauthorized(res);
    const data = await res.json().catch(() => ({}));
    throw apiError("PATCH", path, res.status, data);
  }
  return res.json();
}

export async function apiDelete(path: string) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "DELETE",
    headers: { ...authHeaders() },
    credentials: "include",
  });
  if (!res.ok) {
    handleUnauthorized(res);
    const data = await res.json().catch(() => ({}));
    throw apiError("DELETE", path, res.status, data);
  }
  return res.json().catch(() => ({ ok: true }));
}

export async function apiCommitMigration(jobId: string, proposal_ids: string[]) {
  return apiPost(`/api/v1/settings/dataops/migrations/${jobId}/commit`, { proposal_ids });
}

/**
 * 解析存储的品牌/上传图片 URL 到 API 源。
 * - `/uploads/...`（新约定：后端存相对路径）→ 拼 API 源
 * - 绝对 `http(s)://…/uploads/...`（旧数据，曾按 api_public_base 拼出，
 *   部署环境会指向 localhost 而裂图）→ 改写到 API 源
 * - 其余（`/branding/...` 静态资源、data: 等）原样返回
 */
export function assetUrl(url?: string | null): string {
  if (!url) return "";
  let u: URL;
  try {
    u = new URL(url, API_BASE);
  } catch {
    return url;
  }
  if (!u.pathname.startsWith("/uploads/")) return url;
  let origin = API_BASE;
  try {
    origin = new URL(API_BASE).origin;
  } catch {
    /* keep raw API_BASE */
  }
  return `${origin}${u.pathname}${u.search}`;
}

export async function apiUpload(path: string, form: FormData) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { ...authHeaders() },
    credentials: "include",
    body: form,
  });
  if (!res.ok) {
    handleUnauthorized(res);
    const data = await res.json().catch(() => ({}));
    throw apiError("POST", path, res.status, data);
  }
  return res.json();
}

export async function apiUploadMigrationExcel(jobId: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${API_BASE}/api/v1/settings/dataops/migrations/${jobId}/upload-excel`, {
    method: "POST",
    headers: { ...authHeaders() },
    credentials: "include",
    body: form,
  });
  if (!res.ok) {
    throw apiError(
      "POST",
      `/api/v1/settings/dataops/migrations/${jobId}/upload-excel`,
      res.status,
      await res.json().catch(() => ({})),
    );
  }
  return res.json();
}

export type TaskOut = {
  id: string;
  title: string;
  description: string | null;
  status: "todo" | "in_progress" | "done" | "cancelled";
  priority: "low" | "normal" | "high" | "urgent";
  due_at: string | null;
  assignee: { id: string; email: string; full_name: string | null } | null;
  created_by: string | null;
  creator?: { id: string; email: string; full_name: string | null } | null;
  entity_type: string | null;
  entity_id: string | null;
  /** 关联单据的人话单号（VOY-2405）—— 显示用，别甩 UUID 给用户 */
  entity_title?: string | null;
  /** 关联单据的深链（后端给出，保证点得到真页面） */
  entity_href?: string | null;
  source: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at?: string | null;
  // —— 任务中心 2.0 ——
  assignee_user_id?: string | null;
  parent_id?: string | null;
  action_code?: string | null;
  /** 动作的可读文案键（i18n）—— 显示时用它，别把技术码甩给用户 */
  action_label_key?: string | null;
  weight?: number | null;
  collaborator_ids?: string[];
  auto_complete?: boolean;
  auto_completed?: boolean;
  completed_by?: string | null;
  work_package_id?: string | null;
  objective_id?: string | null;
};

/** 动作绑定用的「关联单据」候选项。 */
export type EntityOption = {
  id: string;
  label: string;
  status: string | null;
  ref: string | null;
};

/** 系统动作目录条目（"动作做完任务自动勾完成"的绑定目标）。 */
export type ActionSpec = {
  code: string;
  module: string;
  entity_type: string;
  label_key: string;
  label: string;
  event_kinds: string[];
  default_role: string | null;
  default_weight: number;
  default_due_days: number;
  href: string;
  severity: string;
  hint_key: string;
  matches: string[];
};

export type TaskComment = {
  id: string;
  body: string;
  author_user_id: string | null;
  author: { id: string; email: string; full_name: string | null } | null;
  mentions: string[];
  created_at: string | null;
};

export type TaskDetail = TaskOut & {
  progress: number;
  parent: TaskOut | null;
  children: TaskOut[];
  comments: TaskComment[];
  action: ActionSpec | null;
};

/** 任务中心人员（带汇报线）。 */
export type TaskPerson = {
  id: string;
  email: string;
  full_name: string | null;
  manager_user_id: string | null;
  manager_name: string | null;
  is_report: boolean;
  /** 所属部门（团队看板按此分列） */
  org_unit_code?: string;
  org_unit_name?: string;
};

export type WorkPackageOut = {
  id: string;
  code: string;
  title: string;
  description: string | null;
  entity_type: string | null;
  entity_id: string | null;
  owner_user_id: string | null;
  period: string | null;
  status: "open" | "closed";
  progress: number;
  created_at: string | null;
};

export type KeyResultOut = {
  id: string;
  objective_id: string;
  title: string;
  metric: string | null;
  unit: string | null;
  target_value: number;
  current_value: number;
  weight: number;
  status: string;
  progress: number;
};

export type ObjectiveOut = {
  id: string;
  code: string;
  title: string;
  description: string | null;
  parent_id: string | null;
  owner_user_id: string | null;
  period: string | null;
  weight: number;
  status: "draft" | "active" | "closed";
  progress: number;
  created_at: string | null;
};

export type TaskStats = {
  open: number;
  overdue: number;
  due_today: number;
  done: number;
  load: { user_id: string; name: string; open: number }[];
};

export type TaskAssignee = { id: string; email: string; full_name: string | null };

export type HomeSummary = {
  tasks: {
    open: number;
    overdue: number;
    due_today: number;
    done: number;
    groups: { overdue: number; today: number; week: number; later: number; done: number };
    /** 各桶实际展示条数（列表被上限截断时 < groups[b]） */
    shown?: { overdue: number; today: number; week: number; later: number; done: number };
    items: TaskOut[];
  };
  notifications: { unread: number; items: unknown[] };
  approvals: { count: number; items: { title?: string; href?: string }[] };
  alerts: {
    kind: string;
    title: string;
    title_i18n?: { en?: string; zh?: string } | null;
    detail: string;
    href: string;
    severity: string;
    due_in_days: number | null;
  }[];
  schedule: { kind: string; title: string; subtitle: string; start: string; href: string }[];
  kpis: { key: string; label: { en: string; zh?: string }; value: string; hint?: string; href?: string }[];
  exceptions?: { critical: number; warning: number };
  queues?: HomeQueue[];
};

// U3 工作队列：例外驱动的待办单据（行内直达单据详情）
export type HomeQueue = {
  id: string;
  label: { en: string; zh?: string };
  items: { id: string; title: string; meta?: string; href: string; urgency?: "critical" | "warning" | "info" }[];
};

export type ExceptionKind =
  | "pnl_deterioration"
  | "eta_delay"
  | "demurrage_open"
  | "claim_timebar"
  | "invoice_overdue"
  | "cert_expired"
  | "cert_expiring"
  | "off_hire_open"
  | "tc_redelivery_due"
  | "sanctions_blocked"
  | "dq_issue";

export type ExceptionItem = {
  kind: ExceptionKind;
  severity: "critical" | "warning";
  title: string;
  detail: string;
  value: string;
  entity_type: string;
  entity_id: string;
  href: string;
  detected_at: string;
};

export type ExceptionScan = {
  summary: { critical: number; warning: number; total: number };
  items: ExceptionItem[];
};

export type VoyageLifecycleStep = {
  key: "estimate" | "charter" | "execution" | "laytime" | "invoicing" | "settlement" | "closed";
  label: { en: string; zh?: string };
  state: "done" | "current" | "todo";
  href?: string | null;
  detail?: string | null;
  detail_i18n?: { en?: string | null; zh?: string | null } | null;
};

export type VoyagePnlLine = {
  key: "revenue" | "hire" | "demurrage" | "port_costs" | "canal" | "bunker" | "commission" | "emissions" | "other";
  estimated: number | null;
  actual: number | null;
  variance: number | null;
};

export type VoyageOverviewPortCall = {
  id: string;
  seq?: number;
  purpose?: string | null;
  function_code?: string | null;
  port_id?: string | null;
  port_name?: string | null;
  agent?: string | null;
  eta?: string | null;
  ata?: string | null;
  etd?: string | null;
  atd?: string | null;
};

export type VoyageOverview = {
  voyage: {
    id: string;
    voyage_no?: string | null;
    status: string;
    vessel_id: string | null;
    vessel_name: string | null;
    charter_id: string | null;
    cp_date: string | null;
    started_at: string | null;
    completed_at: string | null;
  };
  charter: {
    id: string;
    charter_no: string;
    charter_type: string;
    status: string;
    counterparty_name: string | null;
    estimate_id: string | null;
  } | null;
  estimate: {
    id: string;
    status: string;
    results_summary: { total_revenue: number | null; voyage_cost: number | null; tce: number | null } | null;
  } | null;
  lifecycle: VoyageLifecycleStep[];
  port_calls: VoyageOverviewPortCall[];
  noon_reports_count: number;
  laytime: { id: string; status: string; result_type: string | null; amount: number | null; currency: string | null }[];
  claims: { id: string; claim_no?: string | null; status?: string | null; amount?: number | null; currency?: string | null }[];
  invoices: { id: string; invoice_no?: string | null; status?: string | null; amount?: number | null; currency?: string | null }[];
  off_hire: { id: string; start_at?: string | null; end_at?: string | null; reason?: string | null; deducted_days?: number | null; status?: string; deduct_hire?: boolean }[];
  pnl: {
    estimated_pnl: number | null;
    actual_pnl: number | null;
    variance_pnl: number | null;
    currency: string;
    lines: VoyagePnlLine[];
  };
};

export type PageGuide = {
  page_key: string;
  title: { en: string; zh?: string };
  purpose: { en: string; zh?: string };
  steps: { en: string; zh?: string }[];
  upstream: { en: string; zh?: string };
  downstream: { en: string; zh?: string };
  roles: { en: string; zh?: string };
  help_slugs: string[];
};

export type OnboardingItem = {
  key: string;
  label: { en: string; zh?: string };
  hint: { en: string; zh?: string };
  done: boolean;
  href: string;
};

export type OnboardingState = {
  items: OnboardingItem[];
  progress: { done: number; total: number };
  dismissed: boolean;
};

export { API_BASE };
