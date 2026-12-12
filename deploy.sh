
#!/usr/bin/env bash
set -Eeuo pipefail

# ==============================
# Dairy Backend Deployment
# ==============================

# Prod defaults; the dev deploy overrides these (see .github/workflows/deploy.yml).
APP_NAME="${APP_NAME:-dairy-backend}"
APP_DIR="${APP_DIR:-/var/www/dairy-backend}"
BRANCH="${BRANCH:-main}"
PORT="${PORT:-3000}"
LOG_FILE="/var/log/${APP_NAME}-deploy.log"

exec > >(tee -a "$LOG_FILE") 2>&1

echo "=================================="
echo "Starting deployment: $(date)"
echo "=================================="

cd "$APP_DIR"

# Prevent concurrent deployments
exec 9>"/tmp/${APP_NAME}-deploy.lock"
if ! flock -n 9; then
    echo "Another deployment is already running."
    exit 1
fi

# Ensure .env exists
if [[ ! -f .env ]]; then
    echo "ERROR: .env file is missing!"
    exit 1
fi

# Security: report (never print) whether the JWT secret is safe. With a missing or default secret
# anyone can sign tokens for any account, including admin. Set JWT_SECRET=$(openssl rand -hex 48).
JWT_SECRET_VALUE="$(grep -E '^JWT_SECRET=' .env | tail -n1 | cut -d= -f2- | tr -d '"'"'"' \r' || true)"
if [[ -z "$JWT_SECRET_VALUE" || "$JWT_SECRET_VALUE" == "development-only-change-me" || ${#JWT_SECRET_VALUE} -lt 32 ]]; then
    echo "SECURITY WARNING: JWT_SECRET in $APP_DIR/.env is missing, the public default, or under 32 characters."
else
    echo "SECURITY: JWT_SECRET is set (${#JWT_SECRET_VALUE} characters)."
fi
unset JWT_SECRET_VALUE

# Update source code
echo "[1/5] Fetching latest code..."
git fetch origin "$BRANCH"

git reset --hard "origin/$BRANCH"

# Install dependencies
echo "[2/5] Installing dependencies..."
npm ci

# Build NestJS application
echo "[3/5] Building application..."
npm run build

# Restart application
echo "[4/5] Restarting PM2..."

if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
    pm2 restart "$APP_NAME" --update-env
else
    pm2 start npm --name "$APP_NAME" -- start
fi

pm2 save

# Health check
echo "[5/5] Checking application health..."

HEALTHY=false

for i in {1..60}; do
    # Match our own banner so another app on the same port can't pass the check.
    if curl --fail --silent \
        "http://127.0.0.1:${PORT}/" | grep "Dairy Desk API" >/dev/null; then
        HEALTHY=true
        break
    fi

    sleep 2
done

if [[ "$HEALTHY" != "true" ]]; then
    echo "ERROR: Health check failed!"
    pm2 logs "$APP_NAME" --lines 50 --nostream || true
    exit 1
fi

echo "=================================="
echo "DEPLOYMENT SUCCESSFUL!"
echo "Application: $APP_NAME"
echo "Port: $PORT"
echo "Time: $(date)"
echo "=================================="

