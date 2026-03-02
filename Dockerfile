# comp-scraper: FastAPI + Node (Puppeteer) in one image
FROM node:20-bookworm-slim

# Chromium deps + Python (Puppeteer in Docker needs these)
RUN apt-get update && apt-get install -y \
    python3 python3-pip python3-venv \
    chromium \
    fonts-liberation libasound2 libatk-bridge2.0-0 libatk1.0-0 libc6 libcairo2 \
    libcups2 libdbus-1-3 libexpat1 libfontconfig1 libgbm1 libgcc-s1 libglib2.0-0 \
    libgtk-3-0 libnspr4 libnss3 libpango-1.0-0 libpangocairo-1.0-0 libstdc++6 \
    libx11-6 libx11-xcb1 libxcb1 libxcomposite1 libxcursor1 libxdamage1 libxext6 \
    libxfixes3 libxi6 libxrandr2 libxrender1 libxss1 libxtst6 ca-certificates \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

# Use system Chromium in container (skip Puppeteer download)
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=1
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

WORKDIR /app

# Node deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Python deps (venv to avoid PEP 668 externally-managed-environment)
COPY requirements.txt ./
RUN python3 -m venv /app/.venv && .venv/bin/pip install --no-cache-dir -r requirements.txt

# App source
COPY src/ ./

EXPOSE 8013

CMD [".venv/bin/uvicorn", "api:app", "--host", "0.0.0.0", "--port", "8013"]
