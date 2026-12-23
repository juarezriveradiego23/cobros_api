import { plainToInstance, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsOptional,
  validateSync,
  ValidateNested,
} from 'class-validator';
import {
  AtLeastOneOf,
  AttributeDto,
  StatusQuery,
  UniqueAttributeNames,
} from './common.dto.js';

class WithAttributes {
  @IsOptional()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => AttributeDto)
  @UniqueAttributeNames()
  attributes?: AttributeDto[];
}

@AtLeastOneOf(['name', 'categoryId'])
class Patch {
  @IsOptional()
  name?: string;

  @IsOptional()
  categoryId?: string | null;
}

const check = <T extends object>(cls: new () => T, body: object) =>
  validateSync(plainToInstance(cls, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

describe('AttributeDto y UniqueAttributeNames', () => {
  it('acepta hasta 5 atributos con nombres distintos y recorta espacios', () => {
    const body = plainToInstance(WithAttributes, {
      attributes: [
        { name: ' talla ', value: ' M ' },
        { name: 'color', value: 'Rojo' },
      ],
    });
    expect(validateSync(body)).toHaveLength(0);
    expect(body.attributes?.[0]).toMatchObject({ name: 'talla', value: 'M' });
  });

  it('rechaza nombres repetidos sin distinguir mayúsculas', () => {
    const [error] = check(WithAttributes, {
      attributes: [
        { name: 'Talla', value: 'M' },
        { name: 'talla', value: 'L' },
      ],
    });
    expect(error.constraints?.uniqueAttributeNames).toBeDefined();
  });

  it('rechaza más de 5 y textos vacíos o de más de 40', () => {
    const six = Array.from({ length: 6 }, (_, i) => ({
      name: `a${i}`,
      value: 'x',
    }));
    expect(check(WithAttributes, { attributes: six })).not.toHaveLength(0);
    expect(
      check(WithAttributes, { attributes: [{ name: '  ', value: 'x' }] }),
    ).not.toHaveLength(0);
    expect(
      check(WithAttributes, {
        attributes: [{ name: 'a', value: 'x'.repeat(41) }],
      }),
    ).not.toHaveLength(0);
  });
});

describe('AtLeastOneOf del catálogo', () => {
  it('acepta { categoryId: null } (null cuenta como presente)', () => {
    expect(check(Patch, { categoryId: null })).toHaveLength(0);
  });

  it('rechaza {}', () => {
    const [error] = check(Patch, {});
    expect(error.constraints?.atLeastOneOf).toBe(
      'Debe venir al menos uno de: name, categoryId',
    );
  });
});

describe('StatusQuery', () => {
  it('por defecto active; acepta inactive y all; rechaza otro', () => {
    expect(plainToInstance(StatusQuery, {}).status).toBe('active');
    expect(check(StatusQuery, { status: 'all' })).toHaveLength(0);
    expect(check(StatusQuery, { status: 'inactive' })).toHaveLength(0);
    expect(check(StatusQuery, { status: 'todas' })).not.toHaveLength(0);
  });
});
