import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  CreateCategoryDto,
  CreateUnitDto,
  UpdateCategoryDto,
  UpdateUnitDto,
  unitPrecisionProblem,
} from './taxonomy.dto.js';

const check = <T extends object>(cls: new () => T, body: object) =>
  validateSync(plainToInstance(cls, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

const unit = (overrides: Record<string, unknown> = {}) => ({
  code: 'kg',
  name: 'Kilogramo',
  symbol: 'kg',
  allowsFraction: true,
  precision: 3,
  ...overrides,
});

describe('CreateUnitDto', () => {
  it('code con trim y minúsculas; satUnitKey con trim y mayúsculas', () => {
    const dto = plainToInstance(
      CreateUnitDto,
      unit({ code: ' KG ', satUnitKey: ' kgm ' }),
    );
    expect(validateSync(dto)).toHaveLength(0);
    expect(dto.code).toBe('kg');
    expect(dto.satUnitKey).toBe('KGM');
  });

  it('satUnitKey vacío queda null y es válido', () => {
    const dto = plainToInstance(CreateUnitDto, unit({ satUnitKey: '  ' }));
    expect(validateSync(dto)).toHaveLength(0);
    expect(dto.satUnitKey).toBeNull();
  });

  it.each([
    [{ allowsFraction: false, precision: 2 }],
    [{ allowsFraction: true, precision: 0 }],
    [{ allowsFraction: true, precision: 4 }],
    [{ precision: -1 }],
    [{ code: 'con espacio' }],
    [{ code: 'x'.repeat(17) }],
    [{ satUnitKey: 'ABCD' }],
    [{ name: '' }],
    [{ symbol: 'x'.repeat(11) }],
  ])('rechaza %j', (overrides) => {
    expect(check(CreateUnitDto, unit(overrides))).not.toHaveLength(0);
  });

  it('sin fracción y precisión 0 es válida', () => {
    expect(
      check(CreateUnitDto, unit({ allowsFraction: false, precision: 0 })),
    ).toHaveLength(0);
  });
});

describe('UpdateUnitDto', () => {
  it('no acepta code ni {}', () => {
    expect(check(UpdateUnitDto, { code: 'x' })).not.toHaveLength(0);
    expect(check(UpdateUnitDto, {})).not.toHaveLength(0);
  });

  it('name null → 400; satUnitKey null es válido', () => {
    expect(check(UpdateUnitDto, { name: null })).not.toHaveLength(0);
    expect(check(UpdateUnitDto, { satUnitKey: null })).toHaveLength(0);
  });
});

describe('unitPrecisionProblem', () => {
  it('allowsFraction ⇔ precisión 1–3', () => {
    expect(unitPrecisionProblem(true, 1)).toBeUndefined();
    expect(unitPrecisionProblem(true, 3)).toBeUndefined();
    expect(unitPrecisionProblem(false, 0)).toBeUndefined();
    expect(unitPrecisionProblem(true, 0)).toBeDefined();
    expect(unitPrecisionProblem(false, 1)).toBeDefined();
  });
});

describe('Categorías', () => {
  it('nombre 1–60 con trim; parentId UUID o null', () => {
    expect(check(CreateCategoryDto, { name: ' Bebidas ' })).toHaveLength(0);
    expect(
      check(CreateCategoryDto, { name: 'x', parentId: null }),
    ).toHaveLength(0);
    expect(check(CreateCategoryDto, { name: ' ' })).not.toHaveLength(0);
    expect(check(CreateCategoryDto, { name: 'x'.repeat(61) })).not.toHaveLength(
      0,
    );
    expect(
      check(CreateCategoryDto, { name: 'x', parentId: 'no-uuid' }),
    ).not.toHaveLength(0);
  });

  it('Update: { parentId: null } válido, {} y name null no', () => {
    expect(check(UpdateCategoryDto, { parentId: null })).toHaveLength(0);
    expect(check(UpdateCategoryDto, {})).not.toHaveLength(0);
    expect(check(UpdateCategoryDto, { name: null })).not.toHaveLength(0);
  });
});
