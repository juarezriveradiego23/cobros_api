import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import {
  CommerceTx,
  commerceAuditEntry,
  type RequestContext,
  type Tx,
} from './commerce-tx.js';
import {
  ticketTextProblem,
  type TicketTextField,
} from './domain/ticket-text.js';
import type {
  BranchTicketSettingsDto,
  TicketSettingsDto,
} from './dto/ticket-settings.dto.js';
import { branchNotFound, validationFailed } from './sales-errors.js';
import type { TicketSettings } from './sales.types.js';

type Client = Pick<Tx, 'organization' | 'branch'>;

/** Valida cada campo presente con los límites de §2.2 (400 `validation_failed`). */
function checkFields(fields: Partial<Record<TicketTextField, string | null>>) {
  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined) {
      continue;
    }
    const problem = ticketTextProblem(field as TicketTextField, value);
    if (problem) {
      throw validationFailed(problem);
    }
  }
}

/** El valor nuevo: ausente → el actual; `null` o vacío → `null`. */
const next = (value: string | null | undefined, current: string | null) =>
  value === undefined ? current : value;

/**
 * Datos del ticket (design §15.2): nombre comercial y pie de la
 * organización; dirección y teléfono por sucursal. El detalle de venta y el
 * corte leen siempre los datos vigentes (S-16).
 */
@Injectable()
export class TicketSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commerceTx: CommerceTx,
    private readonly audit: AuditService,
  ) {}

  get(actor: AuthUser): Promise<TicketSettings> {
    return this.read(this.prisma, actor.organizationId);
  }

  update(
    actor: AuthUser,
    dto: TicketSettingsDto,
    context: RequestContext,
  ): Promise<TicketSettings> {
    checkFields({ tradeName: dto.tradeName, footer: dto.footer });
    const organizationId = actor.organizationId;
    return this.commerceTx.write(async (tx) => {
      // FOR NO KEY UPDATE: no choca con el FOR KEY SHARE de las FK.
      const [current] = await tx.$queryRaw<
        { trade_name: string | null; ticket_footer: string | null }[]
      >`
        SELECT trade_name, ticket_footer FROM organizations
        WHERE id = ${organizationId}::uuid FOR NO KEY UPDATE`;
      const before = {
        tradeName: current.trade_name,
        footer: current.ticket_footer,
      };
      const after = {
        tradeName: next(dto.tradeName, before.tradeName),
        footer: next(dto.footer, before.footer),
      };
      if (
        after.tradeName !== before.tradeName ||
        after.footer !== before.footer
      ) {
        await tx.organization.update({
          where: { id: organizationId },
          data: {
            tradeName: after.tradeName,
            ticketFooter: after.footer,
            ticketUpdatedAt: new Date(),
          },
        });
        await this.audit.record(
          commerceAuditEntry(
            actor,
            context,
            'ticket_settings.updated',
            'organization',
            organizationId,
            { before, after },
          ),
          tx,
        );
      }
      return this.read(tx, organizationId);
    });
  }

  updateBranch(
    actor: AuthUser,
    branchId: string,
    dto: BranchTicketSettingsDto,
    context: RequestContext,
  ): Promise<TicketSettings> {
    checkFields({ address: dto.address, phone: dto.phone });
    const organizationId = actor.organizationId;
    return this.commerceTx.write(async (tx) => {
      const [current] = await tx.$queryRaw<
        { address: string | null; phone: string | null; is_active: boolean }[]
      >`
        SELECT address, phone, is_active FROM branches
        WHERE organization_id = ${organizationId}::uuid AND id = ${branchId}::uuid
        FOR NO KEY UPDATE`;
      if (!current?.is_active) {
        throw branchNotFound();
      }
      const before = { address: current.address, phone: current.phone };
      const after = {
        address: next(dto.address, before.address),
        phone: next(dto.phone, before.phone),
      };
      if (after.address !== before.address || after.phone !== before.phone) {
        await tx.branch.update({
          where: { id: branchId },
          data: { ...after, ticketUpdatedAt: new Date() },
        });
        await this.audit.record(
          commerceAuditEntry(
            actor,
            context,
            'ticket_settings.branch_updated',
            'branch',
            branchId,
            { before, after },
          ),
          tx,
        );
      }
      return this.read(tx, organizationId);
    });
  }

  private async read(
    client: Client,
    organizationId: string,
  ): Promise<TicketSettings> {
    const organization = await client.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { name: true, tradeName: true, ticketFooter: true },
    });
    const branches = await client.branch.findMany({
      where: { organizationId, isActive: true },
      select: { id: true, code: true, name: true, address: true, phone: true },
      orderBy: [{ code: 'asc' }, { id: 'asc' }],
    });
    return {
      tradeName: organization.tradeName,
      effectiveTradeName: organization.tradeName ?? organization.name,
      footer: organization.ticketFooter,
      branches,
    };
  }
}
