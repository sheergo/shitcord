FROM alpine:3.20

RUN apk add --no-cache \
    nginx \
    nodejs \
    npm \
    supervisor \
    curl \
    bash \
    grep \
    tar \
    && curl -sSL https://get.livekit.io | bash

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
CMD ["supervisord", "-c", "/etc/supervisord.conf"]
