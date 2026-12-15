FROM node:22-bookworm-slim

# LibreOffice converts Word files to PDF; fonts make Indian-language documents print correctly
RUN apt-get update && apt-get install -y --no-install-recommends \
      libreoffice-writer-nogui libreoffice-impress-nogui \
      fonts-dejavu fonts-noto-core fonts-indic \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY . .

ENV DATA_DIR=/data PORT=8080 NODE_ENV=production
VOLUME ["/data"]
EXPOSE 8080
CMD ["node", "--no-warnings", "src/server.js"]
