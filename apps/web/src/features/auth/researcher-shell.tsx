"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { authLogout } from "@/api/generated/sdk.gen";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/features/auth/queries";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { href: "/", key: "interviews", adminOnly: false },
  { href: "/clients", key: "clients", adminOnly: false },
  { href: "/workspace", key: "workspace", adminOnly: true },
] as const;

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

/** Защищённый макет исследователя: шапка, боковая навигация, редирект на /login при 401. */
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
      <div className="flex min-h-screen flex-col gap-4 p-4" aria-busy="true">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center justify-between gap-4 border-b border-border px-4 py-3">
        <span className="text-base font-semibold">{me.data.workspace.name}</span>
        <div className="flex items-center gap-3 text-sm">
          <span className="text-muted-foreground">{me.data.user.display_name}</span>
          <Separator orientation="vertical" className="h-4" />
          <Button variant="ghost" size="sm" onClick={() => logout.mutate()} disabled={logout.isPending}>
            <LogOut aria-hidden="true" />
            {t("auth.logout")}
          </Button>
        </div>
      </header>
      <div className="flex flex-1">
        <nav
          aria-label={t("nav.main")}
          className="flex w-48 shrink-0 flex-col gap-1 border-r border-border p-2"
        >
          {NAV_ITEMS.filter((item) => !item.adminOnly || me.data.role === "admin").map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={isActive(pathname, item.href) ? "page" : undefined}
              className={cn(
                "rounded-md px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                isActive(pathname, item.href) && "bg-accent text-accent-foreground",
              )}
            >
              {t(`nav.${item.key}`)}
            </Link>
          ))}
        </nav>
        <main className="min-w-0 flex-1 p-6">{children}</main>
      </div>
    </div>
  );
}
