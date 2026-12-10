export const dynamic = "force-dynamic"

import { prisma } from "@/lib/prisma"
import { Header } from "@/components/layout/header"
import { formatPrice } from "@/lib/pricing"
import { CHARGE_OVERDUE_DAYS } from "@/lib/charges"
import { Video, Package, CheckCircle2, AlertCircle, Receipt, Download, FileText, FilePen } from "lucide-react"
import Link from "next/link"
import { OctoberJobsButton } from "./october-jobs-button"
import { ChargeInvoiceButtons, MarkChargesPaidButton } from "./charge-invoice-buttons"
import { syncChargeMoloniDraft } from "@/lib/moloni"
import { OCTOBER_BACKFILL, OCTOBER_BACKFILL_BOOKING_COUNT, OCTOBER_BACKFILL_MARKER } from "@/lib/october-backfill"
import { SendOutstandingRemindersButton } from "../invoices/send-outstanding-reminders-button"

function daysSince(d: Date) {
  return Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000)
}

export default async function AdminChargesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>
}) {
  const { status } = await searchParams
  const filter = status === "paid" ? "PAID" : "PENDING"

  const charges = await prisma.charge.findMany({
    where: { status: filter },
    include: {
      consultant: { select: { name: true, email: true } },
      booking: { select: { id: true, propertyAddress: true } },
      deliverable: { select: { bookingId: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 300,
  })

  // Rascunhos no Moloni: confirmar se entretanto foram emitidos (ou apagados) lá
  // (uma vez por documento — uma fatura pode cobrir várias cobranças)
  const drafts = new Map<number, typeof charges>()
  for (const c of charges) {
    if (c.moloniDocumentId && c.moloniDraft) {
      drafts.set(c.moloniDocumentId, [...(drafts.get(c.moloniDocumentId) ?? []), c])
    }
  }
  await Promise.all(
    [...drafts.entries()].map(async ([documentId, sharing]) => {
      try {
        const state = await syncChargeMoloniDraft(sharing[0])
        for (const c of sharing) {
          if (state === "issued") c.moloniDraft = false
          if (state === "missing") {
            c.moloniDocumentId = null
            c.moloniDraft = false
          }
        }
      } catch (e) {
        console.error(`[admin/charges] estado do rascunho ${documentId} não confirmado:`, e)
      }
    })
  )

  const total = charges.reduce((s, c) => s + c.totalAmount, 0)

  // Trabalhos de outubro feitos fora da plataforma: o botão desaparece
  // quando todos já tiverem marcação e cobrança
  const [octoberBookings, azeitaoCharges] = await Promise.all([
    prisma.booking.count({ where: { notes: { startsWith: OCTOBER_BACKFILL_MARKER } } }),
    prisma.charge.count({ where: { bookingId: OCTOBER_BACKFILL.existing.bookingId, kind: "BOOKING" } }),
  ])
  const octoberPending = octoberBookings < OCTOBER_BACKFILL_BOOKING_COUNT || azeitaoCharges === 0

  // Por consultor: total, e o que ainda está por pagar e por faturar — para
  // passar uma única fatura (ou marcar pago) para todas as cobranças dele
  const byConsultant = new Map<string, {
    id: string; name: string; count: number; total: number
    pendingIds: string[]; uninvoicedIds: string[]
  }>()
  for (const c of charges) {
    const e = byConsultant.get(c.consultantId) ?? {
      id: c.consultantId,
      name: c.consultant.name || c.consultant.email || "—",
      count: 0, total: 0, pendingIds: [], uninvoicedIds: [],
    }
    e.count++
    e.total = Math.round((e.total + c.totalAmount) * 100) / 100
    if (c.status === "PENDING") e.pendingIds.push(c.id)
    if (!c.moloniDocumentId) e.uninvoicedIds.push(c.id)
    byConsultant.set(c.consultantId, e)
  }
  const groups = [...byConsultant.values()].sort((a, b) => b.total - a.total)
  const debtors = filter === "PENDING" ? groups : []
  // Pagas (ex.: marcadas à mão) que ficaram sem fatura, por consultor
  const paidUninvoiced = filter === "PAID" ? groups.filter((g) => g.uninvoicedIds.length > 1) : []

  return (
    <>
      <Header
        title="Cobranças"
        subtitle={`${charges.length} ${filter === "PENDING" ? "por pagar" : "pagas"} · ${formatPrice(total)}`}
      />
      <div className="flex-1 p-6 space-y-6">

        <OctoberJobsButton alreadyAdded={!octoberPending} />

        <div className="flex items-center gap-2">
          {[
            { key: "pending", label: "Por pagar" },
            { key: "paid", label: "Pagas" },
          ].map((t) => (
            <a
              key={t.key}
              href={`/admin/charges?status=${t.key}`}
              className={`px-4 py-2 rounded-xl text-sm font-medium border transition-colors ${
                (t.key === "paid" ? "PAID" : "PENDING") === filter
                  ? "bg-[#0f3460] text-white border-[#0f3460]"
                  : "bg-white text-slate-600 border-slate-200 hover:border-[#0f3460]"
              }`}
            >
              {t.label}
            </a>
          ))}
        </div>

        {filter === "PENDING" && debtors.length > 0 && (
          <div className="bg-white rounded-2xl border border-slate-100 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-500" />
                <h3 className="font-bold text-slate-900 text-sm">Em dívida por consultor</h3>
              </div>
              <div className="flex items-center gap-3 flex-wrap justify-end">
                <SendOutstandingRemindersButton
                  debtorCount={debtors.length}
                  totalDebt={total}
                  endpoint="/api/admin/charges/send-reminders"
                  label="Enviar lembretes por email"
                />
                <p className="text-sm font-bold text-red-600">{formatPrice(total)}</p>
              </div>
            </div>
            <div className="divide-y divide-slate-50">
              {debtors.map((d) => (
                <div key={d.id} className="px-6 py-3 flex items-center gap-3 flex-wrap">
                  <p className="font-semibold text-slate-800 text-sm flex-1 min-w-[160px]">{d.name}</p>
                  {/* Várias cobranças: uma única fatura, ou marcar todas pagas */}
                  {d.uninvoicedIds.length > 1 && <ChargeInvoiceButtons chargeIds={d.uninvoicedIds} />}
                  {d.pendingIds.length > 1 && <MarkChargesPaidButton chargeIds={d.pendingIds} />}
                  <p className="text-xs text-slate-400">{d.count} vídeo(s)</p>
                  <p className="text-sm font-bold text-slate-900 w-24 text-right">{formatPrice(d.total)}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {paidUninvoiced.length > 0 && (
          <div className="bg-white rounded-2xl border border-slate-100 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center gap-2">
              <FileText className="w-4 h-4 text-amber-500" />
              <h3 className="font-bold text-slate-900 text-sm">Pagas sem fatura, por consultor</h3>
            </div>
            <div className="divide-y divide-slate-50">
              {paidUninvoiced.map((g) => (
                <div key={g.id} className="px-6 py-3 flex items-center gap-3 flex-wrap">
                  <p className="font-semibold text-slate-800 text-sm flex-1 min-w-[160px]">{g.name}</p>
                  <ChargeInvoiceButtons chargeIds={g.uninvoicedIds} />
                  <p className="text-xs text-slate-400">{g.uninvoicedIds.length} sem fatura</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {charges.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-100 py-16 text-center text-slate-400">
            <Receipt className="w-10 h-10 mx-auto mb-3 opacity-30" />
            <p>Sem cobranças {filter === "PENDING" ? "por pagar" : "pagas"}.</p>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-100 divide-y divide-slate-50 overflow-hidden">
            {charges.map((c) => {
              const age = daysSince(c.createdAt)
              const stale = filter === "PENDING" && age >= CHARGE_OVERDUE_DAYS
              const bookingId = c.booking?.id ?? c.deliverable?.bookingId
              return (
                <div key={c.id} className="px-5 py-3 flex items-center gap-3 flex-wrap">
                  {c.kind === "INTRO"
                    ? <Package className="w-4 h-4 text-pink-400 flex-shrink-0" />
                    : <Video className="w-4 h-4 text-[#0f3460] flex-shrink-0" />}
                  <div className="flex-1 min-w-[200px]">
                    {bookingId ? (
                      <Link href={`/admin/bookings/${bookingId}`} className="text-sm font-medium text-slate-800 hover:text-[#0f3460] hover:underline">
                        {c.description}
                      </Link>
                    ) : (
                      <p className="text-sm font-medium text-slate-800">{c.description}</p>
                    )}
                    <p className="text-xs text-slate-400 mt-0.5">
                      {c.consultant.name || c.consultant.email}
                      {" · "}
                      {new Date(c.createdAt).toLocaleDateString("pt-PT")}
                      {filter === "PENDING" && ` · há ${age} dia${age === 1 ? "" : "s"}`}
                    </p>
                  </div>
                  {stale && (
                    <span className="px-2 py-0.5 rounded-full bg-red-50 text-red-600 text-[10px] font-semibold border border-red-200">
                      Bloqueia marcações
                    </span>
                  )}
                  {c.status === "PAID" && (
                    <span className="flex items-center gap-1 text-[11px] text-emerald-600 font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Pago
                    </span>
                  )}
                  {/* Fatura Moloni: emitida, em rascunho, ou por emitir */}
                  {c.moloniDocumentId && c.moloniDraft && (
                    <span
                      className="flex items-center gap-1 text-[11px] text-amber-600 font-semibold"
                      title="Reveja e emita o documento no Moloni. O estado atualiza aqui automaticamente."
                    >
                      <FilePen className="w-3.5 h-3.5" />
                      Rascunho #{c.moloniDocumentId}
                    </span>
                  )}
                  {c.moloniDocumentId && !c.moloniDraft && (
                    <span className="flex items-center gap-1 text-[11px] text-slate-500 font-semibold">
                      <FileText className="w-3.5 h-3.5" />
                      Fatura #{c.moloniDocumentId}
                    </span>
                  )}
                  {!c.moloniDocumentId && <ChargeInvoiceButtons chargeIds={[c.id]} />}
                  {c.status === "PENDING" && <MarkChargesPaidButton chargeIds={[c.id]} />}
                  {c.moloniDocumentId && !c.moloniDraft && (
                    <a
                      href={`/api/charges/${c.id}/pdf`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1 px-2 py-1 border border-slate-200 text-slate-600 text-[11px] font-semibold rounded-lg hover:border-[#0f3460] hover:text-[#0f3460] transition-colors"
                    >
                      <Download className="w-3 h-3" />
                      PDF
                    </a>
                  )}
                  <div className="text-right w-24">
                    <p className="text-sm font-bold text-slate-900">{formatPrice(c.totalAmount)}</p>
                    <p className="text-[11px] text-slate-400">{formatPrice(c.netAmount)} s/ IVA</p>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </>
  )
}
