FROM node:20-alpine

# 安裝 Tor
RUN apk add --no-cache tor

# 設定 Tor 開啟 9050 SOCKS5 埠
RUN echo "SocksPort 127.0.0.1:9050" > /etc/tor/torrc && \
    echo "DataDirectory /tmp/tor" >> /etc/tor/torrc

WORKDIR /app
COPY package.json server.js ./

# 安裝 SOCKS5 代理套件
RUN npm install --production

# 啟動 Tor 與 Node.js 動態閘道
RUN printf '#!/bin/sh\ntor -f /etc/tor/torrc &\nexec node /app/server.js\n' > /start.sh && \
    chmod +x /start.sh

EXPOSE 7860
CMD ["/start.sh"]
