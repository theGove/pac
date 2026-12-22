# One image for the connector and the dev operator. Build from the repository root:
#   docker build -f deploy/container/Dockerfile -t pacport .
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/connector/package.json packages/connector/
COPY packages/client/package.json packages/client/
COPY packages/publisher/package.json packages/publisher/
COPY packages/dev-operator/package.json packages/dev-operator/
RUN npm ci --include=dev --ignore-scripts
COPY spec spec
COPY packages packages
COPY examples examples
COPY deploy/container/build-static.sh deploy/container/
RUN mkdir -p /data && chown node:node /data
USER node
CMD ["node", "packages/connector/src/node.js"]
