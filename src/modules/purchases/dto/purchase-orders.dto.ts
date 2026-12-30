import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { TAX_PROFILES } from '../../catalog/domain/tax.js';
import { trim, trimToNull } from '../../catalog/dto/common.dto.js';
import { MAX_DOCUMENT_ITEMS } from '../../inventory/dto/adjustments.dto.js';
import {
  IsQuantity,
  idOf,
} from '../../inventory/dto/quantity.validator.js';
import {
  IsInstant,
  PageQuery,
  commaList,
} from '../../inventory/dto/stock.dto.js';
import { DiscountDto } from '../../sales/dto/pos.dto.js';
import {
  IsDateOnly,
  IsPurchaseCost,
  RequiresCreditTerms,
} from './purchase-validators.js';

export const PURCHASE_ORDER_STATUSES = [
  'draft',
  'authorized',
  'partially_received',
  'received',
  'closed',
  'cancelled',
] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];
export const PURCHASE_ORDER_ORIGINS = ['normal', 'direct'] as const;
export const PAYMENT_TERMS = ['cash', 'credit'] as const;
export const DUE_STATUSES = ['due_soon', 'overdue'] as const;
export type DueStatus = (typeof DUE_STATUSES)[number];
type TaxProfileInput = (typeof TAX_PROFILES)[number];

const ITEMS_MESSAGES = {
  array: { message: 'items debe ser una lista' },
  min: { message: 'items debe tener al menos una partida' },
  max: {
    message: `items admite como máximo ${MAX_DOCUMENT_ITEMS} partidas`,
  },
} as const;

/** Folio de la factura del proveedor: sin caracteres de control (CHECK `goods_receipts_invoice_check`). */
const NO_CONTROL_CHARS = /^[^\p{Cc}]*$/u;

export class PurchaseItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'variantId debe ser un UUID' })
  variantId: string;

  @ApiProperty({ example: '10', description: 'Cantidad pedida, > 0' })
  @IsQuantity()
  quantity: string;

  @ApiProperty({ example: '12.5000', description: 'Costo unitario sin IVA, > 0' })
  @IsPurchaseCost()
  unitCost: string;

  @ApiPropertyOptional({
    enum: TAX_PROFILES,
    description: 'Ausente: el del producto',
  })
  @IsOptional()
  @IsIn(TAX_PROFILES, {
    message: 'taxProfile debe ser IVA_16, IVA_8, IVA_0 o EXENTO',
  })
  taxProfile?: TaxProfileInput | null;

  @ApiPropertyOptional({ type: DiscountDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DiscountDto)
  discount?: DiscountDto | null;
}

/** Proveedor, almacén y partidas: lo común al borrador y a la directa. */
class PurchaseLinesDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'supplierId debe ser un UUID' })
  supplierId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'warehouseId debe ser un UUID' })
  warehouseId: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'notes debe ser texto' })
  @Length(1, 1000, { message: 'notes debe tener hasta 1000 caracteres' })
  notes?: string | null;

  @ApiProperty({ type: [PurchaseItemDto] })
  @IsArray(ITEMS_MESSAGES.array)
  @ArrayMinSize(1, ITEMS_MESSAGES.min)
  @ArrayMaxSize(MAX_DOCUMENT_ITEMS, ITEMS_MESSAGES.max)
  @ArrayUnique(idOf('variantId'), {
    message: 'Hay variantes repetidas en las partidas',
  })
  @ValidateNested({ each: true })
  @Type(() => PurchaseItemDto)
  items: PurchaseItemDto[];
}

/** Alta y edición del borrador (`POST` y `PUT /purchase-orders`). */
export class PurchaseOrderDraftDto extends PurchaseLinesDto {
  @ApiPropertyOptional({ nullable: true, example: '2027-01-15' })
  @IsOptional()
  @IsDateOnly()
  expectedDate?: string | null;
}

export class AuthorizeDto {
  @ApiProperty({ example: 1, description: 'La versión que se revisó' })
  @IsInt({ message: 'version debe ser un entero' })
  @Min(1, { message: 'version debe ser 1 o mayor' })
  version: number;
}

/** Cerrar y cancelar. */
export class ReasonDto {
  @ApiProperty({ example: 'El proveedor ya no surte' })
  @Transform(trim)
  @IsString({ message: 'reason debe ser texto' })
  @Length(1, 200, { message: 'reason debe tener de 1 a 200 caracteres' })
  reason: string;
}

/** Factura y condición de pago de una recepción (normal o directa). */
class InvoiceTermsDto {
  @ApiPropertyOptional({ nullable: true, example: 'F-100' })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'invoiceFolio debe ser texto' })
  @Length(1, 40, { message: 'invoiceFolio debe tener hasta 40 caracteres' })
  @Matches(NO_CONTROL_CHARS, {
    message: 'invoiceFolio no admite caracteres de control',
  })
  invoiceFolio?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '2026-12-20' })
  @IsOptional()
  @IsDateOnly()
  invoiceDate?: string | null;

  @ApiPropertyOptional({
    enum: PAYMENT_TERMS,
    description:
      'Ausente: crédito con los días del proveedor si tiene, si no contado',
  })
  @IsOptional()
  @IsIn(PAYMENT_TERMS, { message: 'paymentTerms debe ser cash o credit' })
  paymentTerms?: 'cash' | 'credit' | null;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 365,
    description: "Solo con paymentTerms 'credit'; ausente: los del proveedor",
  })
  @RequiresCreditTerms()
  @IsOptional()
  @IsInt({ message: 'creditDays debe ser un entero' })
  @Min(1, { message: 'creditDays debe ser 1 o mayor' })
  @Max(365, { message: 'creditDays debe ser 365 o menor' })
  creditDays?: number | null;
}

export class ReceiveItemDto {
  @ApiProperty({ format: 'uuid', description: 'Id de la partida de la orden' })
  @IsUUID('all', { message: 'itemId debe ser un UUID' })
  itemId: string;

  @ApiProperty({ example: '4', description: '0 ≤ recibida ≤ pendiente' })
  @IsQuantity({ allowZero: true })
  quantity: string;
}

/** `POST /purchase-orders/:id/receipts`: sin costos (recepción a ciegas). */
export class ReceiveDto extends InvoiceTermsDto {
  @ApiProperty({ type: [ReceiveItemDto] })
  @IsArray(ITEMS_MESSAGES.array)
  @ArrayMinSize(1, ITEMS_MESSAGES.min)
  @ArrayMaxSize(MAX_DOCUMENT_ITEMS, ITEMS_MESSAGES.max)
  @ArrayUnique(idOf('itemId'), { message: 'Hay partidas repetidas' })
  @ValidateNested({ each: true })
  @Type(() => ReceiveItemDto)
  items: ReceiveItemDto[];
}

/** `POST /purchase-orders/direct`: orden y recepción completa en un paso. */
export class DirectReceiptDto extends InvoiceTermsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'supplierId debe ser un UUID' })
  supplierId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'warehouseId debe ser un UUID' })
  warehouseId: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'notes debe ser texto' })
  @Length(1, 1000, { message: 'notes debe tener hasta 1000 caracteres' })
  notes?: string | null;

  @ApiProperty({ type: [PurchaseItemDto] })
  @IsArray(ITEMS_MESSAGES.array)
  @ArrayMinSize(1, ITEMS_MESSAGES.min)
  @ArrayMaxSize(MAX_DOCUMENT_ITEMS, ITEMS_MESSAGES.max)
  @ArrayUnique(idOf('variantId'), {
    message: 'Hay variantes repetidas en las partidas',
  })
  @ValidateNested({ each: true })
  @Type(() => PurchaseItemDto)
  items: PurchaseItemDto[];
}

/**
 * `GET /purchase-orders`. `days` y `asOf` **sin inicializador**: `undefined`
 * = "no vino" (la regla cruzada `dueFilterProblem` lo mira).
 */
export class PurchaseOrdersQuery extends PageQuery {
  @ApiPropertyOptional({
    description: `Separados por comas: ${PURCHASE_ORDER_STATUSES.join(', ')}`,
  })
  @IsOptional()
  @Transform(commaList)
  @IsArray({ message: 'status debe ser una lista separada por comas' })
  @IsIn(PURCHASE_ORDER_STATUSES, {
    each: true,
    message: `status admite: ${PURCHASE_ORDER_STATUSES.join(', ')}`,
  })
  status?: PurchaseOrderStatus[];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'supplierId debe ser un UUID' })
  supplierId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'warehouseId debe ser un UUID' })
  warehouseId?: string;

  @IsInstant()
  from?: string;

  @IsInstant()
  to?: string;

  @ApiPropertyOptional({ description: 'Prefijo del folio (OC-…)' })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'folio debe ser texto' })
  @Length(1, 40, { message: 'folio debe tener de 1 a 40 caracteres' })
  folio?: string;

  @ApiPropertyOptional({ enum: PURCHASE_ORDER_ORIGINS })
  @IsOptional()
  @IsIn(PURCHASE_ORDER_ORIGINS, { message: 'origin debe ser normal o direct' })
  origin?: 'normal' | 'direct';

  @ApiPropertyOptional({ enum: DUE_STATUSES })
  @IsOptional()
  @IsIn(DUE_STATUSES, { message: 'dueStatus debe ser due_soon u overdue' })
  dueStatus?: DueStatus;

  @ApiPropertyOptional({
    example: '2027-01-15',
    description: 'Solo con dueStatus; por defecto hoy',
  })
  @IsOptional()
  @IsDateOnly()
  asOf?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 90,
    description: 'Solo con dueStatus=due_soon; por defecto 7',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'days debe ser un entero' })
  @Min(1, { message: 'days debe ser 1 o mayor' })
  @Max(90, { message: 'days debe ser 90 o menor' })
  days?: number;
}
