#!/bin/sh
# install-ssl.sh — JALANKAN SEKALI SAJA di VPS, di folder yang ada compose.yaml
# Urutan: n8n hidup (IP) -> nginx bootstrap (port 80) -> certbot -> nginx HTTPS
set -e
EMAIL=${1:-arifikimiaunila@gmail.com}
CERT_DIR="certbot/conf/live/buatiklanah.duckdns.org"
if [ -s "$CERT_DIR/fullchain.pem" ]; then
  # Sertifikat sudah ada: jangan timpa config HTTPS yang sedang jalan.
  echo "== 1. Sertifikat sudah ada — lewati bootstrap =="
  cp nginx-https.conf nginx/conf.d/buatiklanah.conf
else
  echo "== 1. Naikkan stack (n8n + nginx bootstrap) =="
  mkdir -p nginx/conf.d certbot/www certbot/conf
  cp nginx-bootstrap.conf nginx/conf.d/buatiklanah.conf
fi
docker compose up -d --build
sleep 30
docker compose ps
echo "== 2. Cek n8n via localhost (bukan IP publik dari dalam VPS) =="
curl -kI https://localhost:5680 || true
curl -I http://localhost:80 || true
echo "== 3. Terbitkan sertifikat =="
if [ -s "$CERT_DIR/fullchain.pem" ]; then
  echo "Sertifikat sudah ada, certbot certonly dilewati (perpanjangan otomatis oleh service certbot)."
else
  docker compose run --rm --entrypoint "" certbot certonly --webroot \
    -w /var/www/certbot \
    -d buatiklanah.duckdns.org \
    --email "$EMAIL" --agree-tos --non-interactive
fi
echo "== 4. Ganti ke HTTPS + restart nginx =="
cp nginx-https.conf nginx/conf.d/buatiklanah.conf
docker compose restart nginx
sleep 5
docker compose ps
echo "== SELESAI =="
echo "Buka dari HP/laptop:"
echo "  https://buatiklanah.duckdns.org        (dashboard mock-api/console, SSL Certbot)"
echo "  https://buatiklanah.duckdns.org:5680   (dashboard n8n, SSL Certbot)"
echo "  https://buatiklanah.duckdns.org/n8n    (redirect ke dashboard n8n)"
echo "  https://191.222.32.241:5680            (n8n via IP: self-signed, klik Lanjutan/Accept)"
curl -kI https://localhost:5680 || true
curl -I https://buatiklanah.duckdns.org || true
