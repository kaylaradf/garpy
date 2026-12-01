FROM node:22-alpine

WORKDIR /app

COPY package.json server.mjs ./
COPY src ./src
COPY public ./public

ENV HOST=0.0.0.0
ENV PORT=3000
ENV GARP_DATA_DIR=/data

VOLUME ["/data"]
EXPOSE 3000

CMD ["node", "server.mjs"]
