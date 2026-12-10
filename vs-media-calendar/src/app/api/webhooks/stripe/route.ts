import { NextRequest, NextResponse } from "next/server"
import Stripe from "stripe"
import { prisma } from "@/lib/prisma"
import { sendBookingConfirmationEmail, sendVideographerRequestEmail, sendInvoicePaidEmail, sendInvoicePaidConfirmationEmail } from "@/lib/email"
import { SERVICE_LABELS, ADDITIONAL_INTRO_PRICE } from "@/lib/pricing"
import { createMoloniInvoice, moloniPdfAttachments, syncChargeMoloniDraft } from "@/lib/moloni"
import type { ServiceType } from "@prisma/client"
import { introConsultantFilter, introSplitCount } from "@/lib/intros"

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: "2026-03-25.dahlia" })
}

export async function POST(req: NextRequest) {
  const body = await req.text()
  const sig = req.headers.get("stripe-signature")!

  let event: Stripe.Event
  try {
    event = getStripe().webhooks.constructEvent(body, sig, process.env.STRIPE_WEBHOOK_SECRET!)
  } catch (err) {
    console.error("Webhook signature error:", err)
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 })
  }

  if (event.type === "checkout.session.completed") {
    const stripeSession = event.data.object as Stripe.Checkout.Session

    // Cobrança vídeo a vídeo: uma ou várias cobranças liquidadas de uma vez
    const chargeIds = stripeSession.metadata?.chargeIds
    if (chargeIds) {
      const ids = chargeIds.split(",").filter(Boolean)
      await prisma.charge.updateMany({
        where: { id: { in: ids }, status: "PENDING" },
        data: { status: "PAID", paidAt: new Date() },
      })

      const paid = await prisma.charge.findMany({
        where: { id: { in: ids } },
        include: {
          consultant: {
            select: { id: true, name: true, email: true, billingNif: true, billingName: true, billingAddress: true },
          },
        },
      })

      // Cobranças com rascunho criado pelo admin: ver se já foi emitido no
      // Moloni. Um rascunho por emitir não é fatura — não se anexa nem se
      // duplica; o admin emite-o lá. Se foi apagado, cria-se uma fatura nova.
      for (const charge of paid) {
        if (!charge.moloniDocumentId || !charge.moloniDraft) continue
        try {
          const state = await syncChargeMoloniDraft(charge)
          if (state === "issued") charge.moloniDraft = false
          if (state === "missing") {
            charge.moloniDocumentId = null
            charge.moloniDraft = false
          }
        } catch (e) {
          console.error(`[webhook] estado do rascunho da cobrança ${charge.id} não confirmado:`, e)
        }
      }

      // Um documento Moloni por vídeo/intro pago
      const moloniIds = new Map<string, number>()
      for (const charge of paid) {
        if (charge.moloniDocumentId && !charge.moloniDraft) moloniIds.set(charge.id, charge.moloniDocumentId)
      }
      if (process.env.MOLONI_CLIENT_ID) {
        for (const charge of paid) {
          if (charge.moloniDocumentId) continue
          try {
            const moloniDocumentId = await createMoloniInvoice({
              consultant: charge.consultant,
              month: charge.createdAt.toISOString().slice(0, 7),
              dueDate: charge.paidAt ?? new Date(),
              lines: [{ description: charge.description, qty: 1, unitPrice: charge.netAmount }],
            })
            await prisma.charge.update({ where: { id: charge.id }, data: { moloniDocumentId } })
            moloniIds.set(charge.id, moloniDocumentId)
          } catch (e) {
            console.error(`[webhook] Moloni failed for charge ${charge.id}:`, e)
          }
        }
      }

      const consultant = paid[0]?.consultant
      const total = paid.reduce((s, c) => s + c.totalAmount, 0)
      // O que foi pago, para o email (as cobranças vídeo a vídeo não têm mês)
      const paidLabel = paid.length === 1 ? paid[0].description : `${paid.length} vídeos/intros`

      // Faturas em PDF para anexar ao email do consultor
      const paidDate = new Date().toISOString().slice(0, 10)
      const attachments = consultant
        ? await moloniPdfAttachments(
            // Uma fatura pode cobrir várias cobranças — anexar cada uma só uma vez
            [...new Set(paid.filter((c) => moloniIds.has(c.id)).map((c) => moloniIds.get(c.id)!))]
              .map((documentId, i, arr) => ({
                documentId,
                fileName: arr.length > 1 ? `fatura-${paidDate}-${i + 1}.pdf` : `fatura-${paidDate}.pdf`,
              }))
          )
        : []
      if (consultant) {
        try {
          await Promise.all([
            sendInvoicePaidEmail({
              consultantName: consultant.name || consultant.email || "—",
              consultantEmail: consultant.email || "",
              month: paidLabel,
              total,
              invoiceId: paid[0].id,
              adminPath: "/admin/charges",
            }),
            sendInvoicePaidConfirmationEmail({
              consultantName: consultant.name || "—",
              consultantEmail: consultant.email || "",
              month: paidLabel,
              total,
              invoiceId: paid[0].id,
              attachments,
            }),
          ])
        } catch (e) {
          console.error("[webhook] charge paid email failed:", e)
        }
      }

      return NextResponse.json({ ok: true })
    }

    const invoiceId = stripeSession.metadata?.invoiceId
    if (invoiceId) {
      const invoice = await prisma.monthlyInvoice.update({
        where: { id: invoiceId },
        data: { status: "PAID", paidAt: new Date() },
        include: {
          consultant: {
            select: {
              id: true, name: true, email: true,
              billingNif: true, billingName: true, billingAddress: true,
            },
          },
          bookings: {
            where: { paymentType: "FLAT_FEE" },
            include: { services: true },
          },
        },
      })

      // Create Moloni document now that payment is confirmed
      let moloniDocumentId = invoice.moloniDocumentId
      if (process.env.MOLONI_CLIENT_ID && !invoice.moloniDocumentId) {
        try {
          const [year, m] = invoice.month.split("-").map(Number)
          const monthStart = new Date(year, m - 1, 1)
          const monthEnd = new Date(year, m, 0, 23, 59, 59)

          const regularSharedIntros = await prisma.deliverable.findMany({
            where: {
              OR: introConsultantFilter(invoice.consultantId),
              createdAt: { gte: monthStart, lte: monthEnd },
              NOT: { fileUrl: { startsWith: "backfill:intro-junho-2026:" } },
              // Intros já cobradas à parte não pertencem à fatura mensal
              charges: { none: { consultantId: invoice.consultantId } },
            },
            include: { booking: { select: { propertyAddress: true } } },
          })
          const backfillSharedIntros = ["2026-06", "2026-07"].includes(invoice.month)
            ? await prisma.deliverable.findMany({
                where: {
                  fileUrl: { startsWith: "backfill:intro-junho-2026:" },
                  targetConsultantId: invoice.consultantId,
                  mimeType: `backfill-charged:${invoice.month}`,
                },
                include: { booking: { select: { propertyAddress: true } } },
              })
            : []
          const sharedIntros = [...regularSharedIntros, ...backfillSharedIntros]

          const bookingLines = invoice.bookings.flatMap((b) => {
            const items = b.services.map((svc) => ({
              description: `${SERVICE_LABELS[svc.serviceType as ServiceType]} — ${b.propertyAddress}`,
              qty: 1,
              unitPrice: svc.price,
            }))
            if (b.hasTravelFee && b.travelFeeAmount > 0) {
              items.push({
                description: `Taxa de deslocação — ${b.propertyAddress}`,
                qty: 1,
                unitPrice: b.travelFeeAmount,
              })
            }
            if (b.additionalIntros > 0) {
              items.push({
                description: `Intros adicionais (×${b.additionalIntros}) — ${b.propertyAddress}`,
                qty: b.additionalIntros,
                unitPrice: ADDITIONAL_INTRO_PRICE,
              })
            }
            return items
          })

          const sharedIntroLines = sharedIntros.map((d) => {
            // Preço dividido pelos consultores que partilham a intro (igual à fatura)
            const split = introSplitCount(d)
            const net = Math.round((ADDITIONAL_INTRO_PRICE / split) * 100) / 100
            return {
              description:
                (d.description ?? `Intro partilhada — ${d.booking?.propertyAddress ?? d.fileName}`) +
                (split > 1 ? ` (÷${split})` : ""),
              qty: 1,
              unitPrice: net,
            }
          })

          const lines = [...bookingLines, ...sharedIntroLines]
          const dueDate = invoice.dueDate ?? new Date()

          if (lines.length > 0) {
            moloniDocumentId = await createMoloniInvoice({
              consultant: invoice.consultant,
              month: invoice.month,
              dueDate,
              lines,
            })
            await prisma.monthlyInvoice.update({
              where: { id: invoiceId },
              data: { moloniDocumentId },
            })
          }
        } catch (e) {
          console.error("[webhook] Moloni invoice creation failed:", e)
        }
      }

      // Notificar admin e consultor — depois da fatura, para seguir em anexo.
      // Um rascunho ainda não é fatura: não se anexa.
      const attachments = moloniDocumentId && !invoice.moloniDraft
        ? await moloniPdfAttachments([{ documentId: moloniDocumentId, fileName: `fatura-${invoice.month}.pdf` }])
        : []
      try {
        await Promise.all([
          sendInvoicePaidEmail({
            consultantName: invoice.consultant.name || invoice.consultant.email || "—",
            consultantEmail: invoice.consultant.email || "",
            month: invoice.month,
            total: invoice.total,
            invoiceId: invoice.id,
          }),
          sendInvoicePaidConfirmationEmail({
            consultantName: invoice.consultant.name || "—",
            consultantEmail: invoice.consultant.email || "",
            month: invoice.month,
            total: invoice.total,
            invoiceId: invoice.id,
            attachments,
          }),
        ])
      } catch (e) {
        console.error("[webhook] Invoice paid email failed:", e)
      }

      return NextResponse.json({ ok: true })
    }

    const bookingId = stripeSession.metadata?.bookingId
    if (!bookingId) return NextResponse.json({ ok: true })

    // Update booking & payment
    const booking = await prisma.booking.update({
      where: { id: bookingId },
      data: { status: "PENDING_ACCEPTANCE" },
      include: {
        consultant: { select: { name: true, email: true } },
        videographer: { select: { name: true, email: true } },
        services: true,
        payment: true,
      },
    })

    await prisma.payment.update({
      where: { bookingId },
      data: {
        stripeSessionId: stripeSession.id,
        stripePaymentIntentId: stripeSession.payment_intent as string,
        status: "paid",
        paidAt: new Date(),
      },
    })

    // Create notifications
    await prisma.notification.createMany({
      data: [
        {
          userId: booking.consultantId,
          bookingId: booking.id,
          type: "PAYMENT_COMPLETED",
          title: "Pagamento confirmado",
          message: `O pagamento para o serviço de ${booking.scheduledAt.toLocaleDateString("pt-PT")} foi confirmado.`,
          emailSent: false,
        },
        {
          userId: booking.videographerId,
          bookingId: booking.id,
          type: "BOOKING_PENDING",
          title: "Novo pedido de serviço",
          message: `Novo pedido de ${booking.consultant.name} para ${booking.scheduledAt.toLocaleDateString("pt-PT")}.`,
          emailSent: false,
        },
      ],
    })

    const serviceLabels = booking.services.map(
      (s) => SERVICE_LABELS[s.serviceType as keyof typeof SERVICE_LABELS]
    )

    const emailData = {
      bookingId: booking.id,
      consultantName: booking.consultant.name || "",
      consultantEmail: booking.consultant.email || "",
      videographerName: booking.videographer.name || "",
      videographerEmail: booking.videographer.email || "",
      propertyAddress: booking.propertyAddress,
      scheduledAt: new Date(booking.scheduledAt),
      services: serviceLabels,
      totalAmount: booking.payment?.amount,
      status: "PENDING_ACCEPTANCE" as const,
    }

    // Send emails
    try {
      await Promise.all([
        sendBookingConfirmationEmail(emailData),
        sendVideographerRequestEmail(emailData),
      ])
    } catch (e) {
      console.error("Email error:", e)
    }
  }

  return NextResponse.json({ ok: true })
}
