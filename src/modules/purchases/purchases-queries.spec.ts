import type { PurchaseOrdersQuery } from './dto/purchase-orders.dto.js';
import {
  DEFAULT_DUE_SOON_DAYS,
  dueFilterProblem,
  purchaseOrdersWhere,
} from './purchases-queries.js';

const query = (extra: Partial<PurchaseOrdersQuery> = {}) =>
  ({ page: 1, pageSize: 20, ...extra }) as PurchaseOrdersQuery;

describe('purchases-queries', () => {
  describe('dueFilterProblem', () => {
    it('sin filtros no hay problema', () => {
      expect(dueFilterProblem(query())).toBeNull();
    });

    it('asOf o days sin dueStatus → mensaje', () => {
      expect(dueFilterProblem(query({ asOf: '2027-01-15' }))).toBe(
        'asOf y days requieren dueStatus',
      );
      expect(dueFilterProblem(query({ days: 7 }))).toBe(
        'asOf y days requieren dueStatus',
      );
    });

    it('days con overdue → mensaje; con due_soon, bien', () => {
      expect(
        dueFilterProblem(query({ dueStatus: 'overdue', days: 7 })),
      ).toBe('days solo aplica a due_soon');
      expect(
        dueFilterProblem(query({ dueStatus: 'due_soon', days: 7 })),
      ).toBeNull();
      expect(
        dueFilterProblem(query({ dueStatus: 'overdue', asOf: '2027-01-20' })),
      ).toBeNull();
    });
  });

  describe('purchaseOrdersWhere', () => {
    it('due_soon sin days usa 7 días desde asOf, solo crédito', () => {
      expect(DEFAULT_DUE_SOON_DAYS).toBe(7);
      const where = purchaseOrdersWhere(
        'org',
        query({ dueStatus: 'due_soon', asOf: '2027-01-15' }),
        '2026-12-29',
      );
      expect(where.receipts).toEqual({
        some: {
          paymentTerms: 'credit',
          dueDate: {
            gte: new Date('2027-01-15T00:00:00.000Z'),
            lte: new Date('2027-01-22T00:00:00.000Z'),
          },
        },
      });
    });

    it('overdue sin asOf usa la fecha de hoy', () => {
      const where = purchaseOrdersWhere(
        'org',
        query({ dueStatus: 'overdue' }),
        '2026-12-29',
      );
      expect(where.receipts).toEqual({
        some: {
          paymentTerms: 'credit',
          dueDate: { lt: new Date('2026-12-29T00:00:00.000Z') },
        },
      });
    });

    it('folio por prefijo en mayúsculas con % escapado; estados y origen', () => {
      const where = purchaseOrdersWhere(
        'org',
        query({
          folio: 'oc-matriz%',
          status: ['authorized', 'partially_received'],
          origin: 'direct',
        }),
        '2026-12-29',
      );
      expect(where).toMatchObject({
        organizationId: 'org',
        folio: { startsWith: 'OC-MATRIZ\\%' },
        status: { in: ['authorized', 'partially_received'] },
        origin: 'direct',
      });
      expect(where.receipts).toBeUndefined();
    });
  });
});
