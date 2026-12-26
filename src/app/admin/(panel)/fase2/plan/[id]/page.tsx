import { redirect } from "next/navigation";

// Dirección antigua de los planes: ahora están en /admin/taller/plan/[id].
export default async function OldPlanRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/admin/taller/plan/${encodeURIComponent(id)}`);
}
