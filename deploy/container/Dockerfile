# One image for the connector, the dev operator, the sample vendor and the scorer. Build from the repository root:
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
COPY packages/registry/package.json packages/registry/
COPY packages/vendor-sdk/package.json packages/vendor-sdk/
COPY packages/dev-vendor/package.json packages/dev-vendor/
COPY packages/scorer/package.json packages/scorer/
RUN npm ci --include=dev --ignore-scripts
COPY spec spec
COPY packages packages
COPY examples examples
COPY deploy/container/build-static.sh deploy/container/
COPY deploy/split/party.sh deploy/split/steward-build.sh deploy/split/
RUN mkdir -p /data && chown node:node /data
USER node
CMD ["node", "packages/connector/src/node.js"]
