import { ResearcherShell } from "@/features/auth/researcher-shell";

export default function ResearcherLayout({ children }: { children: React.ReactNode }) {
  return <ResearcherShell>{children}</ResearcherShell>;
}
