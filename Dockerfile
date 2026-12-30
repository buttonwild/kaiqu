# 开渠 KaiQu 生产部署镜像（Node 22+，内置 node:sqlite，无原生依赖）
FROM node:22-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=18320 \
    DATA_DIR=/data

WORKDIR /app

COPY package.json package-lock.json* ./
RUN (npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund) && npm cache clean --force

COPY src ./src
COPY deploy ./deploy

RUN mkdir -p /data && chown -R node:node /data /app
USER node

VOLUME ["/data"]
EXPOSE 18320

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||18320)+'/healthz').then(r=>r.json()).then(d=>process.exit(d&&d.ok&&d.app==='kaiqu'?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
