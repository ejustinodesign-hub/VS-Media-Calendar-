import { NextResponse } from "next/server"
import { auth } from "@/auth"
import { prisma } from "@/lib/prisma"
import { createMoloniInvoice } from "@/lib/moloni"

// POST: o admin emite no Moloni a fatura de uma cobrança vídeo a vídeo, sem
// esperar pelo pagamento por Stripe (ex.: pagamento por transferência, ou a
// emissão automática falhou). { draft: true } cria-a como rascunho, para ser
// revista e emitida no Moloni.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth()
  if ((session?.user as { role?: string } | undefined)?.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params
  const body = await req.json().catch(() => ({}))
  const draft = body?.draft === true

  const charge = await prisma.charge.findUnique({
    where: { id },
    include: {
      consultant: {
        select: { name: true, email: true, billingNif: true, billingName: true, billingAddress: true },
      },
    },
  })
  if (!charge) {
    return NextResponse.json({ error: "Cobrança não encontrada" }, { status: 404 })
  }
  if (charge.moloniDocumentId) {
    return NextResponse.json({
      error: "Esta cobrança já tem documento Moloni.",
      moloniDocumentId: charge.moloniDocumentId,
    }, { status: 409 })
  }
  if (charge.netAmount <= 0) {
    return NextResponse.json({ error: "Cobrança sem valor para faturar." }, { status: 422 })
  }

  try {
    const moloniDocumentId = await createMoloniInvoice({
      consultant: charge.consultant,
      month: charge.createdAt.toISOString().slice(0, 7),
      dueDate: charge.paidAt ?? new Date(),
      lines: [{ description: charge.description, qty: 1, unitPrice: charge.netAmount }],
      draft,
    })

    // Só grava se entretanto não tiver sido criada outra (ex.: o consultor
    // pagou no mesmo instante e o Stripe emitiu a fatura)
    const saved = await prisma.charge.updateMany({
      where: { id, moloniDocumentId: null },
      data: { moloniDocumentId, moloniDraft: draft },
    })
    if (saved.count === 0) {
      return NextResponse.json({
        error: `Foi criado o documento #${moloniDocumentId} no Moloni, mas a cobrança já tinha outra fatura. Anule este documento no Moloni.`,
      }, { status: 409 })
    }

    return NextResponse.json({ ok: true, moloniDocumentId, draft })
  } catch (e) {
    console.error("[charge-moloni]", e)
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
