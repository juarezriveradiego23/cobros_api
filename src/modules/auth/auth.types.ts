/** Respuesta de refresh. `refreshToken` solo viene en clientes nativos. */
export interface TokenResponse {
  accessToken: string;
  tokenType: 'Bearer';
  /** Segundos hasta que vence el access token. */
  expiresIn: number;
  refreshToken?: string;
}

/** Sesión actual (`GET /auth/me` y `user` del login). */
export interface Me {
  id: string;
  username: string;
  mustChangePin: boolean;
  organization: { id: string; code: string; name: string };
  branch: { id: string; code: string; name: string } | null;
  employee: {
    id: string;
    employeeNumber: string;
    firstName: string;
    lastName: string;
  } | null;
  roles: { code: string; name: string }[];
  permissions: string[];
}

/** Respuesta de login y change-pin. */
export interface LoginResponse extends TokenResponse {
  user: Me;
}
