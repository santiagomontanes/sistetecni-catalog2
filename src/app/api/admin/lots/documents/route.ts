import { NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { requireErpPermission } from "@/lib/erpAuth/auth";
import { getAdminClient } from "@/supabase/admin";
import { imageKind } from "@/lib/operations/image";
import { boundedFormData } from "@/lib/operations/upload";

// Soportes opcionales del lote (factura, comprobante, acta de remate…). Bucket privado «lot-documents», solo administrador,
// el archivo lo sube el servidor tras comprobar su tipo real. Ningún documento es obligatorio para registrar o cerrar un lote.
export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };
const token = (r: Request) => r.headers.get("authorization")?.replace(/^Bearer /, "");
const MAX = 10_485_760;
const kindOf = (b: Uint8Array) => (b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d ? "application/pdf" : imageKind(b));
const ext = (m: string) => (m === "application/pdf" ? "pdf" : m === "image/jpeg" ? "jpg" : m.split("/")[1]);

export async function GET(request: Request) {
  try {
    const { client } = await requireErpPermission(token(request), "users.manage");
    const lot = z.string().uuid().parse(new URL(request.url).searchParams.get("lot"));
    const { data, error } = await client.rpc("erp_lot_documents", { p_lot: lot });
    if (error) throw error;
    const store = getAdminClient().storage.from("lot-documents");
    const documents = await Promise.all(((data ?? []) as { id: string; path: string; fileName: string }[]).map(async d => {
      const { data: s, error: e } = await store.createSignedUrl(d.path, 300, { download: d.fileName });
      if (e) throw e; return { ...d, url: s.signedUrl };
    }));
    return NextResponse.json({ documents }, { headers });
  } catch { return NextResponse.json({ error: "No se pudieron cargar los soportes." }, { status: 403, headers }); }
}

export async function POST(request: Request) {
  try {
    const { client } = await requireErpPermission(token(request), "users.manage");
    if (Number(request.headers.get("content-length") ?? 0) > MAX + 200_000) return NextResponse.json({ error: "Máximo 10 MB por archivo." }, { status: 413, headers });
    const form = await boundedFormData(request, MAX + 200_000);
    const lot = z.string().uuid().parse(form.get("lot"));
    const kind = z.enum(["invoice", "receipt", "auction", "other"]).parse(form.get("kind"));
    const notes = z.string().trim().max(500).parse(String(form.get("notes") ?? ""));
    const file = form.get("file");
    if (!(file instanceof File) || file.size > MAX || file.size < 12) return NextResponse.json({ error: "Seleccione un PDF o una imagen (JPEG, PNG, WebP) de hasta 10 MB." }, { status: 400, headers });
    const bytes = new Uint8Array(await file.arrayBuffer()), mime = kindOf(bytes);
    if (!mime) return NextResponse.json({ error: "Formato no permitido: use PDF, JPEG, PNG o WebP." }, { status: 400, headers });
    const path = `lots/${lot}/${randomUUID()}.${ext(mime)}`;
    const store = getAdminClient().storage.from("lot-documents");
    const up = await store.upload(path, bytes, { contentType: mime, upsert: false });
    if (up.error) throw up.error;
    const name = (file.name || `soporte.${ext(mime)}`).replace(/[^\p{L}\p{N} ._()-]/gu, "").slice(0, 200) || `soporte.${ext(mime)}`;
    const saved = await client.rpc("erp_lot_document_add", { p_lot: lot, p_path: path, p_name: name, p_kind: kind, p_mime: mime, p_bytes: file.size, p_notes: notes || null });
    if (saved.error) { await store.remove([path]); throw saved.error; }
    return NextResponse.json({ id: saved.data }, { headers });
  } catch { return NextResponse.json({ error: "No se guardó el soporte. El lote sigue igual; puede reintentar." }, { status: 400, headers }); }
}

export async function DELETE(request: Request) {
  try {
    const { client } = await requireErpPermission(token(request), "users.manage");
    const url = new URL(request.url);
    const id = z.string().uuid().parse(url.searchParams.get("id")); const reason = z.string().trim().min(3).max(500).parse(url.searchParams.get("reason"));
    const { data: path, error } = await client.rpc("erp_lot_document_remove", { p_id: id, p_reason: reason });
    if (error) throw error;
    await getAdminClient().storage.from("lot-documents").remove([path as string]);
    return NextResponse.json({ ok: true }, { headers });
  } catch { return NextResponse.json({ error: "No se pudo quitar el soporte." }, { status: 400, headers }); }
}
