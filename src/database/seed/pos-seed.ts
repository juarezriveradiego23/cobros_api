import type { Prisma } from '../../generated/prisma/client.js';

type Tx = Prisma.TransactionClient;

/** Formas de pago de toda organización (design §2.4), en el orden del POS. */
export const PAYMENT_METHODS = [
  { code: 'cash', name: 'Efectivo', sortOrder: 1 },
  { code: 'card', name: 'Tarjeta', sortOrder: 2 },
  { code: 'transfer', name: 'Transferencia', sortOrder: 3 },
] as const;

/** Datos del ticket de ejemplo de una organización y de su sucursal `matriz`. */
export interface SamplePos {
  tradeName: string;
  ticketFooter: string;
  address: string;
  phone: string;
}

/** Ticket de ejemplo de `demo` (design §15.3). */
export const DEMO_POS: SamplePos = {
  tradeName: 'Abarrotes Demo',
  ticketFooter:
    '¡Gracias por su compra!\nConserve este ticket para cualquier aclaración.',
  address: 'Av. Juárez 100, Centro, Ciudad de México',
  phone: '55 1234 5678',
};

/** Ticket de ejemplo de `demo-b` (design §15.3). */
export const DEMO_B_POS: SamplePos = {
  tradeName: 'Ferretería Demo B',
  ticketFooter: 'Gracias por su preferencia.',
  address: 'Calle Morelos 25, Puebla, Pue.',
  phone: '222 123 4567',
};

export interface PosSeedSummary {
  created: string[];
  existing: string[];
  updated: string[];
}

export const SAMPLE_CASH_REGISTER = { code: 'caja-1', name: 'Caja 1' };
const BRANCH_CODE = 'matriz';

/**
 * Formas de pago de la organización (`createMany` con `skipDuplicates`): no
 * toca las que existen, aunque estén desactivadas. Devuelve cuántas creó.
 */
export async function seedPaymentMethods(
  tx: Tx,
  organizationId: string,
): Promise<number> {
  const result = await tx.paymentMethod.createMany({
    data: PAYMENT_METHODS.map((method) => ({ organizationId, ...method })),
    skipDuplicates: true,
  });
  return result.count;
}

/**
 * Ejemplo del POS (design §15.3): enciende `allow_negative_stock`, crea la
 * caja `caja-1` en `matriz` con su almacén predeterminado si no hay una caja
 * con ese código, y llena los datos del ticket que siguen vacíos y que nadie
 * editó (`ticket_updated_at IS NULL`). Cada paso filtra por el estado previo:
 * la segunda corrida no escribe nada ni mueve `updated_at`.
 */
export async function seedPosSample(
  tx: Tx,
  organizationId: string,
  sample: SamplePos,
): Promise<PosSeedSummary> {
  const summary: PosSeedSummary = { created: [], existing: [], updated: [] };

  // 1. Existencias negativas permitidas.
  const negative = await tx.organization.updateMany({
    where: { id: organizationId, allowNegativeStock: false },
    data: { allowNegativeStock: true },
  });
  (negative.count > 0 ? summary.updated : summary.existing).push(
    'existencias negativas permitidas',
  );

  // 2. Caja de ejemplo.
  const branch = await tx.branch.findUnique({
    where: { organizationId_code: { organizationId, code: BRANCH_CODE } },
    select: { id: true },
  });
  const register = await tx.cashRegister.findUnique({
    where: {
      organizationId_code: {
        organizationId,
        code: SAMPLE_CASH_REGISTER.code,
      },
    },
    select: { id: true },
  });
  const label = `caja ${SAMPLE_CASH_REGISTER.code}`;
  if (register) {
    summary.existing.push(label);
  } else if (branch) {
    const warehouse = await tx.warehouse.findFirst({
      where: {
        organizationId,
        branchId: branch.id,
        isDefault: true,
        isActive: true,
      },
      select: { id: true },
    });
    if (warehouse) {
      await tx.cashRegister.create({
        data: {
          organizationId,
          ...SAMPLE_CASH_REGISTER,
          branchId: branch.id,
          warehouseId: warehouse.id,
        },
      });
      summary.created.push(label);
    }
  }

  // 3. Datos del ticket: solo campos NULL que nadie editó.
  let ticketChanges = 0;
  const organizationFields = {
    tradeName: sample.tradeName,
    ticketFooter: sample.ticketFooter,
  } as const;
  for (const [field, value] of Object.entries(organizationFields)) {
    const result = await tx.organization.updateMany({
      where: { id: organizationId, ticketUpdatedAt: null, [field]: null },
      data: { [field]: value },
    });
    ticketChanges += result.count;
  }
  if (branch) {
    const branchFields = {
      address: sample.address,
      phone: sample.phone,
    } as const;
    for (const [field, value] of Object.entries(branchFields)) {
      const result = await tx.branch.updateMany({
        where: { id: branch.id, ticketUpdatedAt: null, [field]: null },
        data: { [field]: value },
      });
      ticketChanges += result.count;
    }
  }
  (ticketChanges > 0 ? summary.updated : summary.existing).push(
    'datos del ticket',
  );

  return summary;
}
