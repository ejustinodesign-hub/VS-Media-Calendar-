"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { FileText, FilePen, Loader2, Check } from "lucide-react"

const btn =
  "flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold border transition-colors disabled:opacity-50"
const neutral = "border-slate-200 text-slate-600 bg-white hover:border-[#0f3460] hover:text-[#0f3460]"

type Mode = "issue" | "draft"

// Emitir no Moloni a fatura de uma ou várias cobranças do mesmo consultor
// (uma única fatura, uma linha por cobrança), ou criá-la como rascunho para
// rever lá antes de emitir.
export function ChargeInvoiceButtons({ chargeIds }: { chargeIds: string[] }) {
  const [loading, setLoading] = useState<Mode | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const router = useRouter()
  const many = chargeIds.length > 1

  async function create(mode: Mode) {
    if (loading) return
    setLoading(mode)
    setError(null)
    try {
      const res = await fetch("/api/admin/charges/moloni", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chargeIds, draft: mode === "draft" }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error || `Erro ${res.status}`)
        return
      }
      router.refresh()
    } catch {
      setError("Erro de ligação. Tente novamente.")
    } finally {
      setLoading(null)
      setConfirming(false)
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
        <button
          onClick={() => create("draft")}
          disabled={!!loading}
          title={many
            ? `Cria uma única fatura em rascunho no Moloni com as ${chargeIds.length} cobranças, para rever antes de emitir`
            : "Cria a fatura como rascunho no Moloni, para rever antes de emitir"}
          className={`${btn} ${neutral}`}
        >
          {loading === "draft" ? <Loader2 className="w-3 h-3 animate-spin" /> : <FilePen className="w-3 h-3" />}
          {many ? `Rascunho (${chargeIds.length})` : "Rascunho"}
        </button>
        {confirming ? (
          <>
            <button
              onClick={() => create("issue")}
              disabled={!!loading}
              className={`${btn} border-[#0f3460] text-white bg-[#0f3460] hover:bg-[#1a4a7a]`}
            >
              {loading === "issue" && <Loader2 className="w-3 h-3 animate-spin" />}
              Confirmar emissão
            </button>
            <button
              onClick={() => setConfirming(false)}
              disabled={!!loading}
              className={`${btn} border-slate-200 text-slate-500 bg-white hover:bg-slate-50`}
            >
              Cancelar
            </button>
          </>
        ) : (
          <button
            onClick={() => setConfirming(true)}
            disabled={!!loading}
            title={many
              ? `Emite já uma única fatura no Moloni com as ${chargeIds.length} cobranças`
              : "Emite já a fatura no Moloni"}
            className={`${btn} ${neutral}`}
          >
            <FileText className="w-3 h-3" />
            {many ? `Emitir fatura (${chargeIds.length})` : "Emitir fatura"}
          </button>
        )}
      </div>
      {error && <p className="text-[11px] text-red-500 max-w-[280px] text-right">{error}</p>}
    </div>
  )
}

// Marcar uma ou várias cobranças como pagas à mão (ex.: transferência).
export function MarkChargesPaidButton({ chargeIds }: { chargeIds: string[] }) {
  const [loading, setLoading] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const router = useRouter()
  const many = chargeIds.length > 1

  async function markPaid() {
    if (loading) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetch("/api/admin/charges/mark-paid", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chargeIds }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error || `Erro ${res.status}`)
        return
      }
      router.refresh()
    } catch {
      setError("Erro de ligação. Tente novamente.")
    } finally {
      setLoading(false)
      setConfirming(false)
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      {confirming ? (
        <div className="flex items-center gap-1.5">
          <button
            onClick={markPaid}
            disabled={loading}
            className={`${btn} border-emerald-600 text-white bg-emerald-600 hover:bg-emerald-700`}
          >
            {loading && <Loader2 className="w-3 h-3 animate-spin" />}
            {many ? `Confirmar ${chargeIds.length} pagas` : "Confirmar pago"}
          </button>
          <button
            onClick={() => setConfirming(false)}
            disabled={loading}
            className={`${btn} border-slate-200 text-slate-500 bg-white hover:bg-slate-50`}
          >
            Cancelar
          </button>
        </div>
      ) : (
        <button
          onClick={() => setConfirming(true)}
          title="Para pagamentos recebidos fora da plataforma (ex.: transferência). Desbloqueia o download dos ficheiros."
          className={`${btn} border-emerald-200 text-emerald-700 bg-emerald-50 hover:bg-emerald-100`}
        >
          <Check className="w-3 h-3" />
          {many ? `Marcar ${chargeIds.length} pagas` : "Marcar pago"}
        </button>
      )}
      {error && <p className="text-[11px] text-red-500 max-w-[280px] text-right">{error}</p>}
    </div>
  )
}
