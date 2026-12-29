"use client";

// FASE 2 · plan de configuración (individual o por lote): objetivos, equipos compatibles, necesidades por equipo,
// faltantes consolidados, reservas, solicitudes de compra, capital y versiones. La decisión es del propietario.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { callAdminAction } from "@/lib/callAdminAction";
import { getPlan, locateComponents, locateUnits, planCommand } from "@/app/admin/fase2/actions";
import { finishRead } from "@/app/admin/estetica/actions";
import { getErpProfile } from "@/supabase/auth";
import { cop, groupName, stageLabels, type Group, type PlanSummary, type Target } from "@/lib/fase2/types";

const field = "rounded-lg border border-border bg-white px-3 py-2 text-sm";
const btn = "rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-medium hover:bg-surface disabled:opacity-50";
const primary = "rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
const card = "rounded-xl border border-border bg-white p-4 shadow-sm";
const requestStatus: Record<string, string> = { draft: "Borrador", pending_approval: "Pendiente de aprobación", approved: "Aprobada", in_progress: "Compra en proceso", partial: "Recibida parcialmente", received: "Recibida completamente", cancelled: "Cancelada" };
const capitalKinds: Record<string, string> = { budget: "Presupuesto de compra", financing_request: "Solicitud de financiación", capital_contribution: "Aporte real de capital", own_cash: "Uso de caja existente", purchase_made: "Compra efectivamente realizada", payment_made: "Pago efectivamente realizado" };

export default function PlanPage() {
  const { id } = useParams<{ id: string }>();
  const [s, setS] = useState<PlanSummary | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const load = useCallback(async () => { const r = await callAdminAction(getPlan, { planId: id }); if (r.ok) setS(r.data); else setMsg({ tone: "error", text: r.message }); }, [id]);
  useEffect(() => { void load(); void getErpProfile().then(p => setIsAdmin(p?.role === "admin")).catch(() => undefined); }, [load]);
  const run = async (action: string, payload: Record<string, unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    const r = await callAdminAction(planCommand, { action, payload, key: crypto.randomUUID() });
    setBusy(false); setMsg({ tone: r.ok ? "ok" : "error", text: r.ok ? ok : r.message }); if (r.ok) await load();
    return r.ok ? r.data : null;
  };
  if (!s) return <p className="text-sm text-muted">{msg?.text ?? "Cargando plan…"}</p>;
  const planId = s.plan.id, closed = ["cancelled", "completed"].includes(s.plan.status), fin = s.capital != null;

  // Reserva automática: para cada equipo que necesita el grupo y no tiene reserva, toma una pieza funcional suelta y libre.
  const autoReserve = async (g: Group) => {
    const [kind, tech, , gb] = g.groupKey.split("|");
    const r = await callAdminAction(locateComponents, { filters: { kind, gb, ...(tech !== "?" && kind !== "battery" ? { tech } : {}), condition: "functional", loose: true }, offset: 0 });
    if (!r.ok) return setMsg({ tone: "error", text: r.message });
    const free = r.data.items.filter(c => !c.reservation);
    // Cada equipo aparece tantas veces como piezas de este grupo le faltan por reservar.
    const waiting = s.units.filter(u => u.status === "planned").flatMap(u => {
      const missing = u.needs.filter(n => n.groupKey === g.groupKey).length - u.reserved.filter(x => x.groupKey === g.groupKey).length;
      return Array.from({ length: Math.max(missing, 0) }, () => u);
    });
    let done = 0;
    for (const u of waiting) {
      const c = free.shift(); if (!c) break;
      const res = await callAdminAction(planCommand, { action: "reserve", payload: { planId, unitId: u.unitId, componentId: c.id, groupKey: g.groupKey }, key: crypto.randomUUID() });
      if (res.ok) done++;
    }
    setMsg({ tone: "ok", text: `${done} pieza(s) reservada(s).${done < waiting.length ? ` Faltan ${waiting.length - done}: van a la solicitud de compra.` : ""}` }); await load();
  };

  return <div className="space-y-4">
    <header className="flex flex-wrap items-end justify-between gap-2">
      <div><Link href="/admin/taller?paso=2&vista=planes" className="text-sm underline">← Taller · Planificación y compras</Link><h1 className="text-2xl font-bold">{s.plan.name}</h1>
        <p className="text-sm text-muted">{s.plan.status === "draft" ? "Borrador" : s.plan.status === "approved" ? "Aprobado" : s.plan.status} · versión {s.plan.version}{s.plan.notes ? ` · ${s.plan.notes}` : ""}</p></div>
      {!closed && <div className="flex gap-2">
        {s.plan.status === "draft" && <button className={primary} disabled={busy} onClick={() => void run("plan_approve", { planId }, "Plan aprobado. Ya puede reservar e instalar.")}>Aprobar plan</button>}
        <button className={btn} disabled={busy} onClick={() => { const reason = window.prompt("¿Por qué se cancela? Se liberan todas las reservas."); if (reason) void run("plan_cancel", { planId, reason }, "Plan cancelado y reservas liberadas."); }}>Cancelar plan</button></div>}
    </header>
    {s.infeasible.length > 0 && <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900"><strong>Objetivos técnicamente imposibles (el plan no se puede aprobar así):</strong>
      <ul className="mt-1 list-disc pl-5">{s.infeasible.map(u => <li key={u.code}>{u.code}: {u.blocked.map(b => b.detail).join("; ")}</li>)}</ul>
      <p className="mt-1">Cambie el objetivo de esos equipos, quítelos del plan o corrija su ficha técnica en el Taller.</p></div>}
    {s.compatibilityPending && <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">Hay faltantes con compatibilidad sin verificar (ranuras o conexiones desconocidas). Verifique la ficha técnica de esos equipos antes de aprobar la compra definitiva.</p>}
    {msg && <p role={msg.tone === "error" ? "alert" : "status"} className={`rounded-lg px-3 py-2 text-sm ${msg.tone === "error" ? "bg-red-50 text-red-800" : "bg-emerald-50 text-emerald-800"}`}>{msg.text}</p>}

    <section className={card}><h2 className="font-semibold">Configuraciones objetivo</h2>
      <p className="text-sm text-muted">El objetivo no cambia el equipo: solo se actualiza la configuración cuando las piezas se instalan de verdad.</p>
      <ul className="mt-2 space-y-2">{s.targets.map(t => <li key={t.id} className="rounded-lg border border-border p-2 text-sm">
        <div className="flex flex-wrap items-center gap-2"><strong>{t.name}</strong><span>{t.ram_total_gb ? `RAM ${t.ram_total_gb} GB` : "RAM sin objetivo"} · {t.storage_gb ? `${t.storage_type ?? ""} ${t.storage_interface ?? ""} ${t.storage_gb} GB` : "disco sin objetivo"}{t.battery_required ? " · batería requerida" : ""}</span>
          <span className="text-muted">{t.assigned}{t.quantity ? `/${t.quantity}` : ""} asignados · {t.completed} completados</span>
          {t.productTitle && <span className="rounded bg-surface px-2 py-0.5 text-xs">Producto: {t.productTitle} · {t.productStock} listos para vender</span>}
          {t.quantity != null && <span className="text-xs">{t.quantity - t.assigned > 0 ? `Faltan ${t.quantity - t.assigned} equipos por asignar` : t.assigned > t.quantity ? `Excedente de ${t.assigned - t.quantity}` : "Cantidad cubierta"}</span>}</div>
        {!closed && <details className="mt-1"><summary className="cursor-pointer text-xs">Modificar (recalcula y libera reservas que sobran)</summary><TargetForm target={t} busy={busy} onSave={p => run("plan_target", { planId, targetId: t.id, ...p }, "Objetivo actualizado y necesidades recalculadas.")} /></details>}
      </li>)}</ul>
      {!closed && <details className="mt-3" open={s.targets.length === 0}><summary className="cursor-pointer text-sm font-medium">Agregar configuración objetivo</summary><TargetForm busy={busy} onSave={p => run("plan_target", { planId, ...p }, "Configuración agregada.")} /></details>}
    </section>

    {s.plan.lot_id && s.lotUnitsWithoutPlan.length > 0 && !closed && <section className={card}><h2 className="font-semibold">Equipos del lote sin configuración ({s.lotUnitsWithoutPlan.length})</h2>
      <ul className="mt-2 grid gap-1 sm:grid-cols-2">{s.lotUnitsWithoutPlan.map(u => <li key={u.unitId} className="text-sm"><label className="flex items-center gap-2">
        <input type="checkbox" checked={selected.includes(u.unitId)} onChange={e => setSelected(e.target.checked ? [...selected, u.unitId] : selected.filter(x => x !== u.unitId))} />
        <span className="font-medium">{u.code}</span><span className="text-muted">{String(u.profile.brand ?? "")} {String(u.profile.model ?? "")} · RAM {String(u.profile.ramGb)} GB {String(u.profile.ramTech ?? "?")} · {stageLabels[u.stage]}</span></label></li>)}</ul>
      <AssignBar targets={s.targets} busy={busy} disabled={selected.length === 0} onAssign={targetId => run("plan_assign", { planId, targetId, unitIds: selected }, `${selected.length} equipo(s) asignado(s).`).then(() => setSelected([]))} />
    </section>}
    {!s.plan.lot_id && !closed && <section className={card}><h2 className="font-semibold">Agregar equipo por código</h2>
      <form className="mt-2 flex flex-wrap gap-2" onSubmit={async e => { e.preventDefault(); const fd = new FormData(e.currentTarget); const code = String(fd.get("code")).trim().toUpperCase();
        const r = await callAdminAction(locateUnits, { filters: { q: code }, offset: 0 });
        const u = r.ok ? r.data.items.find(x => x.code === code || x.code.endsWith(code)) : undefined; if (!u) return setMsg({ tone: "error", text: "No encontré ese equipo." });
        void run("plan_assign", { planId, targetId: fd.get("target"), unitIds: [u.id] }, `${u.code} agregado al plan.`); }}>
        <input name="code" required placeholder="STU-000123" className={field} /><select name="target" required aria-label="Configuración" className={field}>{s.targets.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select><button className={btn} disabled={busy || !s.targets.length}>Agregar</button>
      </form></section>}

    <section className={card}><h2 className="font-semibold">Equipos del plan ({s.units.length})</h2>
      <div className="overflow-x-auto"><table className="mt-2 w-full min-w-[60rem] text-left text-sm"><thead><tr className="text-xs text-muted"><th className="py-1">Equipo</th><th>Objetivo</th><th>Actual</th><th>Se conserva</th><th>Se retira</th><th>Necesita</th><th>Reservado</th><th>Etapa</th><th /></tr></thead>
        <tbody>{s.units.map(u => <tr key={u.planUnitId} className="border-t border-border align-top">
          <td className="py-2"><Link className="font-medium underline" href={`/admin/taller?unit=${u.unitId}`}>{u.code}</Link><div className="text-xs text-muted">{String(u.profile.brand ?? "")} {String(u.profile.model ?? "")}</div></td>
          <td>{u.status === "planned" && !closed ? <select aria-label={`Objetivo de ${u.code}`} className="rounded border border-border px-1 py-0.5 text-xs" value={u.targetId} onChange={e => void run("plan_assign", { planId, targetId: e.target.value, unitIds: [u.unitId] }, "Objetivo cambiado.")}>{s.targets.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select> : u.target}</td>
          <td className="text-xs">RAM {String(u.profile.ramGb)} GB {String(u.profile.ramTech ?? "")}{Number(u.profile.ramSolderedGb) > 0 ? ` (${String(u.profile.ramSolderedGb)} soldada)` : ""}<br />{(u.profile.storage as { gb: number; type: string; interface: string }[] ?? []).map(x => `${x.type ?? ""} ${x.interface ?? ""} ${x.gb} GB`).join(" + ") || "Sin disco"}</td>
          <td className="text-xs">{u.keep.map(k => `${k.code} (${k.gb} GB)`).join(", ") || "—"}</td><td className="text-xs">{u.remove.map(k => `${k.code} (${k.gb} GB)`).join(", ") || "—"}</td>
          <td className="text-xs">{u.needs.map(n => <div key={n.groupKey}>{groupName(n.groupKey)}{n.compatibilityPending ? " · verificar compatibilidad" : ""}</div>)}{u.needs.length === 0 && u.blocked.length === 0 && "Nada"}{u.blocked.map(b => <div key={b.code} className="font-medium text-red-700">✕ {b.detail}</div>)}{!u.hardware && <div className="text-amber-800">Ficha técnica sin registrar</div>}</td>
          <td className="text-xs">{u.reserved.map(r => <div key={r.id}>{r.code} <button className="underline" disabled={busy} onClick={() => { const reason = window.prompt("Motivo para liberar la reserva"); if (reason) void run("reserve_release", { reservationId: r.id, reason }, "Reserva liberada."); }}>liberar</button></div>)}</td>
          <td className="text-xs">{u.status === "completed" ? "Configuración final terminada" : stageLabels[u.stage]}</td>
          <td>{u.status === "planned" && !closed && <button className="text-xs underline" disabled={busy} onClick={() => void run("plan_release_unit", { planId, unitId: u.unitId, reason: "Retirado del plan" }, "Equipo retirado del plan.")}>quitar</button>}</td>
        </tr>)}</tbody></table></div>
      <p className="mt-2 text-xs text-muted">Para instalar: abra el equipo en el Taller («Reparación» o «Componentes») y escanee la pieza reservada; la reserva se consume sola. Después haga la verificación final y cierre la FASE 2.</p>
    </section>

    <section className={card}><h2 className="font-semibold">Necesidades de componentes del plan</h2>
      {s.capitalIncomplete && <p role="alert" className="mt-1 rounded bg-amber-50 px-2 py-1 text-sm text-amber-900">El capital está incompleto: hay faltantes sin precio («pendiente de cotizar»).</p>}
      <div className="overflow-x-auto"><table className="mt-2 w-full min-w-[62rem] text-left text-sm"><thead><tr className="text-xs text-muted"><th className="py-1">Componente</th><th>Requeridas</th><th>Reservadas</th><th>Disponibles sin reservar</th><th>Compras pendientes</th><th>Faltan hoy</th><th>Faltan tras compras</th>{fin && <><th>Costo unitario</th><th>Capital</th></>}<th /></tr></thead>
        <tbody>{s.groups.map(g => <tr key={g.groupKey} className="border-t border-border">
          <td className="py-2">{groupName(g.groupKey)}{g.compatibilityPending && <div className="text-xs text-amber-800">Compatibilidad por verificar</div>}</td>
          <td>{g.required}</td><td>{g.reserved}</td><td>{g.available}</td><td>{g.pendingPurchase}</td><td className={g.shortageNow ? "font-semibold text-red-700" : ""}>{g.shortageNow}</td><td>{g.shortageProjected}</td>
          {fin && <><td><PriceCell g={g} disabled={busy || closed} onSave={(unitCost, source) => run("plan_price", { planId, groupKey: g.groupKey, unitCost, source }, "Precio de referencia guardado.")} /></td><td>{g.capital == null ? (g.shortageNow ? "pendiente de cotizar" : "—") : cop(g.capital)}</td></>}
          <td>{!closed && g.available > 0 && g.reserved < g.required && <button className={btn} disabled={busy} onClick={() => void autoReserve(g)}>Reservar disponibles</button>}</td>
        </tr>)}</tbody></table></div>
      {fin && <p className="mt-2 text-sm">Capital adicional estimado: <strong>{s.capitalIncomplete ? (Number(s.capitalRequired) > 0 ? `${cop(s.capitalRequired)} + faltantes pendientes de cotizar` : "pendiente de cotizar") : cop(s.capitalRequired)}</strong>. Las piezas que ya están en inventario no son dinero nuevo.</p>}
      {!closed && s.groups.some(g => g.shortageNow > 0) && <button className={`${primary} mt-2`} disabled={busy} onClick={() => void run("request_create", { planId, lines: s.groups.filter(g => g.shortageNow > 0).map(g => ({ groupKey: g.groupKey, quantity: g.shortageNow, unitCost: g.unitCost ?? undefined, costSource: g.costSource })) }, "Solicitud de compra creada en borrador. No es una compra real todavía.")}>Crear solicitud de compra con los faltantes</button>}
    </section>

    <section className={card}><h2 className="font-semibold">Solicitudes de compra</h2>
      <ul className="mt-2 space-y-2">{s.requests.map(q => <li key={q.id} className="rounded-lg border border-border p-2 text-sm">
        <div className="flex flex-wrap items-center gap-2"><strong>{q.number}</strong><span className="rounded bg-surface px-2 py-0.5 text-xs">{requestStatus[q.status] ?? q.status}</span>{fin && <span>Presupuesto {q.incomplete ? (Number(q.budget) > 0 ? `${cop(q.budget)} + por cotizar` : "pendiente de cotizar") : cop(q.budget)}</span>}
          {q.status === "draft" && <button className={btn} disabled={busy} onClick={() => void run("request_submit", { requestId: q.id }, "Enviada a aprobación.")}>Enviar a aprobación</button>}
          {isAdmin && q.status === "pending_approval" && <button className={btn} disabled={busy} onClick={() => void run("request_status", { requestId: q.id, status: "approved" }, "Aprobada. Aprobar no crea inventario ni registra capital.")}>Aprobar</button>}
          {isAdmin && q.status === "pending_approval" && s.compatibilityPending && <button className={btn} disabled={busy} onClick={() => { const reason = window.prompt("La compatibilidad no está verificada. ¿Por qué se aprueba igual?"); if (reason) void run("request_status", { requestId: q.id, status: "approved", acceptUnverified: true, reason }, "Aprobada con compatibilidad sin verificar (queda registrado el motivo)."); }}>Aprobar sin verificar (con motivo)</button>}
          {isAdmin && q.status === "approved" && <button className={btn} disabled={busy} onClick={() => void run("request_status", { requestId: q.id, status: "in_progress" }, "Compra en proceso.")}>Marcar compra en proceso</button>}
          {isAdmin && !["received", "cancelled"].includes(q.status) && <button className={btn} disabled={busy} onClick={() => { const reason = window.prompt("Motivo de la cancelación"); if (reason) void run("request_status", { requestId: q.id, status: "cancelled", reason }, "Solicitud cancelada."); }}>Cancelar</button>}</div>
        <ul className="mt-1 text-xs">{q.lines.map(l => <li key={l.id} className="flex flex-wrap items-center gap-2">{groupName(l.groupKey)} · {l.received}/{l.quantity} recibidas{fin && l.unitCost ? ` · ${cop(l.unitCost)} c/u (${l.source})` : ""}
          {["approved", "in_progress", "partial"].includes(q.status) && l.received < l.quantity && <ReceiveLine disabled={busy} onReceive={async code => {
            const r = await callAdminAction(locateComponents, { filters: { q: code }, offset: 0 }); const c = r.ok ? r.data.items.find(x => x.code === code) : undefined;
            if (!c) return setMsg({ tone: "error", text: "Primero registre la pieza en el Taller (Registrar repuesto suelto) con su etiqueta y costo real; luego vincúlela aquí." });
            await run("request_receive_line", { requestId: q.id, lineId: l.id, componentId: c.id }, `${code} vinculada y reservada para el plan.`); }} />}</li>)}</ul>
      </li>)}</ul>{s.requests.length === 0 && <p className="text-sm text-muted">Sin solicitudes.</p>}
    </section>

    {fin && s.capital && <section className={card}><h2 className="font-semibold">Capital del lote y del plan</h2>
      <dl className="mt-2 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">{([["Capital inicial del lote", s.capital.initial], ["Correctivos invertidos", s.capital.correctives], ["Piezas propias reservadas (no es dinero nuevo)", s.capital.reservedPartsValue],
        ["Capital adicional requerido", s.capitalRequired], ["Presupuesto aprobado", s.capital.approvedBudget], ["Aporte real de capital", s.capital.contributed], ["Caja existente usada", s.capital.ownCash],
        ["Compras realizadas", s.capital.purchasesMade], ["Pagos realizados", s.capital.paymentsMade], ["Financiación solicitada", s.capital.financingRequested],
        ["Capital pendiente", s.capitalRequired == null ? null : Math.max(Number(s.capitalRequired) - Number(s.capital.contributed ?? 0) - Number(s.capital.ownCash ?? 0), 0)],
        ["Costo proyectado del lote terminado", s.capital.initial == null ? null : Number(s.capital.initial) + Number(s.capital.correctives) + Number(s.capital.reservedPartsValue) + Number(s.capitalRequired ?? 0)]] as [string, number | null][]).map(([k, v]) =>
        <div key={k} className="rounded border border-border p-2"><dt className="text-xs text-muted">{k}</dt><dd className="font-semibold">{s.capitalIncomplete && ["Capital adicional requerido", "Capital pendiente", "Costo proyectado del lote terminado"].includes(k)
          ? (Number(v) > 0 ? `${cop(v)} + por cotizar` : "Pendiente de cotizar") : cop(v)}</dd></div>)}</dl>
      <p className="mt-1 text-xs text-muted">Seguimiento operativo: no crea asientos contables. El costo proyectado es una estimación{s.capitalIncomplete ? " incompleta (faltan cotizaciones)" : ""}; no es un resultado real.</p>
      {isAdmin && <form className="mt-2 flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void run("capital_entry", { lotId: s.plan.lot_id ?? undefined, planId, kind: fd.get("kind"), amount: fd.get("amount"), note: fd.get("note") || undefined }, "Movimiento de capital registrado."); }}>
        <select name="kind" aria-label="Tipo de movimiento de capital" className={field}>{Object.entries(capitalKinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <input name="amount" required inputMode="numeric" pattern="[0-9]+" placeholder="Valor COP" className={field} /><input name="note" placeholder="Nota" className={field} /><button className={btn} disabled={busy}>Registrar</button></form>}
    </section>}

    <details className={card}><summary className="cursor-pointer font-semibold">Historial de versiones del plan ({s.versions.length})</summary>
      <ul className="mt-2 space-y-1 text-xs">{s.versions.map(v => <li key={`${v.version}-${v.at}`}>v{v.version} · {new Date(v.at).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })} · {v.by} · {v.action}{v.reason ? ` · ${v.reason}` : ""}</li>)}</ul></details>
  </div>;
}

function TargetForm({ target, busy, onSave }: { target?: Target; busy: boolean; onSave: (p: Record<string, unknown>) => Promise<unknown> }) {
  const [product, setProduct] = useState<{ id: string; title: string } | null>(target?.product_id ? { id: target.product_id, title: target.productTitle ?? "Producto" } : null);
  const [q, setQ] = useState(""); const [found, setFound] = useState<{ id: string; title: string }[]>([]);
  useEffect(() => { if (q.trim().length < 2) { setFound([]); return; } const t = setTimeout(() => { void callAdminAction(finishRead, { unitId: null, query: q }).then((d: { products?: { id: string; title: string }[] }) => setFound(d.products ?? [])).catch(() => setFound([])); }, 300); return () => clearTimeout(t); }, [q]);
  return <form className="mt-2 grid gap-2 sm:grid-cols-4" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget);
    void onSave({ name: fd.get("name"), ramGb: fd.get("ram") || undefined, storageGb: fd.get("storage") || undefined, storageType: fd.get("stype") || undefined, storageInterface: fd.get("siface") || undefined,
      batteryRequired: fd.get("battery") === "on", otherParts: fd.get("other") || undefined, quantity: fd.get("qty") || undefined, productId: product?.id }); }}>
    <input name="name" required defaultValue={target?.name} placeholder="Nombre (ej.: 8 GB + SSD 256)" className={field} />
    <input name="ram" inputMode="numeric" defaultValue={target?.ram_total_gb ?? ""} placeholder="RAM total GB" className={field} />
    <input name="storage" inputMode="numeric" defaultValue={target?.storage_gb ?? ""} placeholder="Disco GB" className={field} />
    <select name="stype" aria-label="Tipo de disco objetivo" defaultValue={target?.storage_type ?? "SSD"} className={field}><option value="SSD">SSD</option><option value="HDD">HDD</option></select>
    <select name="siface" aria-label="Interfaz objetivo" defaultValue={target?.storage_interface ?? ""} className={field}><option value="">Interfaz: la que admita cada equipo</option><option value="SATA">SATA</option><option value="M2_SATA">M.2 SATA</option><option value="NVMe">NVMe</option></select>
    <input name="qty" inputMode="numeric" defaultValue={target?.quantity ?? ""} placeholder="Cantidad objetivo" className={field} />
    <input name="other" defaultValue={target?.other_parts ?? ""} placeholder="Otros componentes (texto)" className={field} />
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="battery" defaultChecked={target?.battery_required} /> Requiere batería</label>
    <div className="sm:col-span-3"><input value={q} onChange={e => setQ(e.target.value)} placeholder={product ? `Producto: ${product.title} (escriba para cambiar)` : "Producto comercial objetivo (opcional): buscar"} className={`${field} w-full`} aria-label="Buscar producto comercial" />
      {found.length > 0 && <ul className="mt-1 max-h-40 overflow-auto rounded border border-border text-sm">{found.map(p => <li key={p.id}><button type="button" className="w-full px-2 py-1 text-left hover:bg-surface" onClick={() => { setProduct(p); setQ(""); setFound([]); }}>{p.title}</button></li>)}</ul>}
      {product && <button type="button" className="mt-1 text-xs underline" onClick={() => setProduct(null)}>Quitar producto</button>}</div>
    <button className={btn} disabled={busy}>{target ? "Guardar cambios" : "Agregar"}</button>
  </form>;
}

function AssignBar({ targets, busy, disabled, onAssign }: { targets: Target[]; busy: boolean; disabled: boolean; onAssign: (targetId: string) => void }) {
  const [t, setT] = useState(targets[0]?.id ?? "");
  useEffect(() => { if (!t && targets[0]) setT(targets[0].id); }, [targets, t]);
  return <div className="mt-2 flex flex-wrap gap-2"><select aria-label="Configuración para los seleccionados" className={field} value={t} onChange={e => setT(e.target.value)}>{targets.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
    <button className={btn} disabled={busy || disabled || !t} onClick={() => onAssign(t)}>Asignar seleccionados</button></div>;
}

function PriceCell({ g, disabled, onSave }: { g: Group; disabled: boolean; onSave: (unitCost: string, source: string) => Promise<unknown> }) {
  const [v, setV] = useState(g.unitCost == null ? "" : String(g.unitCost));
  const sourceLabel: Record<string, string> = { quote: "cotización", manual: "precio manual", last_purchase: "último costo de compra", average: "costo promedio histórico", pending_quote: "pendiente de cotizar" };
  const day = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString("es-CO") : "");
  return <div className="flex flex-col gap-1 text-xs"><div className="flex gap-1"><input aria-label={`Precio de ${groupName(g.groupKey)}`} inputMode="numeric" value={v} onChange={e => setV(e.target.value.replace(/\D/g, ""))} className="w-24 rounded border border-border px-1 py-0.5" placeholder="COP" />
    <button className="underline" disabled={disabled || !v} onClick={() => void onSave(v, "quote")}>cotización</button><button className="underline" disabled={disabled || !v} onClick={() => void onSave(v, "manual")}>manual</button></div>
    <span className="text-muted">Usado: {sourceLabel[g.costSource] ?? g.costSource}{g.costDate ? ` · ${day(g.costDate)}` : ""}</span>
    {g.lastPurchase && <button className="text-left underline" disabled={disabled} onClick={() => void onSave(String(g.lastPurchase!.cost), "last_purchase")}>Último: {cop(g.lastPurchase.cost)} ({day(g.lastPurchase.date)})</button>}
    {g.average && <button className="text-left underline" disabled={disabled} onClick={() => void onSave(String(g.average!.cost), "average")}>Promedio: {cop(g.average.cost)} de {g.average.count} compra(s) {day(g.average.from)}–{day(g.average.to)}</button>}
    {g.suppliers.length > 0 && <span className="text-muted">Proveedores anteriores: {g.suppliers.join(", ")}</span>}
  </div>;
}

function ReceiveLine({ disabled, onReceive }: { disabled: boolean; onReceive: (code: string) => Promise<void> }) {
  const [code, setCode] = useState("");
  return <span className="flex gap-1"><input aria-label="Código de la pieza recibida" value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="STUM-0001" className="w-28 rounded border border-border px-1 py-0.5" />
    <button className="underline" disabled={disabled || !code} onClick={() => void onReceive(code.trim()).then(() => setCode(""))}>vincular recibida</button></span>;
}
