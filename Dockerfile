FROM node:22-alpine

WORKDIR /app

# 零依赖：只需要源码与知识库数据
COPY package.json README.md LICENSE ./
COPY src ./src
COPY scripts ./scripts

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    STORE_FILE=/app/data/store.json

RUN mkdir -p /app/data

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1

CMD ["node", "src/server.js"]
