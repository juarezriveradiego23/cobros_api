import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  INSTANT_MESSAGE,
  KardexQuery,
  MinimumDto,
  StockQuery,
  instantRange,
} from './stock.dto.js';

const errorsOf = <T extends object>(cls: new () => T, body: object) =>
  validateSync(plainToInstance(cls, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

describe('stock.dto', () => {
  describe('from/to (§9.3.2)', () => {
    it.each([
      '2026-12-01T06:00:00.000Z',
      '2026-12-01T00:00:00-06:00',
      '2026-12-01T06:00Z',
    ])('acepta %j', (value) => {
      expect(errorsOf(KardexQuery, { from: value, to: value })).toHaveLength(0);
    });

    it.each([
      '2026-12-01',
      '2026-12-01T06:00:00',
      '2026-12-01T06:00:00.000000Z',
      '2026-02-30T06:00:00Z',
    ])('rechaza %j con el mensaje del contrato', (value) => {
      const errors = errorsOf(KardexQuery, { from: value });
      expect(errors).toHaveLength(1);
      expect(Object.values(errors[0].constraints ?? {})).toContain(
        INSTANT_MESSAGE,
      );
    });

    it('from > to da 400 validation_failed', () => {
      expect(() =>
        instantRange('2026-12-02T00:00:00Z', '2026-12-01T00:00:00Z'),
      ).toThrow();
      expect(
        instantRange('2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'),
      ).toEqual({
        gte: new Date('2026-12-01T00:00:00Z'),
        lte: new Date('2026-12-01T00:00:00Z'),
      });
    });
  });

  describe('KardexQuery', () => {
    it('types separados por comas, order asc por defecto', () => {
      const query = plainToInstance(KardexQuery, {
        types: 'initial_stock, adjustment_out',
      });
      expect(validateSync(query)).toHaveLength(0);
      expect(query.types).toEqual(['initial_stock', 'adjustment_out']);
      expect(query.order).toBe('asc');
    });

    it('rechaza un tipo desconocido', () => {
      expect(
        errorsOf(KardexQuery, { types: 'initial_stock,robo' }),
      ).toHaveLength(1);
    });
  });

  describe('StockQuery', () => {
    it('booleanos solo "true"/"false"', () => {
      const query = plainToInstance(StockQuery, {
        belowMinimum: 'false',
        nonZero: 'true',
      });
      expect(validateSync(query)).toHaveLength(0);
      expect(query.belowMinimum).toBe(false);
      expect(query.nonZero).toBe(true);
      expect(errorsOf(StockQuery, { nonZero: '1' })).toHaveLength(1);
    });

    it('costPending: "true" filtra, "false" no, otro valor da error', () => {
      const query = plainToInstance(StockQuery, { costPending: 'true' });
      expect(validateSync(query)).toHaveLength(0);
      expect(query.costPending).toBe(true);
      expect(
        plainToInstance(StockQuery, { costPending: 'false' }).costPending,
      ).toBe(false);
      expect(errorsOf(StockQuery, { costPending: 'si' })).toHaveLength(1);
    });
  });

  describe('MinimumDto', () => {
    it.each([null, '0', '5.000'])('acepta %j', (value) => {
      expect(errorsOf(MinimumDto, { minimumQuantity: value })).toHaveLength(0);
    });

    it.each([undefined, 5, '-1', 'abc'])('rechaza %j', (value) => {
      expect(errorsOf(MinimumDto, { minimumQuantity: value })).toHaveLength(1);
    });
  });
});
