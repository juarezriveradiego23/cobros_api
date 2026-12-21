import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches } from 'class-validator';

const trimLower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

const PIN = /^\d{6}$/;

export class LoginDto {
  @ApiProperty({ example: 'demo' })
  @Transform(trimLower)
  @IsString({ message: 'organizationCode debe ser texto' })
  @Matches(/^[a-z0-9-]{3,32}$/, {
    message: 'organizationCode debe tener de 3 a 32 letras, números o guiones',
  })
  organizationCode: string;

  @ApiProperty({ example: 'admin' })
  @Transform(trimLower)
  @IsString({ message: 'username debe ser texto' })
  @Matches(/^[a-z0-9._-]{3,32}$/, {
    message: 'username debe tener de 3 a 32 letras, números, puntos o guiones',
  })
  username: string;

  @ApiProperty({ example: '246810', description: '6 dígitos' })
  @IsString({ message: 'pin debe ser texto' })
  @Matches(PIN, { message: 'pin debe tener exactamente 6 dígitos' })
  pin: string;
}

export class RefreshDto {
  @ApiPropertyOptional({
    description: 'Solo clientes nativos; el web usa la cookie',
  })
  @IsOptional()
  @IsString({ message: 'refreshToken debe ser texto' })
  @Matches(/^[A-Za-z0-9_-]{43}$/, { message: 'refreshToken no es válido' })
  refreshToken?: string;
}

export class ChangePinDto {
  @ApiProperty({ description: 'PIN actual, 6 dígitos' })
  @IsString({ message: 'currentPin debe ser texto' })
  @Matches(PIN, { message: 'currentPin debe tener exactamente 6 dígitos' })
  currentPin: string;

  @ApiProperty({ description: 'PIN nuevo, 6 dígitos' })
  @IsString({ message: 'newPin debe ser texto' })
  @Matches(PIN, { message: 'newPin debe tener exactamente 6 dígitos' })
  newPin: string;
}
