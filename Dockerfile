# Stage 1: Build React client
FROM node:20-alpine AS client-builder
WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm install
COPY client/ ./
ARG VITE_APP_VERSION=dev
RUN VITE_APP_VERSION="$VITE_APP_VERSION" npm run build

# Stage 2: Final image
FROM alpine:3.20

RUN apk add --no-cache \
    nginx \
    nodejs \
    npm \
    supervisor \
    curl

# Auth server
COPY server/ /app/server/
WORKDIR /app/server
RUN npm install --production

# Built client from stage 1
COPY --from=client-builder /app/client/dist/ /usr/share/nginx/html/

# Configs
COPY nginx/nginx.conf /etc/nginx/http.d/default.conf
COPY supervisord.conf /etc/supervisord.conf

EXPOSE 443
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD curl -sf http://localhost:3001/api/health || exit 1
CMD ["supervisord", "-c", "/etc/supervisord.conf"]
