import { NextResponse } from "next/server"
import { auth } from "@/auth"
import { prisma } from "@/lib/prisma"

// POST { chargeIds }: o admin marca cobranças como pagas à mão (ex.: o
// consultor pagou por transferência). O download dos ficheiros fica
// desbloqueado. Cobranças já pagas não são alteradas.
export async function POST(req: Request) {
  const session = await auth()
  if ((session?.user as { role?: string } | undefined)?.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const ids: string[] = Array.isArray(body?.chargeIds)
    ? [...new Set((body.chargeIds as unknown[]).filter((x): x is string => typeof x === "string" && !!x))]
    : []
  if (ids.length === 0) {
    return NextResponse.json({ error: "Nenhuma cobrança indicada." }, { status: 400 })
  }

  const result = await prisma.charge.updateMany({
    where: { id: { in: ids }, status: "PENDING" },
    data: { status: "PAID", paidAt: new Date() },
  })

  return NextResponse.json({ ok: true, paid: result.count })
}
