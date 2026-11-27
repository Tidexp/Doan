# One image for the web app, the document worker and the one-off setup job.
FROM node:22-bookworm-slim

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# Placeholders only for the build; real values come from the runtime environment.
RUN POSTGRES_URL=postgres://build:build@localhost:5432/build AUTH_SECRET=build-only npm run build

ENV NODE_ENV=production
EXPOSE 3000
CMD ["npm", "run", "start"]
