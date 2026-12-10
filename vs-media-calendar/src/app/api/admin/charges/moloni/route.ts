import { NextResponse } from "next/server"
import { auth } from "@/auth"
import { prisma } from "@/lib/prisma"
import { createMoloniInvoice } from "@/lib/moloni"

// POST { chargeIds, draft? }: o admin emite no Moloni UMA fatura para uma ou
// várias cobranças do mesmo consultor — uma linha por vídeo/intro — sem
// esperar pelo pagamento por Stripe (ex.: pagamento por transferência).
// { draft: true } cria-a como rascunho, para ser revista e emitida no Moloni.
export async function POST(req: Request) {
  const session = await auth()
  if ((session?.user as { role?: string } | undefined)?.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const draft = body?.draft === true
  const ids: string[] = Array.isArray(body?.chargeIds)
    ? [...new Set((body.chargeIds as unknown[]).filter((x): x is string => typeof x === "string" && !!x))]
    : []
  if (ids.length === 0) {
    return NextResponse.json({ error: "Nenhuma cobrança indicada." }, { status: 400 })
  }

  const charges = await prisma.charge.findMany({
    where: { id: { in: ids } },
    include: {
      consultant: {
        select: { name: true, email: true, billingNif: true, billingName: true, billingAddress: true },
      },
    },
    orderBy: { createdAt: "asc" },
  })
  if (charges.length !== ids.length) {
    return NextResponse.json({ error: "Cobrança não encontrada. Atualize a página." }, { status: 404 })
  }
  if (new Set(charges.map((c) => c.consultantId)).size > 1) {
    return NextResponse.json({ error: "Uma fatura só pode juntar cobranças do mesmo consultor." }, { status: 400 })
  }
  if (charges.some((c) => c.moloniDocumentId)) {
    return NextResponse.json({ error: "Pelo menos uma destas cobranças já tem documento Moloni. Atualize a página." }, { status: 409 })
  }
  if (charges.some((c) => c.netAmount <= 0)) {
    return NextResponse.json({ error: "Há uma cobrança sem valor para faturar." }, { status: 422 })
  }

  try {
    const moloniDocumentId = await createMoloniInvoice({
      consultant: charges[0].consultant,
      month: charges[0].createdAt.toISOString().slice(0, 7),
      dueDate: new Date(),
      lines: charges.map((c) => ({ description: c.description, qty: 1, unitPrice: c.netAmount })),
      draft,
    })

    // Só grava nas que entretanto não ganharam outra fatura (ex.: o consultor
    // pagou no mesmo instante e o Stripe emitiu a dele)
    const saved = await prisma.charge.updateMany({
      where: { id: { in: ids }, moloniDocumentId: null },
      data: { moloniDocumentId, moloniDraft: draft },
    })
    if (saved.count !== ids.length) {
      return NextResponse.json({
        error: `Foi criado o documento #${moloniDocumentId} no Moloni, mas ${ids.length - saved.count} cobrança(s) já tinham outra fatura. Verifique esse documento no Moloni.`,
      }, { status: 409 })
    }

    return NextResponse.json({ ok: true, moloniDocumentId, draft, charges: saved.count })
  } catch (e) {
    console.error("[charges-moloni]", e)
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
