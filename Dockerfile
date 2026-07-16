FROM alpine:3.20

RUN apk add --no-cache \
    nginx \
    nodejs \
    npm \
    supervisor \
    curl

# LiveKit server (pre-downloaded binary)
COPY livekit/livekit.tar.gz /tmp/livekit.tar.gz
RUN tar xzf /tmp/livekit.tar.gz -C /usr/local/bin livekit-server \
    && rm /tmp/livekit.tar.gz

# Auth server
COPY server/ /app/server/
WORKDIR /app/server
RUN npm install --production

# React SPA (pre-built — expects client/dist/ to exist)
COPY client/dist/ /usr/share/nginx/html/

# Configs
COPY nginx/nginx.conf /etc/nginx/http.d/default.conf
COPY livekit.yaml /etc/livekit.yaml
COPY supervisord.conf /etc/supervisord.conf

EXPOSE 443
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD curl -sf http://localhost:3001/api/health || exit 1
CMD ["supervisord", "-c", "/etc/supervisord.conf"]
