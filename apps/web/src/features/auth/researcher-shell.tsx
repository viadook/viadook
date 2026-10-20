"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Building2, LogOut, MessagesSquare, Users } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { authLogout } from "@/api/generated/sdk.gen";
import { LogoMark } from "@/components/brand";
import { ThemeToggle } from "@/components/theme-toggle";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChangePasswordForm } from "@/features/auth/change-password-form";
import { useMe } from "@/features/auth/queries";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { ApiError } from "@/lib/api";
import { initials } from "@/lib/initials";
import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { href: "/", key: "interviews", icon: MessagesSquare, adminOnly: false },
  { href: "/clients", key: "clients", icon: Building2, adminOnly: false },
  { href: "/workspace", key: "workspace", icon: Users, adminOnly: true },
] as const;

function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/" || pathname.startsWith("/interviews");
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Комната и результаты — на весь экран: без боковой панели, чтобы видео и шкала занимали всё место. */
function focusRoute(pathname: string): "room" | "results" | null {
  if (/^\/interviews\/[^/]+\/room\/?$/.test(pathname)) return "room";
  if (/^\/interviews\/[^/]+\/results\/?$/.test(pathname)) return "results";
  return null;
}

/** Защищённый макет исследователя: тёмная боковая панель, меню пользователя, редирект на /login при 401. */
export function ResearcherShell({ children }: { children: React.ReactNode }) {
  const t = useTranslations();
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const me = useMe();

  const unauthorized = me.error instanceof ApiError && me.error.status === 401;
  useEffect(() => {
    if (unauthorized) router.replace("/login");
  }, [unauthorized, router]);

  const logout = useMutation({
    mutationFn: () => authLogout({ throwOnError: true }),
    onSuccess: () => {
      queryClient.clear();
      router.replace("/login");
    },
  });

  if (me.isError && !unauthorized) {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <Alert variant="destructive" role="alert" className="max-w-md">
          <AlertDescription className="flex flex-col gap-3">
            {errorMessage(me.error)}
            <Button variant="outline" size="sm" className="w-fit" onClick={() => me.refetch()}>
              {t("common.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      </main>
    );
  }

  if (!me.data) {
    return (
      <div className="flex min-h-screen" aria-busy="true">
        <Skeleton className="hidden h-screen w-60 rounded-none lg:block" />
        <div className="flex flex-1 flex-col gap-4 p-8">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    );
  }

  if (me.data.must_change_password) {
    return <ChangePasswordForm onLogout={() => logout.mutate()} />;
  }

  const focus = focusRoute(pathname);
  if (focus === "room") {
    return <main className="h-screen min-w-0 overflow-hidden">{children}</main>;
  }
  if (focus === "results") {
    return (
      <main id="main" className="min-w-0 lg:h-screen lg:overflow-hidden">
        {children}
      </main>
    );
  }

  const items = NAV_ITEMS.filter((item) => !item.adminOnly || me.data.role === "admin");

  return (
    <div className="flex min-h-screen flex-col lg:flex-row">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t("nav.skip")}
      </a>
      <aside className="flex shrink-0 flex-col bg-sidebar text-sidebar-foreground lg:sticky lg:top-0 lg:h-screen lg:w-60">
        <div className="flex items-center gap-3 px-4 py-4 lg:py-5">
          <LogoMark tone="light" />
          <div className="min-w-0">
            <div
              translate="no"
              className="truncate text-sm leading-tight font-semibold text-sidebar-accent-foreground"
            >
              {t("app.name")}
            </div>
            <div className="truncate text-xs text-sidebar-foreground/70">{me.data.workspace.name}</div>
          </div>
        </div>
        <nav aria-label={t("nav.main")} className="flex gap-1 px-2 pb-2 lg:flex-1 lg:flex-col lg:pb-0">
          {items.map((item) => {
            const active = isActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                  active && "bg-sidebar-accent text-sidebar-accent-foreground",
                )}
              >
                <item.icon className="size-4 shrink-0" aria-hidden="true" />
                {t(`nav.${item.key === "clients" && me.data.role !== "admin" ? "projects" : item.key}`)}
              </Link>
            );
          })}
        </nav>
        <div className="hidden items-center gap-3 border-t border-sidebar-border px-4 py-3 lg:flex">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-sidebar-accent text-xs font-semibold text-sidebar-accent-foreground"
          >
            {initials(me.data.user.display_name)}
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-sidebar-accent-foreground">
              {me.data.user.display_name}
            </div>
            <div className="truncate text-xs text-sidebar-foreground/70">
              {t(`workspace.role.${me.data.role}`)}
            </div>
          </div>
          <ThemeToggle className="text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground" />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("auth.logout")}
                className="text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                onClick={() => logout.mutate()}
                disabled={logout.isPending}
              >
                <LogOut aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t("auth.logout")}</TooltipContent>
          </Tooltip>
        </div>
      </aside>
      <main id="main" className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-screen-2xl px-4 py-5 sm:px-6 lg:px-8">{children}</div>
      </main>
    </div>
  );
}
