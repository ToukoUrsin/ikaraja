FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY public ./public
COPY data ./data
COPY private ./private
COPY numbers.json* ./
COPY evidence ./evidence
EXPOSE 8080
ENTRYPOINT []
CMD ["node", "server/boot.mjs"]
