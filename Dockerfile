FROM alpine:3.21

RUN apk add --no-cache \
    nginx \
    nodejs \
    npm \
    supervisor \
    curl \
    python3 \
    make \
    g++

# Auth server
COPY server/ /app/server/
WORKDIR /app/server
RUN npm install --production

# Server runtime config — injected at build time from CI variables
ARG ADMIN_PASSWORD
ARG JWT_SECRET
ARG APP_ORIGIN
ENV ADMIN_PASSWORD=${ADMIN_PASSWORD} \
    JWT_SECRET=${JWT_SECRET} \
    APP_ORIGIN=${APP_ORIGIN}

# SQLite lives under the mounted ./data volume
ENV DB_PATH=/app/server/data/data.sqlite

# Pre-built client (CI builds this, not Docker)
COPY client/dist/ /usr/share/nginx/html/

# Configs
COPY nginx/nginx.conf /etc/nginx/http.d/default.conf
COPY supervisord.conf /etc/supervisord.conf

EXPOSE 443
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD curl -sf http://localhost:3001/api/health || exit 1
CMD ["supervisord", "-c", "/etc/supervisord.conf"]
