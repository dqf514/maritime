"use client";

import { RefreshButton } from "@/components/RefreshButton";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { PageHeader } from "@/components/PageHeader";
import { RecordModal } from "@/components/RecordModal";
import { SavedViews } from "@/components/SavedViews";
import { Toolbar } from "@/components/Toolbar";
import { useListHotkeys } from "@/components/useListHotkeys";
import { DataGrid } from "@/components/grid";
import type { ColumnDef } from "@/components/grid/types";
import {
  apiAssignLicense,
  apiDelete,
  apiGet,
  apiListLicenses,
  apiMe,
  apiPatch,
  apiPost,
  apiRevokeLicense,
  generateTempPassword,
  type LicenseItem,
  type LicenseList,
} from "@/lib/api";
import { msgOf, handled } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { useListQuery } from "@/lib/useListQuery";
import { StateView } from "@/components/StateView";
import { useToast } from "@/components/ToastProvider";

type UserRow = {
  id: string;
  email: string;
  full_name: string | null;
  status: string;
  roles: string[];
  org_unit_id?: string | null;
  org_unit_code?: string | null;
  org_unit_name?: string | null;
  /** 汇报上级（任务中心据此分派 / 转派） */
  manager_user_id?: string | null;
  manager_name?: string | null;
};
type RoleRow = { code: string; name: string };
type OrgUnit = { id: string; code: string; name: string; unit_type: string };

// Fallback text must match the UI default language (English) — a Chinese
// fallback leaks into the English UI whenever the i18n bundle is missing the
// key. The zh wording lives in the server-side i18n catalogue.
const BUSINESS_ROLES_HINT =
  "You can tick multiple business roles (e.g. chartering + operations) for one-person desks in small companies; the tenant admin role can coexist with business roles.";

function UsersAdminPage() {
  const { t, locale } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const { query, setQuery, page, limit } = useListQuery();
  const filterOrg = query.dept ?? "";
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [orgs, setOrgs] = useState<OrgUnit[]>([]);
  const [open, setOpen] = useState<UserRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [edit, setEdit] = useState({
    email: "",
    full_name: "",
    status: "active",
    role_codes: ["viewer"] as string[],
    org_unit_id: "",
    manager_user_id: "",
  });
  const [saving, setSaving] = useState(false);
  const [initialPw, setInitialPw] = useState("");
  // 主列表加载态 / 错误态（P1-4）：失败不能静默变成「无数据」
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState("");
  // 角色 / 组织单元属于下拉参考数据，失败要可见但不能整页报错
  const [refWarn, setRefWarn] = useState("");
  // 许可（跟人走）：谁被指定了许可 + 席位用量。
  // 端点要求租户管理员 —— 拿不到就整块隐藏（不是错误，是「这个账号管不了许可」）。
  const [licenses, setLicenses] = useState<LicenseList | null>(null);
  const [licenseBusy, setLicenseBusy] = useState("");
  const [isTenantAdmin, setIsTenantAdmin] = useState(false);

  const assignableRoles = roles.filter((r) => r.code !== "platform_admin");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadErr("");
    try {
      const [u, r, o, me] = await Promise.all([
        apiGet("/api/v1/admin/users"),
        apiGet("/api/v1/admin/roles").catch((e) => {
          setRefWarn(msgOf(e, t("common.failed", "失败")));
          return [];
        }),
        apiGet("/api/v1/admin/org-units").catch((e) => {
          setRefWarn(msgOf(e, t("common.failed", "失败")));
          return [];
        }),
        apiMe().catch((e) => {
          setRefWarn(msgOf(e, t("common.failed", "失败")));
          return null;
        }),
      ]);
      setUsers(u);
      setRoles(r);
      setOrgs(o);
      setIsTenantAdmin(Boolean(me?.user.roles?.includes("tenant_admin")));
      // 许可端点仅租户管理员可读 —— 403 时不报错，只是没有许可列可管。
      const lic = await apiListLicenses().catch((e) => {
        console.warn("[licenses] 许可清单读取失败", e);
        return null;
      });
      setLicenses(lic);
    } catch (e) {
      setUsers([]);
      setLoadErr(msgOf(e, t("page.users.admin_required", "需要租户管理员角色")));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  function toggleRole(list: string[], code: string): string[] {
    if (list.includes(code)) {
      const next = list.filter((c) => c !== code);
      return next.length ? next : ["viewer"];
    }
    return [...list.filter((c) => c !== "viewer" || code === "viewer"), code];
  }

  function openCreate() {
    setCreating(true);
    setOpen(null);
    setEdit({
      email: "",
      full_name: "",
      status: "active",
      role_codes: ["viewer"],
      org_unit_id: "",
      manager_user_id: "",
    });
  }

  useListHotkeys(openCreate);

  function closeModal() {
    setOpen(null);
    setCreating(false);
  }

  async function copyInitialPw() {
    try {
      await navigator.clipboard.writeText(initialPw);
    } catch {
      window.prompt(t("page.users.copy_manual", "请手动复制初始密码："), initialPw);
    }
    setInitialPw("");
  }

  function openRow(u: UserRow) {
    setCreating(false);
    setOpen(u);
    setEdit({
      email: u.email,
      full_name: u.full_name || "",
      status: u.status,
      role_codes: u.roles.length ? u.roles : ["viewer"],
      org_unit_id: u.org_unit_id || "",
      manager_user_id: u.manager_user_id || "",
    });
  }

  async function save() {
    setSaving(true);
    try {
      if (creating || !open) {
        const password = generateTempPassword();
        await apiPost("/api/v1/admin/users", {
          email: edit.email,
          full_name: edit.full_name,
          password,
          role_codes: edit.role_codes.length ? edit.role_codes : ["viewer"],
          org_unit_id: edit.org_unit_id || null,
          manager_user_id: edit.manager_user_id || null,
        });
        setInitialPw(password);
        toast.success(t("page.users.created", "用户已创建；初始密码已生成，请通过安全渠道传达。"));
      } else {
        const clearOrg = !edit.org_unit_id;
        await apiPatch(`/api/v1/admin/users/${open.id}`, {
          full_name: edit.full_name,
          status: edit.status,
          role_codes: edit.role_codes.length ? edit.role_codes : ["viewer"],
          org_unit_id: edit.org_unit_id || null,
          clear_org: clearOrg,
          manager_user_id: edit.manager_user_id || null,
          clear_manager: !edit.manager_user_id,
        });
        toast.success(t("common.saved", "已保存"));
      }
      closeModal();
      await load();
    } catch {
      toast.error(creating ? t("page.users.create_fail", "创建失败") : t("common.failed", "失败"));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!open) return;
    setSaving(true);
    try {
      await apiDelete(`/api/v1/admin/users/${open.id}`);
      toast.success(t("common.recycled", "已移入回收站"));
      closeModal();
      await load();
    } catch (err: any) {
      toast.error(msgOf(err, t("common.failed", "失败")));
    } finally {
      setSaving(false);
    }
  }

  // 许可跟人走：许可清单按 user_id 索引，列表行直接查。
  const licenseByUser = useMemo(() => {
    const map = new Map<string, LicenseItem>();
    for (const item of licenses?.items ?? []) map.set(item.id, item);
    return map;
  }, [licenses]);

  const assignLicense = useCallback(
    async (u: UserRow) => {
      setLicenseBusy(u.id);
      try {
        await apiAssignLicense(u.id);
        toast.success(t("page.users.license_assigned", "License assigned"));
        await load();
      } catch (ex) {
        const code = (ex as { code?: string } | null)?.code;
        if (code === "SEAT_LIMIT_REACHED") {
          toast.error(
            t(
              "page.users.seat_limit",
              "All licenses are assigned — revoke one first or upgrade the plan.",
            ),
          );
        } else {
          toast.error(msgOf(ex, t("common.failed", "Failed")));
        }
      } finally {
        setLicenseBusy("");
      }
    },
    [load, t, toast],
  );

  const revokeLicense = useCallback(
    async (u: UserRow) => {
      setLicenseBusy(u.id);
      try {
        await apiRevokeLicense(u.id);
        toast.success(t("page.users.license_revoked", "License revoked"));
        await load();
      } catch (ex) {
        toast.error(msgOf(ex, t("common.failed", "Failed")));
      } finally {
        setLicenseBusy("");
      }
    },
    [load, t, toast],
  );

  function RoleCheckboxes({
    value,
    onChange,
  }: {
    value: string[];
    onChange: (next: string[]) => void;
  }) {
    return (
      <div className="role-check-grid">
        {assignableRoles.map((r) => (
          <label key={r.code} className="role-check">
            <input
              type="checkbox"
              checked={value.includes(r.code)}
              onChange={() => onChange(toggleRole(value, r.code))}
            />
            <span>{t(`role.${r.code}`, r.name)}</span>
            <code>{r.code}</code>
          </label>
        ))}
      </div>
    );
  }

  // 汇报上级候选人：同租户其他在职用户（不能选自己）
  const managerCandidates = useMemo(
    () => users.filter((u) => u.id !== open?.id && u.status === "active"),
    [users, open?.id],
  );

  const filtered = filterOrg ? users.filter((u) => u.org_unit_id === filterOrg) : users;
  // 分页（P1-28）：列表不再一次性渲染全表，且截断对用户可见
  const totalPages = Math.max(1, Math.ceil(filtered.length / limit));
  const safePage = Math.min(page, totalPages);
  const pagedUsers = filtered.slice((safePage - 1) * limit, safePage * limit);
  const setPage = (p: number) => setQuery({ page: p > 1 ? p : null });

  const columns = useMemo<ColumnDef<UserRow>[]>(() => {
    // 许可列：只在许可清单拿到时才出现（拿不到就别把所有人都显示成「无许可」）。
    const licenseCol: ColumnDef<UserRow> = {
      key: "license",
      title: t("page.users.license_col", "License"),
      width: 150,
      value: (r) => (licenseByUser.get(r.id)?.licensed ? "licensed" : "none"),
      render: (_v, r) =>
        licenseByUser.get(r.id)?.licensed ? (
          <span className="badge badge-ok">{t("page.users.license_yes", "Licensed")}</span>
        ) : (
          <span className="muted">{t("page.users.license_no", "No license (read-only)")}</span>
        ),
    };
    // 许可操作列只在租户管理员名下出现（后端同样只放行 tenant_admin）。
    const licenseActionsCol: ColumnDef<UserRow> = {
      key: "license_actions",
      title: "",
      width: 220,
      render: (_v, r) => {
        const licensed = licenseByUser.get(r.id)?.licensed === true;
        const busy = licenseBusy === r.id;
        return (
          <span className="row-actions" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => void assignLicense(r)}
            >
              {t("page.users.assign_license", "Assign license")}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={busy || !licensed}
              onClick={() => void revokeLicense(r)}
            >
              {t("page.users.revoke_license", "Revoke license")}
            </button>
          </span>
        );
      },
    };
    return [
    { key: "full_name", title: t("common.name", "姓名"), width: 160, value: (r) => r.full_name || "" },
    { key: "email", title: t("common.email", "邮箱"), minWidth: 200, value: (r) => r.email },
    {
      key: "org_unit_name",
      title: t("page.org.dept", "部门"),
      width: 180,
      value: (r) => r.org_unit_name || "",
      render: (_v, r) => (r.org_unit_name ? `${r.org_unit_code} · ${r.org_unit_name}` : "—"),
    },
    {
      key: "roles",
      title: t("common.roles", "角色"),
      minWidth: 160,
      value: (r) => r.roles.join(", "),
      // 角色 code → role.* 词表（未知 code 回退原文）
      render: (_v, r) => (
        <span>{r.roles.map((c) => t(`role.${c}`, c)).join(locale.startsWith("zh") ? "、" : ", ")}</span>
      ),
    },
    {
      key: "manager_name",
      title: t("page.users.manager", "汇报上级"),
      width: 140,
      value: (r) => r.manager_name || "",
      render: (_v, r) => r.manager_name || "—",
    },
    {
      key: "status",
      title: t("common.status", "状态"),
      width: 100,
      value: (r) => r.status,
      render: (v) => <span className={`badge badge-${v === "active" ? "ok" : v === "invited" ? "info" : "warn"}`}>{t(`status.${v}`, String(v))}</span>,
    },
      ...(licenses && licenses.entitlement.kind !== "demo" ? [licenseCol] : []),
      ...(isTenantAdmin && licenses && licenses.entitlement.kind !== "demo" ? [licenseActionsCol] : []),
    ];
  }, [locale, t, licenses, isTenantAdmin, licenseByUser, licenseBusy, assignLicense, revokeLicense]);

  return (
    <AppShell>
      <PageHeader
        breadcrumb={[{ label: t("nav.admin", "Administration") }]}
        title={t("page.users.title", "用户与角色")}
        subtitle={
          <>
            {t("page.users.sub", "点击用户行打开编辑。一人可同时拥有多个业务角色，并归属到组织部门。")}{" "}
            <Link href="/admin/org">{t("page.org.title", "组织架构")}</Link>
            {" · "}
            <Link href="/admin/security">{t("page.security.title", "登录与安全")}</Link>
          </>
        }
        actions={
          <>
            <SavedViews storageKey="admin_users" onApply={(q) => router.replace(`/admin/users${q}`)} />
            <Link href="/settings/recycle" className="btn btn-ghost">
              {t("nav.recycle", "回收站")}
            </Link>
          </>
        }
      />
      {licenses ? (
        licenses.entitlement.kind === "demo" ? (
          // 演示环境不占席位 —— 显示"无许可"只会让人以为功能没开
          <p className="muted">{t("page.users.seats_demo", "Demo tenant — licences do not apply here.")}</p>
        ) : (
          <p className="muted">
            {t("page.users.seats_usage", "Seat usage")}:{" "}
            {licenses.seats_total == null
              ? t("page.users.seats_unlimited", "Unlimited")
              : `${licenses.seats_used} / ${licenses.seats_total} · ${t("page.users.seats_left", "{n} left", {
                  n: licenses.seats_left ?? 0,
                })}`}
          </p>
        )
      ) : null}
      {initialPw ? (
        <p className="flash">
          {t("page.users.pw_ready", "初始密码已生成（仅此一次，复制后即不再显示）。")}{" "}
          <button type="button" className="btn btn-ghost" onClick={() => copyInitialPw().catch(() => setInitialPw(""))}>
            {t("page.users.copy_pw", "复制初始密码")}
          </button>
        </p>
      ) : null}
      <Toolbar
        filterCount={filterOrg ? 1 : 0}
        onClearFilters={() => setQuery({ dept: null }, { resetPage: true })}
        right={
          <>
            <select
              className="input input-sm"
              value={filterOrg}
              onChange={(e) => setQuery({ dept: e.target.value || null }, { resetPage: true })}
              aria-label={t("page.users.filter_dept", "按部门筛选")}
            >
              <option value="">{t("common.all", "全部")}</option>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.code} · {o.name}
                </option>
              ))}
            </select>
          </>
        }
      >
        <button type="button" className="btn btn-primary" onClick={openCreate}>
          {t("page.users.invite", "新建用户")}
        </button>
        <RefreshButton label={t("common.refresh", "Refresh")} className="btn btn-sm" onClick={() => load().catch(handled)} />
      </Toolbar>
      {refWarn ? <p className="flash-err">{refWarn}</p> : null}
      <div className="panel">
        <StateView
          loading={loading}
          error={loadErr || undefined}
          empty={!loadErr && !filtered.length}
          emptyText={t("common.none", "无")}
          onRetry={() => void load()}
        >
          <DataGrid<UserRow>
            columns={columns}
            data={pagedUsers}
            rowKey={(u) => u.id}
            storageKey="admin_users_grid"
            emptyText={t("common.none", "无")}
            showFooter={false}
            onRowClick={(u) => openRow(u)}
            onRowDoubleClick={(u) => openRow(u)}
          />
        </StateView>
        {!loadErr ? (
          <div className="dt-pagination">
            <span className="dt-page-info">
              {t("common.page_of", "{from}-{to} of {n}", {
                from: filtered.length ? (safePage - 1) * limit + 1 : 0,
                to: Math.min(safePage * limit, filtered.length),
                n: filtered.length,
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

      <RecordModal
        open={creating || Boolean(open)}
        title={creating ? t("page.users.invite", "新建用户") : t("page.users.edit", "编辑用户")}
        onClose={closeModal}
        onSave={save}
        onDelete={creating ? undefined : remove}
        canDelete={!creating}
        saving={saving}
      >
        {creating ? (
          <label>
            {t("common.email", "邮箱")}
            <input type="email" value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} required />
          </label>
        ) : (
          <p className="muted">{open?.email}</p>
        )}
        <label>
          {t("page.users.full_name", "姓名")}
          <input value={edit.full_name} onChange={(e) => setEdit({ ...edit, full_name: e.target.value })} required />
        </label>
        <label>
          {t("page.org.dept", "部门")}
          <select value={edit.org_unit_id} onChange={(e) => setEdit({ ...edit, org_unit_id: e.target.value })}>
            <option value="">{t("page.org.unassigned", "未分配")}</option>
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.code} · {o.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("page.users.manager", "汇报上级")}
          <select
            value={edit.manager_user_id}
            onChange={(e) => setEdit({ ...edit, manager_user_id: e.target.value })}
          >
            <option value="">{t("page.users.manager_none", "无（部门负责人）")}</option>
            {managerCandidates.map((u) => (
              <option key={u.id} value={u.id}>
                {u.full_name || u.email}
              </option>
            ))}
          </select>
        </label>
        {!creating ? (
          <label>
            {t("common.status", "状态")}
            <select value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })}>
              <option value="active">{t("status.active", "active")}</option>
              <option value="disabled">{t("status.disabled", "disabled")}</option>
              <option value="invited">{t("status.invited", "invited")}</option>
            </select>
          </label>
        ) : null}
        <div>
          <div className="muted" style={{ marginBottom: "0.4rem", fontSize: "0.85rem" }}>
            {t("page.users.roles_multi", BUSINESS_ROLES_HINT)}
          </div>
          <RoleCheckboxes
            value={edit.role_codes}
            onChange={(role_codes) => setEdit({ ...edit, role_codes })}
          />
        </div>
      </RecordModal>
    </AppShell>
  );
}

// Next 16: useSearchParams（useListQuery）须位于 Suspense 边界内
export default function Page() {
  return (
    <Suspense fallback={null}>
      <UsersAdminPage />
    </Suspense>
  );
}
