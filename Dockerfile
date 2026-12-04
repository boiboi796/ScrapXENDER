# Chromium and its system libraries are why this needs a real server (not Vercel/Netlify-style hosting).
# The image tag must match the playwright version in package.json.
FROM mcr.microsoft.com/playwright:v1.65.1-noble

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .

ENV NODE_ENV=production \
    PORT=3000 \
    SCRAPX_DATA_DIR=/data

# Saved settings, leads, screenshots and the sent log live here. Mount a persistent volume on /data.
RUN mkdir -p /data && chown -R pwuser:pwuser /data /app
USER pwuser
EXPOSE 3000
CMD ["node", "backend/server.js"]
