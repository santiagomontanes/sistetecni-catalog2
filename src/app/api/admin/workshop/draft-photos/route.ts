import { NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { requireErpPermission } from "@/lib/erpAuth/auth";
import { getAdminClient } from "@/supabase/admin";
import { imageKind } from "@/lib/operations/image";
import { boundedFormData } from "@/lib/operations/upload";

// Fotos opcionales durante el borrador de recepción. Mismo bucket privado y mismas validaciones que las fotos de la ficha.
// La foto queda atada al borrador abierto de ESA etiqueta y de ESE usuario; al confirmar pasa a la ficha del equipo creado.
export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };
const token = (r: Request) => r.headers.get("authorization")?.replace(/^Bearer /, "");
const qrSchema = z.string().trim().regex(/^STU-\d{6,}$/);

export async function GET(request: Request) {
  try {
    const { client } = await requireErpPermission(token(request), "inventory.read");
    const qr = qrSchema.parse(new URL(request.url).searchParams.get("qr"));
    const { data, error } = await client.rpc("erp_draft_photos", { p_qr: qr });
    if (error) throw error;
    const admin = getAdminClient();
    const photos = await Promise.all(((data ?? []) as { id: string; path: string; createdAt: string }[]).map(async p => {
      const { data: s, error: e } = await admin.storage.from("workshop-private").createSignedUrl(p.path, 120);
      if (e) throw e;
      return { id: p.id, url: s.signedUrl, createdAt: p.createdAt };
    }));
    return NextResponse.json({ photos }, { headers });
  } catch { return NextResponse.json({ error: "No se pudieron cargar las fotos del borrador." }, { status: 403, headers }); }
}

export async function POST(request: Request) {
  try {
    const { client } = await requireErpPermission(token(request), "inventory.manage");
    if (Number(request.headers.get("content-length") ?? 0) > 5_300_000) return NextResponse.json({ error: "Máximo 5 MB." }, { status: 413, headers });
    const form = await boundedFormData(request);
    const qr = qrSchema.parse(form.get("qr")); const file = form.get("file");
    if (!(file instanceof File) || file.size > 5_242_880 || file.size < 12) return NextResponse.json({ error: "Seleccione una imagen JPEG, PNG o WebP de hasta 5 MB." }, { status: 400, headers });
    const bytes = new Uint8Array(await file.arrayBuffer()), mime = imageKind(bytes);
    if (!mime || file.type !== mime) return NextResponse.json({ error: "El archivo no coincide con un formato de imagen permitido." }, { status: 400, headers });
    const draft = await client.rpc("erp_reception_draft_get", { p_qr: qr });
    if (draft.error || !draft.data?.mine) return NextResponse.json({ error: "Guarde primero el borrador de esta recepción (escriba algún dato) para adjuntar fotos." }, { status: 409, headers });
    const path = `drafts/${draft.data.id}/${randomUUID()}.${mime === "image/jpeg" ? "jpg" : mime.split("/")[1]}`;
    const store = getAdminClient().storage.from("workshop-private");
    const up = await store.upload(path, bytes, { contentType: mime, upsert: false });
    if (up.error) throw up.error;
    const saved = await client.rpc("erp_draft_photo_add", { p_qr: qr, p_path: path, p_mime: mime, p_bytes: file.size });
    // Si el registro falla, el archivo se borra en el acto: no quedan huérfanos.
    if (saved.error) { await store.remove([path]); throw saved.error; }
    return NextResponse.json({ id: saved.data }, { headers });
  } catch { return NextResponse.json({ error: "No se guardó la foto. Puede continuar la recepción sin ella." }, { status: 400, headers }); }
}

export async function DELETE(request: Request) {
  try {
    const { client } = await requireErpPermission(token(request), "inventory.manage");
    const id = z.string().uuid().parse(new URL(request.url).searchParams.get("id"));
    const { data: path, error } = await client.rpc("erp_draft_photo_remove", { p_id: id });
    if (error) throw error;
    await getAdminClient().storage.from("workshop-private").remove([path as string]);
    return NextResponse.json({ ok: true }, { headers });
  } catch { return NextResponse.json({ error: "No se pudo quitar la foto." }, { status: 400, headers }); }
}
