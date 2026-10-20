import { useTranslations } from "next-intl";
import { LogoMark } from "@/components/brand";

/** Вход и приглашение: слева тёмная панель продукта, справа форма. */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = useTranslations("app");
  return (
    <main className="grid min-h-screen lg:grid-cols-[1fr_minmax(440px,540px)]">
      <section className="hidden flex-col justify-between bg-sidebar p-12 text-sidebar-foreground lg:flex">
        <div className="flex items-center gap-3">
          <LogoMark className="size-9" />
          <span className="text-base font-semibold text-sidebar-accent-foreground">{t("name")}</span>
        </div>
        <div className="max-w-md">
          <p className="text-3xl leading-tight font-semibold tracking-tight text-balance text-sidebar-accent-foreground">
            {t("tagline")}
          </p>
          <p className="mt-4 text-sm leading-relaxed text-sidebar-foreground/80">{t("taglineDetail")}</p>
        </div>
        <p className="text-xs text-sidebar-foreground/60">{t("footer")}</p>
      </section>
      <section className="flex items-center justify-center p-6">{children}</section>
    </main>
  );
}
