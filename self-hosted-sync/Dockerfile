FROM node:22-bookworm-slim
WORKDIR /app
COPY --chown=node:node server.mjs .
RUN mkdir /data && chown node:node /data
USER node
ENV SYNC_BIND=0.0.0.0 SYNC_DATA=/data
CMD ["node", "server.mjs"]
