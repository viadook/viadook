import { InterviewCreateForm } from "@/features/interviews/interview-create-form";

export default async function NewInterviewPage({
  searchParams,
}: {
  searchParams: Promise<{ project_id?: string | string[] }>;
}) {
  const { project_id } = await searchParams;
  const defaultProjectId = Array.isArray(project_id) ? project_id[0] : project_id;
  return <InterviewCreateForm defaultProjectId={defaultProjectId} />;
}
