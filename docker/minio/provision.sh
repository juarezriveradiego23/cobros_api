#!/bin/sh
# Healthcheck de MinIO que además lo aprovisiona (idempotente): buckets
# privados, política limitada a esos buckets y usuario de la API.
# La marca vive en /tmp: un contenedor nuevo vuelve a aprovisionar.
set -eu
MARK=/tmp/.cobros-provisioned
curl -fsS -o /dev/null http://127.0.0.1:9000/minio/health/live
[ -f "$MARK" ] && exit 0
mc alias set local http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
resources=""
for b in $COBROS_BUCKETS; do
  mc mb --ignore-existing "local/$b" >/dev/null
  mc anonymous set none "local/$b" >/dev/null
  resources="$resources\"arn:aws:s3:::$b\",\"arn:aws:s3:::$b/*\","
done
printf '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject","s3:ListBucket","s3:GetBucketLocation"],"Resource":[%s]}]}' "${resources%,}" > /tmp/cobros-policy.json
mc admin policy create local cobros-api /tmp/cobros-policy.json >/dev/null
mc admin user add local "$COBROS_ACCESS_KEY" "$COBROS_SECRET_KEY" >/dev/null
mc admin policy attach local cobros-api --user "$COBROS_ACCESS_KEY" >/dev/null
touch "$MARK"
