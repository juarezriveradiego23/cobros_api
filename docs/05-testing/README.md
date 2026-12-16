# 05 - Pruebas

Se usa Vitest.

| Tipo     | Dónde                         | Comando             | Necesita Docker |
| -------- | ----------------------------- | ------------------- | --------------- |
| Unitaria | `src/**/*.spec.ts`            | `npm test`          | No              |
| e2e      | `test/**/*.e2e-spec.ts`       | `npm run test:e2e`  | Sí              |

- Las pruebas unitarias usan dobles (`vi.fn()`) en lugar de PostgreSQL y Redis.
- Las e2e levantan `AppModule` con `configureApp()`, igual que `main.ts`, y llaman a la API con supertest.
  Antes de correrlas: `npm run db:up` y `npm run prisma:migrate` (o `npm run prisma:deploy`).
- Cobertura: `npm run test:cov`.
- CI (`.github/workflows/ci.yml`) corre lint, build y pruebas unitarias.
