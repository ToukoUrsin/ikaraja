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
EXPOSE 8080
CMD ["node", "server/index.mjs"]
