FROM node:26.15.1-alpine3.25 AS build

RUN npm install --global --allow-scripts=pnpm pnpm@12.31.0

WORKDIR /workspace

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsdown.config.ts tsconfig.json vite.config.js ./
COPY src ./src
COPY examples ./examples
COPY docker/package.json docker/server.js ./docker/

RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
	pnpm install --frozen-lockfile --ignore-scripts \
	&& pnpm run build \
	&& pnpm --filter webplsql_server deploy --prod --frozen-lockfile /opt/server

FROM node:26.15.1-alpine3.25 AS runtime

# Environment
ENV WEB_PLSQL_WORKDIR=/opt/server
ENV WEB_PLSQL_TIMEZONE="UTC"
ENV WEB_PLSQL_CERTIFICATE=""

# Workdir
WORKDIR ${WEB_PLSQL_WORKDIR}

# Timezone
RUN apk add --no-cache tzdata \
	&& cp "/usr/share/zoneinfo/${WEB_PLSQL_TIMEZONE}" /etc/localtime \
	&& echo "${WEB_PLSQL_TIMEZONE}" > /etc/timezone

# Certificate
RUN if [ -n "$WEB_PLSQL_CERTIFICATE" ]; then \
		apk add --no-cache openssl; \
		openssl req -nodes -new -x509 -keyout key.pem -out cert.pem -days 365 -subj "$WEB_PLSQL_CERTIFICATE"; \
	fi

# Runtime application with production dependencies
COPY --from=build /opt/server/node_modules ./node_modules
COPY --from=build /opt/server/package.json /opt/server/server.js ./

# Create shared static directories
RUN mkdir static

# Run server
CMD ["node", "./server.js"]
