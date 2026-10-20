import { useTranslations } from "next-intl";
import { ThemeToggle } from "@/components/theme-toggle";

/** Вход и приглашение: слева тёмная панель продукта, справа форма. */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = useTranslations("app");
  return (
    <main className="grid min-h-screen lg:grid-cols-[1fr_minmax(440px,540px)]">
      <section className="hidden flex-col justify-between bg-sidebar p-12 text-sidebar-foreground lg:flex">
        {/* biome-ignore lint/performance/noImgElement: статичный SVG-логотип из public */}
        <img src="/brand/viadook-logo-white.svg" alt="viadook" className="h-24 w-auto self-start" />
        <div className="max-w-md">
          <p className="text-3xl leading-tight font-semibold tracking-tight text-balance text-sidebar-accent-foreground">
            {t("tagline")}
          </p>
          <p className="mt-4 text-sm leading-relaxed text-sidebar-foreground/80">{t("taglineDetail")}</p>
        </div>
        <p className="text-xs text-sidebar-foreground/60">{t("footer")}</p>
      </section>
      <section className="relative flex items-center justify-center p-6">
        <ThemeToggle className="absolute top-4 right-4" />
        {children}
      </section>
    </main>
  );
}
