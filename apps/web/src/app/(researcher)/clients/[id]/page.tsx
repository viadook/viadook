import { ClientCard } from "@/features/clients/client-card";

export default async function ClientPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClientCard id={id} />;
}
