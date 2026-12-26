import { redirect } from "next/navigation";

// La FASE 2 vive ahora dentro del Taller (paso 2 · Diagnóstico). Se conserva la dirección antigua.
export default function Fase2Redirect() {
  redirect("/admin/taller?paso=2");
}
