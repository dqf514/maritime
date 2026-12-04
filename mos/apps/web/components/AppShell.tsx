"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { OmniSearch } from "@/components/OmniSearch";
import { NavIcon, sectionIconId } from "@/components/NavIcon";
import { NavPopup } from "@/components/NavPopup";
import { NotificationBell } from "@/components/NotificationBell";
import { ThemeToggle } from "@/components/ThemeToggle";
import { DensityToggle } from "@/components/DensityToggle";
import { Breadcrumb, type BreadcrumbItem } from "@/components/Breadcrumb";
import { clearLookupCache } from "@/components/LookupSelect";
import {
  apiGet,
  apiListLicenses,
  apiLogout,
  apiMe,
  assetUrl,
  readStorage,
  removeStorage,
  TOKEN_STORAGE_KEY,
  type LicenseList,
  type Me,
} from "@/lib/api";
import { LanguageSwitcher, useI18n } from "@/lib/i18n";
import { setDefaultTimeZone } from "@/lib/datetime";
import { AiAssistant } from "@/components/ai/AiAssistant";
import { patchAiContext } from "@/components/ai/aiContextStore";
import { useFocusTrap } from "@/components/useFocusTrap";

export type NavSection = {
  section: string;
  label: string;
  collapsed_default?: boolean;
  items: { id: string; label: string; href: string }[];
};
export type ShellBootstrap = {
  roles: string[];
  profile_tier: string;
  is_platform: boolean;
  tenant?: { id: string; code: string; name: string };
  company?: {
    display_name?: string | null;
    logo_url?: string | null;
    brand_primary?: string | null;
    brand_secondary?: string | null;
  };
  navigation: NavSection[];
  workspaces: { id: string; label: string }[];
  active_workspace: string;
  home_widgets: { id: string; title: string; title_zh?: string; href: string; hint: string; icon?: string }[];
  quick_actions: { label: string; label_zh?: string; href: string }[];
  allowed_paths?: string[];
};

const NAV_COLLAPSE_KEY = "marios_nav_collapsed";
const SEC_COLLAPSE_KEY = "marios_nav_sections";

function pathAllowed(path: string, prefixes: string[] | undefined): boolean {
  if (!prefixes?.length) return true;
  const p = (path || "/").split("?")[0];
  if (
    p.startsWith("/login") ||
    p.startsWith("/help") ||
    p.startsWith("/manual") ||
    p.startsWith("/account") ||
    p.startsWith("/home") ||
    p.startsWith("/dashboards") ||
    p.startsWith("/denied")
  ) {
    return true;
  }
  return prefixes.some((href) => {
    if (!href) return false;
    return p === href || p.startsWith(`${href}/`);
  });
}

function initials(name: string | null | undefined, email: string): string {
  const src = (name || email || "?").trim();
  if (!src) return "?";
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

export function AppShell({
  children,
  breadcrumbs,
  title,
  subtitle,
  rightPanel,
  rightPanelTitle,
}: {
  children: React.ReactNode;
  breadcrumbs?: BreadcrumbItem[];
  title?: string;
  subtitle?: string;
  rightPanel?: React.ReactNode;
  rightPanelTitle?: string;
}) {
  const [me, setMe] = useState<Me | null>(null);
  const [shell, setShell] = useState<ShellBootstrap | null>(null);
  // 席位 / 只读（许可跟人走）—— 端点仅租户管理员可读，普通用户拿不到就整段不显示。
  const [lic, setLic] = useState<LicenseList | null>(null);
  const [iconUrl, setIconUrl] = useState("/branding/mark.svg");
  const [productName, setProductName] = useState("MariOS");
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [secOpen, setSecOpen] = useState<Record<string, boolean>>({});
  const [navHint, setNavHint] = useState<{ text: string; x: number; y: number } | null>(null);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  // AI 助手面板开关 —— 触发器是状态栏链接（原右下角悬浮按钮会挡住表格分页）
  const [aiOpen, setAiOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  // 用户菜单是「非模态下拉」：复用共享 hook 只做打开时移入焦点 / 关闭时归还焦点，
  // 不做焦点陷阱——用户要能 Tab 出去继续操作页面。
  const { ref: userMenuTrapRef, skipRestoreRef: userMenuSkipRestore } =
    useFocusTrap<HTMLDivElement>(userMenuOpen);
  // 移动端抽屉导航是真正的模态遮罩层（有 backdrop + 锁滚动 + Escape 关闭），
  // 需要焦点陷阱：Tab 不能跑到被遮住的页面上。
  const { ref: mobileNavRef, onKeyDown: mobileNavTrapKeyDown } =
    useFocusTrap<HTMLElement>(mobileNavOpen);
  const router = useRouter();
  const pathname = usePathname();
  const { t, reload } = useI18n();

  const revealNavHint = useCallback(
    (el: HTMLElement, text: string) => {
      if (!navCollapsed) return;
      const r = el.getBoundingClientRect();
      setNavHint({ text, x: r.right + 10, y: r.top + r.height / 2 });
    },
    [navCollapsed],
  );
  const hideNavHint = useCallback(() => setNavHint(null), []);

  const load = useCallback(async () => {
    // Session lives in an HttpOnly cookie (sent via credentials:"include");
    // the legacy localStorage token is only a fallback header credential.
    // Probe /me directly — a 401 lands in the catch below and redirects to /login.
    const [m, s, b, l] = await Promise.all([
      apiMe(),
      apiGet("/api/v1/shell/bootstrap"),
      // 品牌是**可选**数据：取不到就退回默认品牌，不必打断用户，
      // 但要在控制台留痕（不能静默吞掉）。
      apiGet("/api/v1/public/branding").catch((ex) => {
        console.warn("[branding] 加载失败，使用默认品牌", ex);
        return null;
      }),
      // 席位 / 只读：仅租户管理员可读 —— 403 是常态（普通用户），不报错、不显示。
      apiListLicenses().catch((ex) => {
        if ((ex as { status?: number } | null)?.status !== 403) {
          console.warn("[shell] 席位信息读取失败", ex);
        }
        return null;
      }),
    ]);
    setMe(m);
    setShell(s);
    setLic(l);
    // 全局默认时区：租户 default_timezone（如 Asia/Singapore = UTC+8）。
    // 所有未显式传 tz 的 formatInTz 调用都会跟随它，而不是固定 UTC。
    setDefaultTimeZone(m?.tenant?.default_timezone);
    if (b?.icon_url) setIconUrl(assetUrl(b.icon_url));
    if (b?.product_name) setProductName(b.product_name);
    if (s?.company?.logo_url) setIconUrl(assetUrl(s.company.logo_url));
    if (s?.company?.display_name) setProductName(s.company.display_name);
    if (s?.company?.brand_primary && typeof document !== "undefined") {
      document.documentElement.style.setProperty("--brand", s.company.brand_primary);
      document.documentElement.style.setProperty("--accent", s.company.brand_primary);
    }
    await reload();

    const storedSecs = readStorage(SEC_COLLAPSE_KEY);
    const parsed: Record<string, boolean> = storedSecs ? JSON.parse(storedSecs) : {};
    const next: Record<string, boolean> = {};
    for (const sec of s.navigation as NavSection[]) {
      if (typeof parsed[sec.section] === "boolean") next[sec.section] = parsed[sec.section];
      else next[sec.section] = !sec.collapsed_default;
    }
    setSecOpen(next);
  }, [router, reload]);

  useEffect(() => {
    setNavCollapsed(readStorage(NAV_COLLAPSE_KEY) === "1");
  }, []);

  useEffect(() => {
    load().catch(() => {
      removeStorage(TOKEN_STORAGE_KEY);
      router.replace("/login");
    });
  }, [load, router]);

  useEffect(() => {
    if (!shell?.allowed_paths?.length) return;
    if (!pathAllowed(pathname, shell.allowed_paths)) {
      // B1/D7：不再静默弹回首页——给出可读的拒绝解释页（缺失角色或模块许可）
      router.replace(`/denied?m=${encodeURIComponent(pathname)}`);
    }
  }, [pathname, shell, router]);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (!userMenuRef.current?.contains(e.target as Node)) {
        // 点到别处了，焦点已经在那边，别再抢回来
        userMenuSkipRestore.current = true;
        setUserMenuOpen(false);
      }
    }
    // 焦点（Tab / 方向键）走到菜单外面就收起菜单——非模态下拉的标准行为
    function onFocusIn(e: FocusEvent) {
      if (!userMenuRef.current?.contains(e.target as Node)) {
        userMenuSkipRestore.current = true;
        setUserMenuOpen(false);
      }
    }
    if (userMenuOpen) {
      document.addEventListener("mousedown", onDoc);
      document.addEventListener("focusin", onFocusIn);
    }
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [userMenuOpen, userMenuSkipRestore]);

  useEffect(() => {
    setMobileNavOpen(false);
    // AI 助手上下文：只更新当前页面路径，保留实体绑定（由页面 binder 管理）
    patchAiContext({ page: pathname });
  }, [pathname]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setMobileNavOpen(false);
    }
    if (!mobileNavOpen) return;
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [mobileNavOpen]);

  // 用户菜单键盘操作：Escape 关闭（焦点由 hook 归还给头像按钮）、方向键在菜单项之间漫游
  const onUserMenuKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      setUserMenuOpen(false);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
      const root = userMenuTrapRef.current;
      if (!root) return;
      const nodes = Array.from(
        root.querySelectorAll<HTMLElement>(
          'a[href],button:not([disabled]),[role="menuitem"]:not([disabled])',
        ),
      ).filter((n) => n.offsetParent !== null || n === document.activeElement);
      if (!nodes.length) return;
      e.preventDefault();
      const active = document.activeElement as HTMLElement | null;
      const idx = active ? nodes.indexOf(active) : -1;
      let next = 0;
      if (e.key === "Home") next = 0;
      else if (e.key === "End") next = nodes.length - 1;
      else if (e.key === "ArrowDown") next = idx < 0 ? 0 : (idx + 1) % nodes.length;
      else next = idx < 0 ? nodes.length - 1 : (idx - 1 + nodes.length) % nodes.length;
      nodes[next].focus();
    }
  }, [userMenuTrapRef]);

  function closeMobileNav() {
    setMobileNavOpen(false);
  }

  function toggleNavCollapsed() {
    setNavCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem(NAV_COLLAPSE_KEY, next ? "1" : "0");
      if (next === false) setNavHint(null);
      return next;
    });
  }

  function toggleSection(id: string) {
    setSecOpen((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      localStorage.setItem(SEC_COLLAPSE_KEY, JSON.stringify(next));
      return next;
    });
  }

  async function signOut() {
    // Clear the server-side HttpOnly cookie first, then local state.
    await apiLogout();
    removeStorage(TOKEN_STORAGE_KEY); // legacy token cleanup
    clearLookupCache();
    router.replace("/login");
  }

  if (!me || !shell) {
    return (
      <div className="login-page">
        <p>{t("common.loading", "加载中…")}</p>
      </div>
    );
  }

  const roleLabel = shell.roles.join(" · ");
  const isActive = (href: string) => pathname === href || (href !== "/" && pathname.startsWith(href));
  const collapseLabel = navCollapsed
    ? t("shell.expand_nav", "展开导航")
    : t("shell.collapse_nav", "收起导航");

  return (
    <div
      className={`app-shell ${navCollapsed ? "nav-collapsed" : ""} ${mobileNavOpen ? "mobile-nav-open" : ""} ${rightPanel && !rightPanelOpen ? "right-panel-hidden" : ""}`}
    >
      <header className="topbar">
        <button
          type="button"
          className="nav-hamburger"
          aria-label={mobileNavOpen ? t("shell.close_nav", "关闭导航") : t("shell.open_nav", "打开导航")}
          aria-expanded={mobileNavOpen}
          aria-controls="app-sidenav"
          onClick={() => setMobileNavOpen((o) => !o)}
        >
          <span className="nav-hamburger-box" aria-hidden>
            <span />
            <span />
            <span />
          </span>
        </button>
        <Link href="/home" className="brand brand-link" onClick={closeMobileNav}>
          <img src={iconUrl} alt="" width={28} height={28} />
          <span className="brand-text">
            {productName}
            <span>{shell.is_platform ? t("shell.platform", "平台") : me.tenant.name}</span>
          </span>
        </Link>
        <div className="topbar-search">
          <OmniSearch />
        </div>
        <div className="topbar-right">
          {/* Refresh (F5) */}
          <button
            type="button"
            className="icon-btn"
            title={t("shell.refresh", "刷新 (F5)")}
            aria-label={t("shell.refresh", "刷新")}
            onClick={() => window.location.reload()}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M13.6 2.4A7 7 0 0 0 2.5 6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
              <path d="M2.4 13.6A7 7 0 0 0 13.5 9.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
              <path d="M13.5 2.5v3.5h-3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              <path d="M2.5 13.5v-3.5h3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
          {/* Fullscreen (F11) */}
          <button
            type="button"
            className="icon-btn"
            title={t("shell.fullscreen", "全屏 (F11)")}
            aria-label={t("shell.fullscreen", "全屏")}
            onClick={() => {
              if (document.fullscreenElement) {
                document.exitFullscreen();
              } else {
                document.documentElement.requestFullscreen();
              }
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M2 6V2h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              <path d="M14 6V2h-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              <path d="M2 10v4h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              <path d="M14 10v4h-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
          <NotificationBell />
          <DensityToggle />
          <div className="user-menu" ref={userMenuRef}>
            <button
              type="button"
              className="user-avatar-btn"
              aria-expanded={userMenuOpen}
              aria-haspopup="menu"
              title={me.user.full_name || me.user.email}
              onClick={() => setUserMenuOpen((o) => !o)}
            >
              <span className="user-avatar" aria-hidden>
                {initials(me.user.full_name, me.user.email)}
              </span>
            </button>
            {userMenuOpen ? (
              <div
                className="user-menu-pop"
                role="menu"
                ref={userMenuTrapRef}
                tabIndex={-1}
                onKeyDown={onUserMenuKeyDown}
              >
                <div className="user-menu-head">
                  <strong>{me.user.full_name || me.user.email}</strong>
                  <small>{me.user.email}</small>
                  <small className="user-menu-roles">{roleLabel}</small>
                </div>
                <Link
                  href="/account/security"
                  role="menuitem"
                  onClick={() => setUserMenuOpen(false)}
                >
                  {t("nav.account_sec", "账户安全")}
                </Link>
                <Link href="/help" role="menuitem" onClick={() => setUserMenuOpen(false)}>
                  {t("help.centre", "帮助中心")}
                </Link>
                <div className="user-menu-sep" />
                <div className="user-menu-setting">
                  <span>{t("shell.theme", "主题")}</span>
                  <ThemeToggle />
                </div>
                <div className="user-menu-setting">
                  <span>{t("shell.language", "语言")}</span>
                  <LanguageSwitcher />
                </div>
                <div className="user-menu-sep" />
                <button type="button" role="menuitem" className="user-menu-danger" onClick={signOut}>
                  {t("shell.sign_out", "退出登录")}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </header>
      <div className="body">
        <div
          className="nav-backdrop"
          hidden={!mobileNavOpen}
          onClick={closeMobileNav}
          aria-hidden={!mobileNavOpen}
        />
        <nav
          id="app-sidenav"
          className="sidenav"
          aria-label={t("shell.main_nav", "主导航")}
          ref={mobileNavRef}
          onKeyDown={mobileNavOpen ? mobileNavTrapKeyDown : undefined}
        >
          <div className="sidenav-mobile-head">
            <strong>{t("shell.main_nav", "主导航")}</strong>
            <button type="button" className="nav-drawer-close" onClick={closeMobileNav} aria-label={t("shell.close_nav", "关闭导航")}>
              ×
            </button>
          </div>
          <div className="sidenav-inner">
            <NavPopup
              sections={shell.navigation}
              navCollapsed={navCollapsed}
              pathname={pathname}
              onNavigate={closeMobileNav}
            />
          </div>
          <div className="sidenav-foot">
            <Link
              href="/help"
              className={pathname.startsWith("/help") ? "active" : ""}
              title={navCollapsed ? undefined : t("help.centre", "帮助中心")}
              aria-label={t("help.centre", "帮助中心")}
              onClick={closeMobileNav}
              onMouseEnter={(e) => revealNavHint(e.currentTarget, t("help.centre", "帮助中心"))}
              onMouseLeave={hideNavHint}
              onFocus={(e) => revealNavHint(e.currentTarget, t("help.centre", "帮助中心"))}
              onBlur={hideNavHint}
            >
              <span className="nav-icon-wrap" aria-hidden>
                <NavIcon id="help" />
              </span>
              <span className="nav-item-text">{t("help.centre", "帮助中心")}</span>
            </Link>
            <button
              type="button"
              className="nav-collapse-btn"
              aria-label={collapseLabel}
              title={navCollapsed ? undefined : collapseLabel}
              onClick={toggleNavCollapsed}
              onMouseEnter={(e) => revealNavHint(e.currentTarget, collapseLabel)}
              onMouseLeave={hideNavHint}
              onFocus={(e) => revealNavHint(e.currentTarget, collapseLabel)}
              onBlur={hideNavHint}
            >
              <span className="nav-icon-wrap" aria-hidden>
                {navCollapsed ? "»" : "«"}
              </span>
              <span className="nav-item-text">{collapseLabel}</span>
            </button>
          </div>
        </nav>
        {navHint ? (
          <div className="nav-float-hint" style={{ left: navHint.x, top: navHint.y }} role="tooltip">
            {navHint.text}
          </div>
        ) : null}
        <div className="main-col">
          <main className="content">
            {breadcrumbs?.length ? <Breadcrumb items={breadcrumbs} /> : null}
            {title ? (
              <div className="page-header">
                <div>
                  <h1 style={{ margin: 0 }}>{title}</h1>
                  {subtitle ? <p className="page-sub">{subtitle}</p> : null}
                </div>
              </div>
            ) : null}
            {children}
          </main>
          <footer className="statusbar">
            <span>
              {t("shell.tenant_tier", "租户 {code} · 档位 {tier}", {
                code: me.tenant.code,
                tier: me.tenant.profile_tier,
              })}
            </span>
            {lic && lic.entitlement.kind !== "demo" ? (
              <span className="muted">
                {lic.entitlement.seats_total == null
                  ? t("shell.seats_unlimited", "{used} seats", { used: lic.entitlement.seats_used })
                  : t("shell.seats", "{used}/{total} seats", {
                      used: lic.entitlement.seats_used,
                      total: lic.entitlement.seats_total,
                    })}
              </span>
            ) : null}
            {lic?.entitlement.read_only ? (
              <span className="badge badge-warn">{t("shell.readonly", "Read-only")}</span>
            ) : null}
            <span className="muted">{roleLabel}</span>
            <span className="statusbar-search-hint">{t("shell.omni_search", "搜索 (Ctrl+K)")}</span>
            <span className="ok-dot">{t("common.online", "在线")}</span>
            <button
              type="button"
              className="statusbar-ai"
              title={`${t("ai.assist.open", "AI 助手")} (Ctrl+J)`}
              aria-expanded={aiOpen}
              onClick={() => setAiOpen((o) => !o)}
            >
              ✦ {t("ai.assist.open", "AI 助手")}
            </button>
          </footer>
        </div>
        {/* Right contextual panel — AI / properties / details */}
        {rightPanel ? (
          <aside className={`right-panel ${rightPanelOpen ? "visible" : "hidden"}`}>
            <div className="panel-header">
              <span>{rightPanelTitle || t("shell.details", "详情")}</span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 18, height: 18 }}
                onClick={() => setRightPanelOpen(false)}
                aria-label={t("shell.close_panel", "收起面板")}
              >
                ×
              </button>
            </div>
            <div className="panel-body" style={{ flex: 1, overflow: "auto" }}>
              {rightPanel}
            </div>
          </aside>
        ) : null}
        {/* Right panel toggle (floating) */}
        {rightPanel && !rightPanelOpen ? (
          <button
            type="button"
            className="right-panel-toggle icon-btn"
            onClick={() => setRightPanelOpen(true)}
            title={t("shell.open_panel", "展开面板")}
            aria-label={t("shell.open_panel", "展开面板")}
            style={{
              position: "fixed",
              right: 0,
              top: "50%",
              transform: "translateY(-50%)",
              zIndex: 40,
              width: 18,
              height: 48,
              borderRadius: "4px 0 0 4px",
              border: "1px solid var(--chrome-border)",
              borderRight: "none",
              background: "var(--chrome-bg)",
              color: "var(--muted)",
              fontSize: 12,
            }}
          >
            ‹
          </button>
        ) : null}
        {/* 全局 AI 助手（状态栏链接唤起滑出面板，Ctrl+J 切换） */}
        <AiAssistant open={aiOpen} onOpenChange={setAiOpen} />
      </div>
    </div>
  );
}

export function useShellBootstrap() {
  const [shell, setShell] = useState<ShellBootstrap | null>(null);
  const [error, setError] = useState(false);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setError(false);
    apiGet("/api/v1/shell/bootstrap")
      .then((s) => {
        if (!cancelled) setShell(s);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [nonce]);
  return { shell, error, retry: () => setNonce((n) => n + 1) };
}
