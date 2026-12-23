import { plainToInstance } from 'class-transformer';
import { validateSync, type ValidationError } from 'class-validator';
import {
  CreateProductDto,
  CreateVariantDto,
  ListProductsQuery,
  UpdateProductDto,
} from './products.dto.js';
import {
  AddBarcodeDto,
  SetPriceDto,
  UpdateVariantDto,
} from './variants.dto.js';

const UNIT_ID = '0190d0c0-0000-7000-8000-000000000001';

const check = <T extends object>(cls: new () => T, body: object) =>
  validateSync(plainToInstance(cls, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

/** Todas las claves de restricción violadas, incluidas las anidadas. */
function constraints(errors: ValidationError[]): string[] {
  return errors.flatMap((error) => [
    ...Object.keys(error.constraints ?? {}),
    ...constraints(error.children ?? []),
  ]);
}

const product = (overrides: Record<string, unknown> = {}) => ({
  name: 'Refresco',
  unitId: UNIT_ID,
  ...overrides,
});

const codes = (n: number) =>
  Array.from({ length: n }, (_, i) => `CODE-${i.toString().padStart(2, '0')}`);

describe('CreateProductDto', () => {
  it('mínimo válido: name y unitId', () => {
    expect(check(CreateProductDto, product())).toHaveLength(0);
  });

  it.each([
    [{ satProductKey: '1234567' }],
    [{ satProductKey: 'ABCDEFGH' }],
    [{ satUnitKey: 'ABCD' }],
    [{ taxProfile: 'IVA_10' }],
    [{ organizationId: UNIT_ID }],
    [{ iepsFactor: 'tasa' }],
    [{ iepsValue: '0.08' }],
    [{ name: '' }],
    [{ unitId: 'x' }],
  ])('rechaza %j', (overrides) => {
    expect(check(CreateProductDto, product(overrides))).not.toHaveLength(0);
  });

  it('claves SAT nulas, vacías o ausentes son válidas', () => {
    expect(
      check(
        CreateProductDto,
        product({ satProductKey: null, satUnitKey: null }),
      ),
    ).toHaveLength(0);
    const dto = plainToInstance(
      CreateProductDto,
      product({ satProductKey: ' ', satUnitKey: ' h87 ', description: '  ' }),
    );
    expect(validateSync(dto)).toHaveLength(0);
    expect(dto.satProductKey).toBeNull();
    expect(dto.satUnitKey).toBe('H87');
    expect(dto.description).toBeNull();
  });

  it('UniqueVariantKeys: abc y ABC en dos variantes → error', () => {
    const errors = check(
      CreateProductDto,
      product({ variants: [{ sku: 'abc' }, { sku: 'ABC' }] }),
    );
    expect(constraints(errors)).toContain('uniqueVariantSkus');
  });

  it('UniqueVariantKeys: ABC-1 y abc-1 como códigos de dos variantes → ok', () => {
    expect(
      check(
        CreateProductDto,
        product({
          variants: [{ barcodes: ['ABC-1'] }, { barcodes: ['abc-1'] }],
        }),
      ),
    ).toHaveLength(0);
  });

  it('UniqueVariantKeys: el mismo código en dos variantes → error', () => {
    const errors = check(
      CreateProductDto,
      product({ variants: [{ barcodes: ['ABC-1'] }, { barcodes: ['ABC-1'] }] }),
    );
    expect(constraints(errors)).toContain('uniqueVariantBarcodes');
  });

  it('variants: de 1 a 50', () => {
    expect(check(CreateProductDto, product({ variants: [] }))).not.toHaveLength(
      0,
    );
    const many = Array.from({ length: 51 }, () => ({}));
    expect(
      check(CreateProductDto, product({ variants: many })),
    ).not.toHaveLength(0);
  });
});

describe('CreateVariantDto', () => {
  it('BarcodeCountLimit: 10 + generar → error; 9 + generar → ok', () => {
    const ten = check(CreateVariantDto, {
      barcodes: codes(10),
      generateBarcode: true,
    });
    expect(constraints(ten)).toContain('barcodeCountLimit');
    expect(
      check(CreateVariantDto, { barcodes: codes(9), generateBarcode: true }),
    ).toHaveLength(0);
  });

  it.each([
    [{ sku: 'con espacio' }],
    [{ sku: 'x'.repeat(41) }],
    [{ barcodes: ['abc'] }],
    [{ barcodes: ['x'.repeat(33)] }],
    [{ barcodes: ['A_B_C'] }],
    [{ barcodes: ['ABCD', 'ABCD'] }],
    [{ barcodes: codes(11) }],
    [{ price: 99.9 }],
    [{ price: '10.001' }],
    [
      {
        attributes: [
          { name: 'talla', value: 'M' },
          { name: 'TALLA', value: 'L' },
        ],
      },
    ],
  ])('rechaza %j', (body) => {
    expect(check(CreateVariantDto, body)).not.toHaveLength(0);
  });

  it('acepta SKU con . _ - y códigos con . -', () => {
    expect(
      check(CreateVariantDto, {
        sku: 'Ab.1_2-3',
        barcodes: ['7501055363063', 'AB.12-3'],
        price: '99.90',
      }),
    ).toHaveLength(0);
  });
});

describe('UpdateProductDto', () => {
  it('{ categoryId: null } es válido; {} no', () => {
    expect(check(UpdateProductDto, { categoryId: null })).toHaveLength(0);
    expect(check(UpdateProductDto, {})).not.toHaveLength(0);
  });

  it.each([[{ name: null }], [{ unitId: null }], [{ taxProfile: null }]])(
    'rechaza %j',
    (body) => {
      expect(check(UpdateProductDto, body)).not.toHaveLength(0);
    },
  );
});

describe('Otros DTO de variantes', () => {
  it('UpdateVariantDto: ningún campo acepta null; [] en attributes es válido', () => {
    expect(check(UpdateVariantDto, { sku: null })).not.toHaveLength(0);
    expect(check(UpdateVariantDto, { attributes: null })).not.toHaveLength(0);
    expect(check(UpdateVariantDto, { attributes: [] })).toHaveLength(0);
    expect(check(UpdateVariantDto, {})).not.toHaveLength(0);
  });

  it('SetPriceDto exige un importe en texto', () => {
    expect(check(SetPriceDto, { price: '109.90' })).toHaveLength(0);
    expect(check(SetPriceDto, { price: 109.9 })).not.toHaveLength(0);
    expect(check(SetPriceDto, {})).not.toHaveLength(0);
  });

  it('AddBarcodeDto: patrón de código e isPrimary opcional', () => {
    expect(check(AddBarcodeDto, { code: ' 7501 ' })).toHaveLength(0);
    expect(check(AddBarcodeDto, { code: 'ABC' })).not.toHaveLength(0);
    expect(
      check(AddBarcodeDto, { code: 'ABCD', isPrimary: 'sí' }),
    ).not.toHaveLength(0);
  });
});

describe('ListProductsQuery', () => {
  it('defaults y límites', () => {
    const query = plainToInstance(ListProductsQuery, {});
    expect(query).toMatchObject({ status: 'active', page: 1, pageSize: 20 });
    expect(check(ListProductsQuery, { pageSize: '101' })).not.toHaveLength(0);
    expect(
      check(ListProductsQuery, { search: 'x'.repeat(61) }),
    ).not.toHaveLength(0);
    expect(check(ListProductsQuery, { categoryId: 'x' })).not.toHaveLength(0);
  });
});
