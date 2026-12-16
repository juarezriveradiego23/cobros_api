-- Migración inicial de infraestructura (sin tablas).
-- citext: texto que compara sin distinguir mayúsculas; se usará en columnas
-- como correos y SKUs de los módulos de negocio.
CREATE EXTENSION IF NOT EXISTS citext;
