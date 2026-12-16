import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Se usa process.env (y no env()) para que `prisma generate` funcione
// sin DATABASE_URL, por ejemplo en CI o justo después de `npm install`.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env['DATABASE_URL'],
  },
});
