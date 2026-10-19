import { RespondentFlow } from "@/features/respondent/respondent-flow";

export default async function RespondentPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <RespondentFlow linkToken={token} />;
}
