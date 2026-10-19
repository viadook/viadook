import { InterviewCard } from "@/features/interviews/interview-card";

export default async function InterviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <InterviewCard id={id} />;
}
