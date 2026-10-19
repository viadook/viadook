import { ProjectCard } from "@/features/projects/project-card";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ProjectCard id={id} />;
}
