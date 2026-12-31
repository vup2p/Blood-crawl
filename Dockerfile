FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3 && rm -rf /var/lib/apt/lists/*

FROM base AS cleaner
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv
RUN python3 -m venv /opt/clean && /opt/clean/bin/pip install --no-cache-dir trafilatura==2.4.0 wikipedia-api==0.17.0 markdownify==1.2.2

FROM base AS api
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && ln -s /app/node_modules/@context-dot-dev/blood-browser-linux-x64/bin/blood-browser /usr/local/bin/blood-browser
COPY --from=cleaner /opt/clean /opt/clean
ENV HOME=/tmp TZ=Asia/Ho_Chi_Minh PYTHONDONTWRITEBYTECODE=1
USER node
RUN blood-browser --version
COPY server.mjs clean.py wiki.py ./
CMD ["node","server.mjs"]

FROM api AS lambda
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:1.1.0 /lambda-adapter /opt/extensions/lambda-adapter
ENV AWS_LWA_PORT=8080 AWS_LWA_READINESS_CHECK_PROTOCOL=tcp

FROM api AS local
