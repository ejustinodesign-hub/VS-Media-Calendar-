"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { FileText, FilePen, Loader2 } from "lucide-react"

type Mode = "issue" | "draft"

// Emitir a fatura de uma cobrança no Moloni, ou criá-la como rascunho para
// rever lá antes de emitir.
export function ChargeInvoiceButtons({ chargeId }: { chargeId: string }) {
  const [loading, setLoading] = useState<Mode | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const router = useRouter()

  async function create(mode: Mode) {
    if (loading) return
    setLoading(mode)
    setError(null)
    try {
      const res = await fetch(`/api/admin/charges/${chargeId}/moloni`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draft: mode === "draft" }),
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

  const btn =
    "flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold border transition-colors disabled:opacity-50"

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
        <button
          onClick={() => create("draft")}
          disabled={!!loading}
          title="Cria a fatura como rascunho no Moloni, para rever antes de emitir"
          className={`${btn} border-slate-200 text-slate-600 bg-white hover:border-[#0f3460] hover:text-[#0f3460]`}
        >
          {loading === "draft" ? <Loader2 className="w-3 h-3 animate-spin" /> : <FilePen className="w-3 h-3" />}
          Rascunho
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
            title="Emite já a fatura no Moloni"
            className={`${btn} border-slate-200 text-slate-600 bg-white hover:border-[#0f3460] hover:text-[#0f3460]`}
          >
            <FileText className="w-3 h-3" />
            Emitir fatura
          </button>
        )}
      </div>
      {error && <p className="text-[11px] text-red-500 max-w-[260px] text-right">{error}</p>}
    </div>
  )
}
