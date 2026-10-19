import { getTranslations } from "next-intl/server";
import { EmptyState, PageHeader } from "@/components/empty-state";

export default async function InterviewsPage() {
  const t = await getTranslations("interviews");
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <PageHeader title={t("title")} />
      <EmptyState text={t("empty")} />
    </div>
  );
}
